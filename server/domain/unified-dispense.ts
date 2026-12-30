/**
 * Unified dispensing transaction (P0b).
 *
 * ONE path for every way medicine leaves the shelf:
 *   POS commitSale · eRx dispenseLine · prescription-intake dispense ·
 *   manual recordDispense
 * all call executeUnifiedDispense(), which in a single DB transaction:
 *   1. replays idempotently on a repeated idempotencyKey,
 *   2. decrements batch stock FEFO (or the explicit POS batch) with a
 *      conditional UPDATE ... WHERE quantityOnHand >= ? so concurrent
 *      sales can never oversell,
 *   3. writes the sale + sale_items,
 *   4. writes a draft insurance claim + claim lines for insurance payment
 *      (insurance_claims / insurance_claim_lines; external submission stays
 *      NOT_CONFIGURED — credentialGate is never advanced here),
 *   5. posts a balanced journal to the ERP general ledger
 *      (general_ledger_entries; accounts find-or-created per org+branch),
 *   6. advances the e-prescription line/prescription status when present,
 *   7. records the dispense_records ledger row + audit log.
 * Any failure rolls the whole thing back: no stock without a sale, no sale
 * without a journal, no claim without stock movement.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  auditLogs,
  dispenseRecords,
  ePrescriptionLines,
  ePrescriptions,
  generalLedgerAccounts,
  generalLedgerEntries,
  insuranceClaimLines,
  insuranceClaims,
  insuranceMembers,
  inventoryBatches,
  products,
  promotions,
  saleItems,
  sales,
} from "../../drizzle/schema";
import type { getDb } from "../db";
import { hashAuditRecord } from "./internal-auth";
import {
  allocateFefo,
  planDispenseJournal,
  roundMoney,
  shouldCreateClaimDraft,
  DISPENSE_GL_ACCOUNTS,
  type DispensePaymentMethod,
  type DispenseSource,
} from "./dispense-policy";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type DispenseErrorCode =
  | "INSUFFICIENT_STOCK"
  | "IDEMPOTENCY_CONFLICT"
  | "PRODUCT_OUT_OF_SCOPE"
  | "INSURANCE_PATIENT_REQUIRED"
  | "ACCOUNT_NOT_POSTABLE"
  | "LINE_NOT_ELIGIBLE"
  | "PROMOTION_UNAVAILABLE"
  | "RETURN_NOT_ALLOWED"
  | "NOT_FOUND";

export class DispenseError extends Error {
  constructor(
    public code: DispenseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DispenseError";
  }
}

export interface UnifiedDispenseLine {
  productId: number;
  quantity: number;
  /** Explicit batch (POS basket). Omit for FEFO allocation (eRx/intake/manual). */
  batchId?: number;
  unit?: string;
  /** Defaults to the product official price. */
  unitPrice?: number;
}

export interface UnifiedDispenseInput {
  organizationId: number;
  branchId: number;
  jurisdictionId: number;
  actorUserId: number;
  source: DispenseSource;
  paymentMethod: DispensePaymentMethod;
  lines: UnifiedDispenseLine[];
  discountAmount?: number;
  invoiceNumber?: string;
  idempotencyKey: string;
  patientId?: number;
  /** Insurance claim draft details; required patient for insurance payment. */
  insurance?: { payerCode?: string; memberId?: number; encounterId?: number };
  prescriptionId?: number;
  intakeId?: number;
  /** eRx line to advance inside the same transaction. */
  prescriptionLine?: {
    lineId: number;
    prescriptionId: number;
    quantity: number;
    expectedDispensedQuantity: number;
    totalQuantity: number;
  };
  /** Promotion whose usage counter is reserved inside the transaction. */
  promotionId?: number;
}

export interface DispenseAllocation {
  productId: number;
  batchId: number;
  quantity: number;
  unit: string;
  unitPrice: number;
}

export interface UnifiedDispenseResult {
  dispenseRecordId: number;
  saleId: number;
  invoiceNumber: string;
  claimId: number | null;
  journalEntryGroupId: string | null;
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  allocations: DispenseAllocation[];
  idempotentReplay: boolean;
  lineStatus?: "DISPENSED" | "PARTIALLY_DISPENSED";
  prescriptionStatus?: "DISPENSED" | "PARTIALLY_DISPENSED";
  dispensedQuantity?: number;
}

function affectedRows(result: unknown): number {
  const rows = result as [{ affectedRows?: number }] & { affectedRows?: number };
  return Number(rows?.[0]?.affectedRows ?? rows?.affectedRows ?? 0);
}

function requestHash(input: UnifiedDispenseInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        organizationId: input.organizationId,
        branchId: input.branchId,
        jurisdictionId: input.jurisdictionId,
        source: input.source,
        paymentMethod: input.paymentMethod,
        lines: input.lines.map((line) => ({
          productId: line.productId,
          batchId: line.batchId ?? null,
          quantity: line.quantity,
          unitPrice: line.unitPrice ?? null,
        })),
        discountAmount: input.discountAmount ?? 0,
        patientId: input.patientId ?? null,
        prescriptionId: input.prescriptionId ?? null,
        prescriptionLineId: input.prescriptionLine?.lineId ?? null,
        intakeId: input.intakeId ?? null,
      }),
    )
    .digest("hex");
}

async function findOrCreateGlAccount(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  input: { organizationId: number; branchId: number },
  accountKey: keyof typeof DISPENSE_GL_ACCOUNTS,
): Promise<number> {
  const spec = DISPENSE_GL_ACCOUNTS[accountKey];
  const existing = await tx
    .select()
    .from(generalLedgerAccounts)
    .where(
      and(
        eq(generalLedgerAccounts.organizationId, input.organizationId),
        eq(generalLedgerAccounts.code, spec.code),
        or(eq(generalLedgerAccounts.branchId, input.branchId), isNull(generalLedgerAccounts.branchId)),
      ),
    );
  // Prefer the branch-scoped account; fall back to an org-level one.
  const account = existing.find((row) => row.branchId === input.branchId) ?? existing[0];
  if (account) {
    if (account.active !== 1 || account.isPostingAllowed !== 1) {
      throw new DispenseError(
        "ACCOUNT_NOT_POSTABLE",
        `GL account ${spec.code} exists but is not postable; fix the chart of accounts before dispensing`,
      );
    }
    return account.id;
  }
  const inserted = await tx.insert(generalLedgerAccounts).values({
    organizationId: input.organizationId,
    branchId: input.branchId,
    code: spec.code,
    nameAr: spec.nameAr,
    nameEn: spec.nameEn,
    accountType: spec.accountType,
    normalBalance: spec.normalBalance,
    level: 0,
    isPostingAllowed: 1,
    active: 1,
  });
  return Number(inserted[0].insertId);
}

export async function executeUnifiedDispense(
  db: Db,
  input: UnifiedDispenseInput,
): Promise<UnifiedDispenseResult> {
  if (!input.lines.length) throw new DispenseError("PRODUCT_OUT_OF_SCOPE", "Dispense requires at least one line");
  if (shouldCreateClaimDraft(input.paymentMethod) && !input.patientId) {
    throw new DispenseError(
      "INSURANCE_PATIENT_REQUIRED",
      "Insurance dispensing requires a patient so a claim draft can be created",
    );
  }
  const discountAmount = roundMoney(input.discountAmount ?? 0);
  const hash = requestHash(input);
  const invoiceNumber =
    input.invoiceNumber ?? `DSP-${input.source.toUpperCase()}-${hash.slice(0, 16)}`;

  return db.transaction(async (tx) => {
    // 1) Idempotent replay: same key + same request returns the original
    //    result; same key + different request is a conflict.
    const existing = (
      await tx
        .select()
        .from(dispenseRecords)
        .where(eq(dispenseRecords.idempotencyKey, input.idempotencyKey))
        .limit(1)
    )[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.requestHash !== hash) {
        throw new DispenseError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key was already used for a different dispense request",
        );
      }
      const sale = (await tx.select().from(sales).where(eq(sales.id, existing.saleId)).limit(1))[0];
      return {
        dispenseRecordId: existing.id,
        saleId: existing.saleId,
        invoiceNumber: sale?.invoiceNumber ?? invoiceNumber,
        claimId: existing.claimId,
        journalEntryGroupId: existing.journalEntryGroupId,
        subtotal: roundMoney(Number(existing.totalAmount) + discountAmount),
        discountAmount,
        totalAmount: Number(existing.totalAmount),
        allocations: JSON.parse(existing.allocationsJson) as DispenseAllocation[],
        idempotentReplay: true,
      };
    }

    // 2) Resolve products and allocate/decrement stock. The conditional
    //    UPDATE is the oversell guard: it only succeeds while enough stock
    //    remains, checked atomically by the database inside this tx.
    const allocations: DispenseAllocation[] = [];
    const productById = new Map<number, typeof products.$inferSelect>();
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const decrement = async (productId: number, batchId: number, quantity: number, unit: string, unitPrice: number) => {
      const updated = await tx
        .update(inventoryBatches)
        .set({ quantityOnHand: sql`${inventoryBatches.quantityOnHand} - ${quantity.toFixed(3)}` })
        .where(
          and(
            eq(inventoryBatches.id, batchId),
            eq(inventoryBatches.productId, productId),
            eq(inventoryBatches.organizationId, input.organizationId),
            eq(inventoryBatches.branchId, input.branchId),
            eq(inventoryBatches.jurisdictionId, input.jurisdictionId),
            sql`${inventoryBatches.quantityOnHand} >= ${quantity.toFixed(3)}`,
          ),
        )
        .execute();
      if (affectedRows(updated) !== 1) {
        throw new DispenseError("INSUFFICIENT_STOCK", "Insufficient stock");
      }
      allocations.push({ productId, batchId, quantity, unit, unitPrice });
    };

    for (const line of input.lines) {
      if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
        throw new DispenseError("PRODUCT_OUT_OF_SCOPE", "Dispensed quantity must be positive");
      }
      let product = productById.get(line.productId);
      if (!product) {
        product = (
          await tx
            .select()
            .from(products)
            .where(
              and(
                eq(products.id, line.productId),
                eq(products.organizationId, input.organizationId),
                eq(products.jurisdictionId, input.jurisdictionId),
                eq(products.active, 1),
              ),
            )
            .limit(1)
        )[0];
        if (!product) {
          throw new DispenseError("PRODUCT_OUT_OF_SCOPE", "Product is outside the branch organization or jurisdiction");
        }
        productById.set(line.productId, product);
      }
      const unitPrice = roundMoney(line.unitPrice ?? Number(product.officialPrice));
      const unit = line.unit ?? "وحدة";
      if (line.batchId) {
        await decrement(line.productId, line.batchId, line.quantity, unit, unitPrice);
      } else {
        const batches = await tx
          .select()
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.productId, line.productId),
              eq(inventoryBatches.organizationId, input.organizationId),
              eq(inventoryBatches.branchId, input.branchId),
              eq(inventoryBatches.jurisdictionId, input.jurisdictionId),
              sql`${inventoryBatches.quantityOnHand} > 0`,
            ),
          )
          .orderBy(asc(inventoryBatches.expiryDate), asc(inventoryBatches.id));
        let plan;
        try {
          plan = allocateFefo(
            batches.map((batch) => ({
              batchId: batch.id,
              expiryDate: new Date(batch.expiryDate),
              quantityOnHand: Number(batch.quantityOnHand),
            })),
            line.quantity,
            startOfDay,
          );
        } catch {
          throw new DispenseError("INSUFFICIENT_STOCK", "Insufficient stock");
        }
        for (const allocation of plan) {
          await decrement(line.productId, allocation.batchId, allocation.quantity, unit, unitPrice);
        }
      }
    }

    const subtotal = roundMoney(
      allocations.reduce((sum, allocation) => sum + allocation.quantity * allocation.unitPrice, 0),
    );
    if (discountAmount > subtotal) {
      throw new DispenseError("PRODUCT_OUT_OF_SCOPE", "Discount exceeds dispense subtotal");
    }
    const totalAmount = roundMoney(subtotal - discountAmount);

    // 3) Sale + items.
    const insertedSale = await tx.insert(sales).values({
      organizationId: input.organizationId,
      branchId: input.branchId,
      jurisdictionId: input.jurisdictionId,
      cashierId: input.actorUserId,
      invoiceNumber,
      subtotal: subtotal.toFixed(2),
      discountAmount: discountAmount.toFixed(2),
      totalAmount: totalAmount.toFixed(2),
      discountValidation: "MOH_7_PERCENT",
      paymentMethod: input.paymentMethod,
      etaStatus: "pending",
      saleStatus: "completed",
    });
    const saleId = Number(insertedSale[0].insertId);
    await tx.insert(saleItems).values(
      allocations.map((allocation) => ({
        saleId,
        productId: allocation.productId,
        batchId: allocation.batchId,
        unit: allocation.unit,
        quantity: allocation.quantity.toFixed(3),
        unitPrice: allocation.unitPrice.toFixed(2),
      })),
    );

    if (input.promotionId) {
      const updated = await tx
        .update(promotions)
        .set({ usageCount: sql`${promotions.usageCount} + 1` })
        .where(
          and(
            eq(promotions.id, input.promotionId),
            eq(promotions.status, "active"),
            or(
              isNull(promotions.usageLimit),
              sql`${promotions.usageCount} < ${promotions.usageLimit}`,
            ),
          ),
        )
        .execute();
      if (affectedRows(updated) !== 1) {
        throw new DispenseError("PROMOTION_UNAVAILABLE", "Promotion usage could not be reserved");
      }
    }

    // 4) Insurance claim draft + lines (never submitted externally here).
    let claimId: number | null = null;
    if (shouldCreateClaimDraft(input.paymentMethod)) {
      let payerCode = input.insurance?.payerCode;
      let memberId = input.insurance?.memberId;
      if (!payerCode || !memberId) {
        const member = (
          await tx
            .select()
            .from(insuranceMembers)
            .where(
              and(
                eq(insuranceMembers.organizationId, input.organizationId),
                eq(insuranceMembers.jurisdictionId, input.jurisdictionId),
                eq(insuranceMembers.patientId, input.patientId!),
              ),
            )
            .limit(1)
        )[0];
        payerCode = payerCode ?? member?.payerCode ?? "PENDING_PAYER";
        memberId = memberId ?? member?.id;
      }
      const insertedClaim = await tx.insert(insuranceClaims).values({
        organizationId: input.organizationId,
        jurisdictionId: input.jurisdictionId,
        branchId: input.branchId,
        patientId: input.patientId!,
        memberId: memberId ?? null,
        encounterId: input.insurance?.encounterId ?? null,
        payerCode,
        claimNumber: `CLM-${saleId}-${hash.slice(0, 8)}`,
        status: "draft",
        credentialGate: "not_configured",
        totalAmount: totalAmount.toFixed(2),
        claimJson: JSON.stringify({
          source: input.source,
          saleId,
          invoiceNumber,
          prescriptionId: input.prescriptionId ?? null,
          prescriptionLineId: input.prescriptionLine?.lineId ?? null,
          intakeId: input.intakeId ?? null,
        }),
        idempotencyKey: `dispense-claim:${input.idempotencyKey}`.slice(0, 180),
        createdByUserId: input.actorUserId,
      });
      claimId = Number(insertedClaim[0].insertId);
      const byProduct = new Map<number, { quantity: number; amount: number }>();
      for (const allocation of allocations) {
        const entry = byProduct.get(allocation.productId) ?? { quantity: 0, amount: 0 };
        entry.quantity += allocation.quantity;
        entry.amount = roundMoney(entry.amount + allocation.quantity * allocation.unitPrice);
        byProduct.set(allocation.productId, entry);
      }
      await tx.insert(insuranceClaimLines).values(
        [...byProduct.entries()].map(([productId, entry]) => {
          const product = productById.get(productId)!;
          return {
            claimId: claimId!,
            serviceCode: product.sku,
            description: product.nameAr.slice(0, 240),
            quantity: entry.quantity.toFixed(3),
            requestedAmount: entry.amount.toFixed(2),
            adjudicationStatus: "pending" as const,
          };
        }),
      );
    }

    // 5) Balanced journal in the ERP general ledger.
    const journalLines = planDispenseJournal({
      paymentMethod: input.paymentMethod,
      subtotal,
      discountAmount,
    });
    let journalEntryGroupId: string | null = null;
    if (journalLines.length) {
      journalEntryGroupId = `dispense:${saleId}:${hash.slice(0, 12)}`;
      const entryValues = [];
      for (const line of journalLines) {
        const accountId = await findOrCreateGlAccount(tx, input, line.accountKey);
        entryValues.push({
          organizationId: input.organizationId,
          branchId: input.branchId,
          accountId,
          entryGroupId: journalEntryGroupId,
          debitAmount: line.debitAmount.toFixed(2),
          creditAmount: line.creditAmount.toFixed(2),
          sourceType: "dispense_sale",
          sourceId: String(saleId),
          createdByUserId: input.actorUserId,
        });
      }
      await tx.insert(generalLedgerEntries).values(entryValues);
    }

    // 6) e-prescription line/prescription status, guarded on the quantity
    //    the caller read so two pharmacists cannot dispense the same line
    //    twice concurrently.
    let lineStatus: UnifiedDispenseResult["lineStatus"];
    let prescriptionStatus: UnifiedDispenseResult["prescriptionStatus"];
    let dispensedQuantity: number | undefined;
    if (input.prescriptionLine) {
      const { lineId, prescriptionId, quantity, expectedDispensedQuantity, totalQuantity } =
        input.prescriptionLine;
      dispensedQuantity = expectedDispensedQuantity + quantity;
      const lineComplete = dispensedQuantity >= totalQuantity - 1e-9;
      lineStatus = lineComplete ? "DISPENSED" : "PARTIALLY_DISPENSED";
      const updated = await tx
        .update(ePrescriptionLines)
        .set({ dispensedQuantity: dispensedQuantity.toFixed(3), status: lineStatus })
        .where(
          and(
            eq(ePrescriptionLines.id, lineId),
            eq(ePrescriptionLines.prescriptionId, prescriptionId),
            eq(ePrescriptionLines.dispensedQuantity, expectedDispensedQuantity.toFixed(3)),
            inArray(ePrescriptionLines.status, ["ACTIVE", "PARTIALLY_DISPENSED"]),
          ),
        )
        .execute();
      if (affectedRows(updated) !== 1) {
        throw new DispenseError(
          "LINE_NOT_ELIGIBLE",
          "Prescription line changed concurrently; reload before dispensing",
        );
      }
      const allLines = await tx
        .select()
        .from(ePrescriptionLines)
        .where(eq(ePrescriptionLines.prescriptionId, prescriptionId));
      const allDispensed = allLines.every((item) =>
        item.id === lineId ? lineComplete : ["DISPENSED", "CANCELLED"].includes(item.status),
      );
      prescriptionStatus = allDispensed ? "DISPENSED" : "PARTIALLY_DISPENSED";
      await tx
        .update(ePrescriptions)
        .set({ status: prescriptionStatus })
        .where(
          and(
            eq(ePrescriptions.id, prescriptionId),
            eq(ePrescriptions.organizationId, input.organizationId),
            eq(ePrescriptions.branchId, input.branchId),
          ),
        );
    }

    // 7) Ledger row (unique idempotency key is the final race guard) + audit.
    const insertedRecord = await tx.insert(dispenseRecords).values({
      organizationId: input.organizationId,
      branchId: input.branchId,
      jurisdictionId: input.jurisdictionId,
      source: input.source,
      status: "dispensed",
      saleId,
      claimId,
      journalEntryGroupId,
      patientId: input.patientId ?? null,
      prescriptionId: input.prescriptionId ?? input.prescriptionLine?.prescriptionId ?? null,
      prescriptionLineId: input.prescriptionLine?.lineId ?? null,
      intakeId: input.intakeId ?? null,
      paymentMethod: input.paymentMethod,
      totalAmount: totalAmount.toFixed(2),
      allocationsJson: JSON.stringify(allocations),
      idempotencyKey: input.idempotencyKey,
      requestHash: hash,
      dispensedByUserId: input.actorUserId,
    });
    const dispenseRecordId = Number(insertedRecord[0].insertId);
    const createdAt = new Date().toISOString();
    await tx.insert(auditLogs).values({
      userId: input.actorUserId,
      organizationId: input.organizationId,
      branchId: input.branchId,
      jurisdictionId: input.jurisdictionId,
      action: "dispense_committed",
      entityType: "dispense_record",
      entityId: String(dispenseRecordId),
      previousHash: null,
      recordHash: hashAuditRecord({
        eventType: "dispense_committed",
        userId: input.actorUserId,
        organizationId: input.organizationId,
        branchId: input.branchId,
        jurisdictionId: input.jurisdictionId,
        requestId: String(dispenseRecordId),
        createdAt,
      }),
    });

    return {
      dispenseRecordId,
      saleId,
      invoiceNumber,
      claimId,
      journalEntryGroupId,
      subtotal,
      discountAmount,
      totalAmount,
      allocations,
      idempotentReplay: false,
      lineStatus,
      prescriptionStatus,
      dispensedQuantity,
    };
  });
}

/**
 * Reverse a committed dispense exactly once: restock the recorded FEFO
 * allocations, void the sale, cancel a still-draft claim, and post the
 * mirror journal — all in one transaction. A second return is rejected by
 * the conditional status transition.
 */
export async function executeDispenseReturn(
  db: Db,
  input: { organizationId: number; dispenseRecordId: number; actorUserId: number; reason?: string },
): Promise<{ dispenseRecordId: number; saleId: number; status: "returned" }> {
  return db.transaction(async (tx) => {
    const record = (
      await tx
        .select()
        .from(dispenseRecords)
        .where(
          and(
            eq(dispenseRecords.id, input.dispenseRecordId),
            eq(dispenseRecords.organizationId, input.organizationId),
          ),
        )
        .limit(1)
    )[0];
    if (!record) throw new DispenseError("NOT_FOUND", "Dispense record not found in this organization");
    if (record.status !== "dispensed") {
      throw new DispenseError("RETURN_NOT_ALLOWED", "Dispense was already returned");
    }
    let claim: typeof insuranceClaims.$inferSelect | undefined;
    if (record.claimId) {
      claim = (
        await tx.select().from(insuranceClaims).where(eq(insuranceClaims.id, record.claimId)).limit(1)
      )[0];
      if (claim && !["draft", "ready", "cancelled"].includes(claim.status)) {
        throw new DispenseError(
          "RETURN_NOT_ALLOWED",
          "Insurance claim already left draft; reverse it through the claims workflow first",
        );
      }
    }
    const transitioned = await tx
      .update(dispenseRecords)
      .set({ status: "returned", returnedByUserId: input.actorUserId, returnedAt: new Date() })
      .where(and(eq(dispenseRecords.id, record.id), eq(dispenseRecords.status, "dispensed")))
      .execute();
    if (affectedRows(transitioned) !== 1) {
      throw new DispenseError("RETURN_NOT_ALLOWED", "Dispense was already returned");
    }
    const allocations = JSON.parse(record.allocationsJson) as DispenseAllocation[];
    for (const allocation of allocations) {
      await tx
        .update(inventoryBatches)
        .set({ quantityOnHand: sql`${inventoryBatches.quantityOnHand} + ${allocation.quantity.toFixed(3)}` })
        .where(
          and(
            eq(inventoryBatches.id, allocation.batchId),
            eq(inventoryBatches.organizationId, record.organizationId),
            eq(inventoryBatches.branchId, record.branchId),
          ),
        )
        .execute();
    }
    await tx
      .update(sales)
      .set({ saleStatus: "voided" })
      .where(and(eq(sales.id, record.saleId), eq(sales.organizationId, record.organizationId)));
    if (claim && claim.status !== "cancelled") {
      await tx
        .update(insuranceClaims)
        .set({ status: "cancelled" })
        .where(eq(insuranceClaims.id, claim.id));
    }
    if (record.journalEntryGroupId) {
      const original = await tx
        .select()
        .from(generalLedgerEntries)
        .where(
          and(
            eq(generalLedgerEntries.organizationId, record.organizationId),
            eq(generalLedgerEntries.entryGroupId, record.journalEntryGroupId),
          ),
        );
      if (original.length) {
        await tx.insert(generalLedgerEntries).values(
          original.map((entry) => ({
            organizationId: record.organizationId,
            branchId: record.branchId,
            accountId: entry.accountId,
            entryGroupId: `${record.journalEntryGroupId}:return`,
            debitAmount: entry.creditAmount,
            creditAmount: entry.debitAmount,
            sourceType: "dispense_return",
            sourceId: String(record.saleId),
            createdByUserId: input.actorUserId,
          })),
        );
      }
    }
    const createdAt = new Date().toISOString();
    await tx.insert(auditLogs).values({
      userId: input.actorUserId,
      organizationId: record.organizationId,
      branchId: record.branchId,
      jurisdictionId: record.jurisdictionId,
      action: "dispense_returned",
      entityType: "dispense_record",
      entityId: String(record.id),
      previousHash: null,
      recordHash: hashAuditRecord({
        eventType: "dispense_returned",
        userId: input.actorUserId,
        organizationId: record.organizationId,
        branchId: record.branchId,
        jurisdictionId: record.jurisdictionId,
        requestId: String(record.id),
        createdAt,
      }),
    });
    return { dispenseRecordId: record.id, saleId: record.saleId, status: "returned" as const };
  });
}
