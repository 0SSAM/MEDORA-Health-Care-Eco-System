import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import {
  adverseEventReports, auditLogs, branches, branchUsers, clinicalScreeningRules,
  controlledRegisterEntries, datamatrixScanLog, dispenseRecords, dispensingChecks, formularyItems,
  goodsReceiptLines, goodsReceipts, healthcarePatients, interBranchTransferLines,
  interBranchTransfers, inventoryBatches, organizationMemberships,
  patientMedicationProfiles, patientMedications, pharmacistInterventions,
  pharmacyBranchProfiles, pharmacyPriceHistory, pharmacyServiceBookings,
  products, purchaseOrders, recallActions, recallCampaigns, refillPlans,
  stockMovements, stocktakeLines, stocktakeSessions, substitutionRecords,
  supplierInvoices, suppliers, wardStock, wardStockRequestLines,
  wardStockRequests,
} from "../../drizzle/schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { parseGs1DataMatrix } from "../domain/gs1-datamatrix";
import { decryptPatientValue, encryptPatientValue } from "../domain/patient-registration";
import {
  PHARMACY_TYPE_SERVICES, adherencePercent, canTransitionDispensingQueue,
  canTransitionRecall, canTransitionServiceBooking, canTransitionWardRequest,
  controlledBalance, expiryBucket, pharmacyCountryDefaults, refillDueDate,
  refillState, screenMedication, stocktakeVariance, substitutionAllowed,
  threeWayMatch, type PharmacyType,
} from "../domain/pharmacy-operations-policy";

/**
 * Pharmacy operations (0070) — one integrated workspace for every pharmacy
 * type in Egypt, Saudi Arabia and Oman. External authority/payer actions
 * are manual records only (externalGate stays not_configured); clinical
 * screening uses only locally verified rules entered by the pharmacy.
 */

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Area = "read" | "clinical" | "inventory" | "admin" | "controlled";
const AREA_ORG_ROLES: Record<Area, readonly string[]> = {
  read: ["owner", "org_admin", "clinical_lead", "operations_manager", "staff", "compliance_officer", "auditor"],
  clinical: ["owner", "org_admin", "clinical_lead", "operations_manager", "staff"],
  inventory: ["owner", "org_admin", "clinical_lead", "operations_manager", "staff"],
  admin: ["owner", "org_admin", "operations_manager"],
  controlled: ["owner", "org_admin", "clinical_lead", "operations_manager", "staff"],
};

function dbOrThrow(db: Awaited<ReturnType<typeof getDb>>): Db {
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}
function encrypt(value: string): string {
  try { return encryptPatientValue(value); }
  catch { throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical encryption key is not configured" }); }
}
const hashRef = (value?: string) => value
  ? createHash("sha256").update(value.trim().toLowerCase()).digest("hex") : null;
const maskRef = (value?: string) => value
  ? `${value.slice(0, 2)}•••${value.slice(-2)}` : null;
function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
}
const parseCodes = (value: string | null | undefined): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch { return value.split(",").map(item => item.trim()).filter(Boolean); }
};

async function assertScope(db: Db, user: { id: number; role: string }, area: Area, organizationId: number, branchId: number) {
  if (!["admin", "manager", "pharmacist"].includes(user.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Pharmacy operations require admin, manager or pharmacist role" });
  }
  const branch = await db.select({ id: branches.id }).from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId), eq(branches.active, 1))).limit(1);
  if (!branch.length) throw new TRPCError({ code: "NOT_FOUND", message: "Branch is outside the organization scope" });
  if (user.role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.organizationId, organizationId),
      eq(organizationMemberships.userId, user.id), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !AREA_ORG_ROLES[area].includes(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Organization role is not permitted for this pharmacy area" });
  }
  const branchMembership = await db.select({ id: branchUsers.id }).from(branchUsers)
    .where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, user.id), eq(branchUsers.active, 1))).limit(1);
  if (!branchMembership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Branch access denied" });
}

type AuditWriter = Pick<Db, "select" | "insert">;
async function writeAudit(db: AuditWriter, input: {
  userId: number; organizationId: number; branchId: number;
  action: string; entityType: string; entityId: number;
}) {
  const previous = await db.select({ recordHash: auditLogs.recordHash }).from(auditLogs)
    .where(and(eq(auditLogs.organizationId, input.organizationId), eq(auditLogs.branchId, input.branchId)))
    .orderBy(desc(auditLogs.id)).limit(1);
  const previousHash = previous[0]?.recordHash ?? null;
  const recordHash = hashAuditRecord({
    previousHash, eventType: input.action, userId: input.userId,
    organizationId: input.organizationId, branchId: input.branchId,
    requestId: `${input.entityType}:${input.entityId}`, createdAt: new Date().toISOString(),
  });
  await db.insert(auditLogs).values({
    userId: input.userId, organizationId: input.organizationId, branchId: input.branchId,
    action: input.action, entityType: input.entityType, entityId: String(input.entityId),
    previousHash, recordHash,
  });
}

const scope = z.object({
  organizationId: z.number().int().positive(),
  branchId: z.number().int().positive(),
});
const idempotencyKey = z.string().min(8).max(180);
const countryCode = z.enum(["EG", "SA", "OM"]);

async function assertPatient(db: Db, organizationId: number, branchId: number, patientId: number) {
  const rows = await db.select({ id: healthcarePatients.id }).from(healthcarePatients)
    .where(and(eq(healthcarePatients.id, patientId), eq(healthcarePatients.organizationId, organizationId),
      eq(healthcarePatients.branchId, branchId), eq(healthcarePatients.active, 1))).limit(1);
  if (!rows.length) throw new TRPCError({ code: "NOT_FOUND", message: "Patient is outside the branch scope" });
}
async function assertProduct(db: Db, organizationId: number, productId: number) {
  const rows = await db.select().from(products)
    .where(and(eq(products.id, productId), eq(products.organizationId, organizationId))).limit(1);
  if (!rows.length) throw new TRPCError({ code: "NOT_FOUND", message: "Product is outside the organization scope" });
  return rows[0];
}

export const pharmacyOperationsRouter = router({
  summary: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const now = new Date();
    const [batches, refills, recalls, checks, services, interventions, adverse, ward, invoices, profile] = await Promise.all([
      db.select().from(inventoryBatches).where(and(
        eq(inventoryBatches.organizationId, input.organizationId),
        eq(inventoryBatches.branchId, input.branchId),
        sql`${inventoryBatches.quantityOnHand} > 0`,
      )).limit(2000),
      db.select().from(refillPlans).where(and(
        eq(refillPlans.organizationId, input.organizationId),
        eq(refillPlans.branchId, input.branchId),
        eq(refillPlans.status, "active"),
      )).limit(1000),
      db.select({ id: recallCampaigns.id }).from(recallCampaigns).where(and(
        eq(recallCampaigns.organizationId, input.organizationId),
        eq(recallCampaigns.branchId, input.branchId),
        sql`${recallCampaigns.status} IN ('open','quarantined','notifying','disposition')`,
      )),
      db.select({ id: dispensingChecks.id, queueStatus: dispensingChecks.queueStatus }).from(dispensingChecks).where(and(
        eq(dispensingChecks.organizationId, input.organizationId),
        eq(dispensingChecks.branchId, input.branchId),
        sql`${dispensingChecks.queueStatus} IN ('received','in_preparation','pending_final_check','ready','will_call')`,
      )),
      db.select({ id: pharmacyServiceBookings.id }).from(pharmacyServiceBookings).where(and(
        eq(pharmacyServiceBookings.organizationId, input.organizationId),
        eq(pharmacyServiceBookings.branchId, input.branchId),
        sql`${pharmacyServiceBookings.status} IN ('requested','scheduled','checked_in')`,
      )),
      db.select({ id: pharmacistInterventions.id }).from(pharmacistInterventions).where(and(
        eq(pharmacistInterventions.organizationId, input.organizationId),
        eq(pharmacistInterventions.branchId, input.branchId),
        sql`${pharmacistInterventions.status} IN ('open','pending_prescriber')`,
      )),
      db.select({ id: adverseEventReports.id }).from(adverseEventReports).where(and(
        eq(adverseEventReports.organizationId, input.organizationId),
        eq(adverseEventReports.branchId, input.branchId),
        sql`${adverseEventReports.status} IN ('open','under_review')`,
      )),
      db.select({ id: wardStockRequests.id }).from(wardStockRequests).where(and(
        eq(wardStockRequests.organizationId, input.organizationId),
        eq(wardStockRequests.branchId, input.branchId),
        sql`${wardStockRequests.status} IN ('requested','approved','preparing')`,
      )),
      db.select({ id: supplierInvoices.id, status: supplierInvoices.status }).from(supplierInvoices).where(and(
        eq(supplierInvoices.organizationId, input.organizationId),
        eq(supplierInvoices.branchId, input.branchId),
        sql`${supplierInvoices.status} IN ('draft','variance','approved','partially_paid')`,
      )),
      db.select().from(pharmacyBranchProfiles).where(and(
        eq(pharmacyBranchProfiles.organizationId, input.organizationId),
        eq(pharmacyBranchProfiles.branchId, input.branchId),
      )).limit(1),
    ]);
    const available = batches.filter(batch => batch.status === "available");
    return {
      profile: profile[0] ?? null,
      stockValueAtCost: Math.round(available.reduce(
        (sum, batch) => sum + Number(batch.quantityOnHand) * Number(batch.unitCost ?? 0), 0) * 1000) / 1000,
      expiredBatches: batches.filter(batch => expiryBucket(new Date(batch.expiryDate), now) === "expired").length,
      expiringWithin30Days: available.filter(batch => expiryBucket(new Date(batch.expiryDate), now) === "within_30_days").length,
      quarantinedBatches: batches.filter(batch => ["quarantined", "recalled"].includes(batch.status)).length,
      lowStockBatches: available.filter(batch => Number(batch.quantityOnHand) <= Number(batch.reorderPoint)).length,
      refillsDue: refills.filter(plan => ["due", "overdue"].includes(refillState({
        nextDueAt: new Date(plan.nextDueAt), refillsAuthorized: plan.refillsAuthorized,
        refillsUsed: plan.refillsUsed, status: plan.status, now,
      }))).length,
      openRecalls: recalls.length,
      dispensingQueue: checks.length,
      pendingFinalChecks: checks.filter(check => check.queueStatus === "pending_final_check").length,
      upcomingServices: services.length,
      openInterventions: interventions.length,
      openAdverseEvents: adverse.length,
      openWardRequests: ward.length,
      supplierInvoicesNeedingAttention: invoices.filter(invoice => ["draft", "variance"].includes(invoice.status)).length,
    };
  }),

  branchProfile: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const rows = await db.select().from(pharmacyBranchProfiles).where(and(
      eq(pharmacyBranchProfiles.organizationId, input.organizationId),
      eq(pharmacyBranchProfiles.branchId, input.branchId),
    )).limit(1);
    return rows[0] ?? null;
  }),

  upsertBranchProfile: protectedProcedure.input(scope.extend({
    pharmacyType: z.enum(["independent", "chain_branch", "hospital_inpatient", "hospital_outpatient", "specialty", "online", "mail_order", "compounding", "central_fill", "long_term_care", "distributor", "veterinary", "other"]),
    countryCode,
    licenseAuthority: z.string().trim().max(240).optional(),
    licenseReference: z.string().trim().max(160).optional(),
    licenseExpiresAt: z.coerce.date().optional(),
    pharmacistInChargeUserId: z.number().int().positive().optional(),
    services: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
    operatingSettings: z.record(z.string(), z.unknown()).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "admin", input.organizationId, input.branchId);
    const defaults = pharmacyCountryDefaults(input.countryCode)!;
    const values = {
      organizationId: input.organizationId,
      branchId: input.branchId,
      pharmacyType: input.pharmacyType,
      countryCode: input.countryCode,
      currencyCode: defaults.currencyCode,
      licenseAuthority: input.licenseAuthority ?? null,
      licenseReferenceMasked: maskRef(input.licenseReference),
      licenseReferenceHash: hashRef(input.licenseReference),
      licenseExpiresAt: input.licenseExpiresAt ?? null,
      pharmacistInChargeUserId: input.pharmacistInChargeUserId ?? null,
      servicesJson: JSON.stringify(input.services ?? PHARMACY_TYPE_SERVICES[input.pharmacyType as PharmacyType]),
      operatingSettingsJson: input.operatingSettings ? JSON.stringify(input.operatingSettings) : null,
      externalGate: "not_configured" as const,
      active: 1,
    };
    const existing = (await db.select().from(pharmacyBranchProfiles).where(and(
      eq(pharmacyBranchProfiles.organizationId, input.organizationId),
      eq(pharmacyBranchProfiles.branchId, input.branchId),
    )).limit(1))[0];
    const id = await db.transaction(async tx => {
      let profileId: number;
      if (existing) {
        await tx.update(pharmacyBranchProfiles).set(values).where(eq(pharmacyBranchProfiles.id, existing.id));
        profileId = existing.id;
      } else {
        const inserted = await tx.insert(pharmacyBranchProfiles).values({ ...values, createdByUserId: ctx.user.id });
        profileId = Number(inserted[0].insertId);
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_profile_upserted", entityType: "pharmacy_branch_profile", entityId: profileId });
      return profileId;
    });
    return { profileId: id, currencyCode: defaults.currencyCode, timezone: defaults.timezone, externalGate: "not_configured" as const };
  }),

  products: protectedProcedure.input(scope.extend({
    search: z.string().trim().max(120).optional(),
    scheduleClass: z.enum(["otc", "rx", "controlled", "narcotic", "restricted"]).optional(),
    limit: z.number().int().min(1).max(300).default(100),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const rows = await db.select().from(products).where(and(
      eq(products.organizationId, input.organizationId),
      eq(products.active, 1),
      input.scheduleClass ? eq(products.scheduleClass, input.scheduleClass) : undefined,
      input.search ? sql`(${products.nameAr} LIKE ${`%${input.search}%`} OR ${products.nameEn} LIKE ${`%${input.search}%`} OR ${products.sku} LIKE ${`%${input.search}%`} OR ${products.barcode} LIKE ${`%${input.search}%`} OR ${products.genericName} LIKE ${`%${input.search}%`})` : undefined,
    )).orderBy(asc(products.nameAr)).limit(input.limit);
    return rows;
  }),

  upsertProductProfile: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive(),
    genericName: z.string().trim().max(240).optional(),
    strength: z.string().trim().max(120).optional(),
    dosageForm: z.string().trim().max(120).optional(),
    packSize: z.string().trim().max(120).optional(),
    baseUnit: z.string().trim().min(1).max(40).optional(),
    dispenseUnit: z.string().trim().max(40).optional(),
    unitsPerPack: z.number().positive().max(100000).optional(),
    manufacturer: z.string().trim().max(220).optional(),
    registrationNumber: z.string().trim().max(120).optional(),
    countryCode: countryCode.optional(),
    scheduleClass: z.enum(["otc", "rx", "controlled", "narcotic", "restricted"]).optional(),
    controlledSchedule: z.string().trim().max(80).optional(),
    storageCondition: z.enum(["room_temperature", "refrigerated", "frozen", "controlled_room", "protect_from_light", "other"]).optional(),
    substitutionGroup: z.string().trim().max(160).optional(),
    therapeuticGroup: z.string().trim().max(160).optional(),
    ingredientCodes: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
    atcCode: z.string().trim().max(40).optional(),
    minStock: z.number().nonnegative().optional(),
    maxStock: z.number().nonnegative().optional(),
    preferredSupplierId: z.number().int().positive().optional(),
    costPrice: z.number().nonnegative().optional(),
    sellingPrice: z.number().nonnegative().optional(),
    requiresPrescription: z.boolean().optional(),
    priceChangeReason: z.string().trim().min(3).max(500).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const product = await assertProduct(db, input.organizationId, input.productId);
    const priceChanged = (input.sellingPrice !== undefined && input.sellingPrice !== Number(product.officialPrice))
      || (input.costPrice !== undefined && input.costPrice !== Number(product.costPrice ?? -1));
    if (priceChanged && !input.priceChangeReason) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Price change reason is required" });
    }
    await db.transaction(async tx => {
      await tx.update(products).set({
        genericName: input.genericName ?? product.genericName,
        strength: input.strength ?? product.strength,
        dosageForm: input.dosageForm ?? product.dosageForm,
        packSize: input.packSize ?? product.packSize,
        baseUnit: input.baseUnit ?? product.baseUnit,
        dispenseUnit: input.dispenseUnit ?? product.dispenseUnit,
        unitsPerPack: input.unitsPerPack?.toFixed(3) ?? product.unitsPerPack,
        manufacturer: input.manufacturer ?? product.manufacturer,
        registrationNumber: input.registrationNumber ?? product.registrationNumber,
        countryCode: input.countryCode ?? product.countryCode,
        scheduleClass: input.scheduleClass ?? product.scheduleClass,
        controlledSchedule: input.controlledSchedule ?? product.controlledSchedule,
        storageCondition: input.storageCondition ?? product.storageCondition,
        substitutionGroup: input.substitutionGroup ?? product.substitutionGroup,
        therapeuticGroup: input.therapeuticGroup ?? product.therapeuticGroup,
        ingredientCodesJson: input.ingredientCodes ? JSON.stringify(input.ingredientCodes) : product.ingredientCodesJson,
        atcCode: input.atcCode ?? product.atcCode,
        minStock: input.minStock?.toFixed(3) ?? product.minStock,
        maxStock: input.maxStock?.toFixed(3) ?? product.maxStock,
        preferredSupplierId: input.preferredSupplierId ?? product.preferredSupplierId,
        costPrice: input.costPrice?.toFixed(3) ?? product.costPrice,
        officialPrice: input.sellingPrice?.toFixed(3) ?? product.officialPrice,
        requiresPrescription: input.requiresPrescription === undefined
          ? product.requiresPrescription : input.requiresPrescription ? 1 : 0,
      }).where(eq(products.id, product.id));
      if (priceChanged) {
        await tx.insert(pharmacyPriceHistory).values({
          organizationId: input.organizationId,
          branchId: input.branchId,
          productId: product.id,
          countryCode: input.countryCode ?? product.countryCode,
          currencyCode: input.countryCode ? pharmacyCountryDefaults(input.countryCode)!.currencyCode : "EGP",
          oldCostPrice: product.costPrice,
          newCostPrice: input.costPrice?.toFixed(3) ?? product.costPrice,
          oldSellingPrice: product.officialPrice,
          newSellingPrice: input.sellingPrice?.toFixed(3) ?? product.officialPrice,
          reason: input.priceChangeReason!,
          approvedByUserId: ctx.user.id,
          createdByUserId: ctx.user.id,
        });
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_product_profile_updated", entityType: "product", entityId: product.id });
    });
    return { productId: product.id, priceChanged };
  }),

  batches: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive().optional(),
    status: z.enum(["available", "quarantined", "recalled", "expired", "damaged", "returned_to_supplier", "disposed"]).optional(),
    limit: z.number().int().min(1).max(500).default(200),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const rows = await db.select().from(inventoryBatches).where(and(
      eq(inventoryBatches.organizationId, input.organizationId),
      eq(inventoryBatches.branchId, input.branchId),
      input.productId ? eq(inventoryBatches.productId, input.productId) : undefined,
      input.status ? eq(inventoryBatches.status, input.status) : undefined,
    )).orderBy(asc(inventoryBatches.expiryDate)).limit(input.limit);
    const now = new Date();
    return rows.map(row => ({ ...row, expiryBucket: expiryBucket(new Date(row.expiryDate), now) }));
  }),

  setBatchHold: protectedProcedure.input(scope.extend({
    batchId: z.number().int().positive(),
    status: z.enum(["available", "quarantined", "recalled", "expired", "damaged", "returned_to_supplier", "disposed"]),
    reason: z.string().trim().min(3).max(1000),
    witnessUserId: z.number().int().positive().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const batch = (await db.select().from(inventoryBatches).where(and(
      eq(inventoryBatches.id, input.batchId),
      eq(inventoryBatches.organizationId, input.organizationId),
      eq(inventoryBatches.branchId, input.branchId),
    )).limit(1))[0];
    if (!batch) throw new TRPCError({ code: "NOT_FOUND", message: "Batch is outside the branch scope" });
    const product = await assertProduct(db, input.organizationId, batch.productId);
    const controlled = ["controlled", "narcotic"].includes(product.scheduleClass);
    if (controlled && ["disposed", "returned_to_supplier"].includes(input.status)
      && (!input.witnessUserId || input.witnessUserId === ctx.user.id)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Controlled disposal/return requires a witness" });
    }
    const quantity = Number(batch.quantityOnHand);
    const removing = ["disposed", "returned_to_supplier"].includes(input.status);
    await db.transaction(async tx => {
      const updated = await tx.update(inventoryBatches).set({
        status: input.status,
        quantityOnHand: removing ? "0.000" : batch.quantityOnHand,
      }).where(and(eq(inventoryBatches.id, batch.id), eq(inventoryBatches.status, batch.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Batch status changed concurrently" });
      await tx.insert(stockMovements).values({
        organizationId: input.organizationId, branchId: input.branchId,
        jurisdictionId: batch.jurisdictionId, productId: batch.productId, batchId: batch.id,
        movementType: input.status === "available" ? "release"
          : input.status === "recalled" ? "recall"
            : input.status === "disposed" ? "disposal"
              : input.status === "returned_to_supplier" ? "supplier_return" : "quarantine",
        quantityDelta: removing ? (-quantity).toFixed(3) : "0.000",
        quantityBefore: quantity.toFixed(3),
        quantityAfter: removing ? "0.000" : quantity.toFixed(3),
        unitCost: batch.unitCost,
        sourceType: "batch_hold", sourceId: String(batch.id), reason: input.reason,
        idempotencyKey: `batch-hold:${batch.id}:${batch.status}:${input.status}:${Date.now()}`,
        createdByUserId: ctx.user.id,
      });
      if (controlled && removing) {
        const previous = await tx.select().from(controlledRegisterEntries).where(and(
          eq(controlledRegisterEntries.organizationId, input.organizationId),
          eq(controlledRegisterEntries.branchId, input.branchId),
          eq(controlledRegisterEntries.productId, batch.productId),
        )).orderBy(desc(controlledRegisterEntries.id));
        await tx.insert(controlledRegisterEntries).values({
          organizationId: input.organizationId, branchId: input.branchId,
          productId: batch.productId, batchId: batch.id,
          entryType: input.status === "disposed" ? "destruction" : "supplier_return",
          quantityDelta: (-quantity).toFixed(3),
          balanceAfter: controlledBalance(previous[0] ? Number(previous[0].balanceAfter) : quantity, -quantity).toFixed(3),
          sourceType: "batch_hold", sourceId: String(batch.id),
          witnessUserId: input.witnessUserId, reason: input.reason,
          idempotencyKey: `controlled-hold:${batch.id}:${input.status}:${Date.now()}`,
          createdByUserId: ctx.user.id,
        });
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_batch_${input.status}`, entityType: "inventory_batch", entityId: batch.id });
    });
    return { batchId: batch.id, status: input.status };
  }),

  stockMovements: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(500).default(200),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    return db.select().from(stockMovements).where(and(
      eq(stockMovements.organizationId, input.organizationId),
      eq(stockMovements.branchId, input.branchId),
      input.productId ? eq(stockMovements.productId, input.productId) : undefined,
    )).orderBy(desc(stockMovements.id)).limit(input.limit);
  }),

  stocktakes: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    return db.select().from(stocktakeSessions).where(and(
      eq(stocktakeSessions.organizationId, input.organizationId),
      eq(stocktakeSessions.branchId, input.branchId),
    )).orderBy(desc(stocktakeSessions.id)).limit(100);
  }),

  createStocktake: protectedProcedure.input(scope.extend({
    title: z.string().trim().min(3).max(220),
    blindCount: z.boolean().default(true),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const existing = (await db.select().from(stocktakeSessions)
      .where(eq(stocktakeSessions.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { sessionId: existing.id, status: existing.status, reused: true };
    const batches = await db.select().from(inventoryBatches).where(and(
      eq(inventoryBatches.organizationId, input.organizationId),
      eq(inventoryBatches.branchId, input.branchId),
    )).limit(5000);
    const sessionId = await db.transaction(async tx => {
      const inserted = await tx.insert(stocktakeSessions).values({
        organizationId: input.organizationId, branchId: input.branchId,
        title: input.title, status: "counting", blindCount: input.blindCount ? 1 : 0,
        startedAt: new Date(), idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      if (batches.length) {
        await tx.insert(stocktakeLines).values(batches.map(batch => ({
          sessionId: id, organizationId: input.organizationId, branchId: input.branchId,
          productId: batch.productId, batchId: batch.id,
          expectedQuantity: batch.quantityOnHand,
        })));
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_stocktake_created", entityType: "stocktake_session", entityId: id });
      return id;
    });
    return { sessionId, status: "counting" as const, lineCount: batches.length, reused: false };
  }),

  stocktakeLines: protectedProcedure.input(scope.extend({
    sessionId: z.number().int().positive(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const session = (await db.select().from(stocktakeSessions).where(and(
      eq(stocktakeSessions.id, input.sessionId),
      eq(stocktakeSessions.organizationId, input.organizationId),
      eq(stocktakeSessions.branchId, input.branchId),
    )).limit(1))[0];
    if (!session) throw new TRPCError({ code: "NOT_FOUND", message: "Stocktake is outside the branch scope" });
    const lines = await db.select().from(stocktakeLines)
      .where(eq(stocktakeLines.sessionId, session.id)).orderBy(asc(stocktakeLines.id)).limit(5000);
    return lines.map(line => session.blindCount === 1 && line.countedQuantity === null
      ? { ...line, expectedQuantity: null }
      : line);
  }),

  countStocktakeLine: protectedProcedure.input(scope.extend({
    sessionId: z.number().int().positive(),
    lineId: z.number().int().positive(),
    countedQuantity: z.number().nonnegative(),
    reason: z.string().trim().max(500).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const session = (await db.select().from(stocktakeSessions).where(and(
      eq(stocktakeSessions.id, input.sessionId),
      eq(stocktakeSessions.organizationId, input.organizationId),
      eq(stocktakeSessions.branchId, input.branchId),
    )).limit(1))[0];
    if (!session || session.status !== "counting") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Stocktake is not in counting state" });
    }
    const line = (await db.select().from(stocktakeLines).where(and(
      eq(stocktakeLines.id, input.lineId), eq(stocktakeLines.sessionId, session.id),
    )).limit(1))[0];
    if (!line) throw new TRPCError({ code: "NOT_FOUND", message: "Stocktake line not found" });
    const variance = stocktakeVariance(Number(line.expectedQuantity), input.countedQuantity);
    if (variance.requiresReason && !input.reason) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Variance reason is required" });
    }
    await db.update(stocktakeLines).set({
      countedQuantity: input.countedQuantity.toFixed(3),
      varianceQuantity: variance.variance.toFixed(3),
      reason: input.reason ?? null,
      countedByUserId: ctx.user.id, countedAt: new Date(),
    }).where(eq(stocktakeLines.id, line.id));
    return { lineId: line.id, ...variance };
  }),

  transitionStocktake: protectedProcedure.input(scope.extend({
    sessionId: z.number().int().positive(),
    to: z.enum(["pending_review", "approved", "posted", "cancelled"]),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, input.to === "pending_review" ? "inventory" : "admin",
      input.organizationId, input.branchId);
    const session = (await db.select().from(stocktakeSessions).where(and(
      eq(stocktakeSessions.id, input.sessionId),
      eq(stocktakeSessions.organizationId, input.organizationId),
      eq(stocktakeSessions.branchId, input.branchId),
    )).limit(1))[0];
    if (!session) throw new TRPCError({ code: "NOT_FOUND", message: "Stocktake is outside the branch scope" });
    const allowed: Record<string, string[]> = {
      counting: ["pending_review", "cancelled"],
      pending_review: ["approved", "cancelled"],
      approved: ["posted", "cancelled"],
      posted: [], cancelled: [], draft: ["cancelled"],
    };
    if (!allowed[session.status]?.includes(input.to)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Stocktake cannot move ${session.status} -> ${input.to}` });
    }
    if (input.to === "approved" && session.createdByUserId === ctx.user.id && ctx.user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Stocktake creator cannot approve it" });
    }
    const lines = await db.select().from(stocktakeLines).where(eq(stocktakeLines.sessionId, session.id));
    if (input.to === "pending_review" && lines.some(line => line.countedQuantity === null)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "All stocktake lines must be counted first" });
    }
    await db.transaction(async tx => {
      if (input.to === "posted") {
        for (const line of lines) {
          const counted = Number(line.countedQuantity ?? line.expectedQuantity);
          const variance = counted - Number(line.expectedQuantity);
          if (variance === 0) continue;
          const batch = (await tx.select().from(inventoryBatches)
            .where(eq(inventoryBatches.id, line.batchId)).limit(1))[0];
          if (!batch) continue;
          await tx.update(inventoryBatches).set({ quantityOnHand: counted.toFixed(3) })
            .where(eq(inventoryBatches.id, batch.id));
          await tx.insert(stockMovements).values({
            organizationId: input.organizationId, branchId: input.branchId,
            jurisdictionId: batch.jurisdictionId, productId: line.productId, batchId: line.batchId,
            movementType: "stocktake", quantityDelta: variance.toFixed(3),
            quantityBefore: line.expectedQuantity, quantityAfter: counted.toFixed(3),
            unitCost: batch.unitCost, sourceType: "stocktake_session",
            sourceId: String(session.id), reason: line.reason,
            idempotencyKey: `stocktake:${session.id}:${line.id}`,
            createdByUserId: ctx.user.id,
          });
          const product = (await tx.select().from(products)
            .where(eq(products.id, line.productId)).limit(1))[0];
          if (product && ["controlled", "narcotic"].includes(product.scheduleClass)) {
            const previous = await tx.select().from(controlledRegisterEntries).where(and(
              eq(controlledRegisterEntries.organizationId, input.organizationId),
              eq(controlledRegisterEntries.branchId, input.branchId),
              eq(controlledRegisterEntries.productId, line.productId),
            )).orderBy(desc(controlledRegisterEntries.id));
            await tx.insert(controlledRegisterEntries).values({
              organizationId: input.organizationId, branchId: input.branchId,
              productId: line.productId, batchId: line.batchId, entryType: "count",
              quantityDelta: variance.toFixed(3),
              balanceAfter: counted.toFixed(3),
              countedQuantity: counted.toFixed(3),
              discrepancyQuantity: variance.toFixed(3),
              sourceType: "stocktake_session", sourceId: String(session.id),
              reason: line.reason,
              idempotencyKey: `controlled-stocktake:${session.id}:${line.id}`,
              createdByUserId: ctx.user.id,
            });
            void previous;
          }
        }
      }
      const updated = await tx.update(stocktakeSessions).set({
        status: input.to,
        approvedByUserId: input.to === "approved" ? ctx.user.id : session.approvedByUserId,
        approvedAt: input.to === "approved" ? new Date() : session.approvedAt,
        postedAt: input.to === "posted" ? new Date() : session.postedAt,
      }).where(and(eq(stocktakeSessions.id, session.id), eq(stocktakeSessions.status, session.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Stocktake changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_stocktake_${input.to}`, entityType: "stocktake_session", entityId: session.id });
    });
    return { sessionId: session.id, status: input.to };
  }),

  patientMedicationProfile: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const profile = (await db.select().from(patientMedicationProfiles).where(and(
      eq(patientMedicationProfiles.organizationId, input.organizationId),
      eq(patientMedicationProfiles.branchId, input.branchId),
      eq(patientMedicationProfiles.patientId, input.patientId),
    )).limit(1))[0] ?? null;
    const medications = await db.select().from(patientMedications).where(and(
      eq(patientMedications.organizationId, input.organizationId),
      eq(patientMedications.branchId, input.branchId),
      eq(patientMedications.patientId, input.patientId),
    )).orderBy(desc(patientMedications.id)).limit(200);
    return {
      profile: profile ? {
        ...profile,
        allergies: decryptPatientValue(profile.allergiesEncrypted),
        conditions: decryptPatientValue(profile.conditionsEncrypted),
        allergyCodes: parseCodes(profile.allergyCodesJson),
        conditionCodes: parseCodes(profile.conditionCodesJson),
      } : null,
      medications: medications.map(med => ({
        ...med,
        medicationName: decryptPatientValue(med.medicationNameEncrypted),
        dose: decryptPatientValue(med.doseEncrypted),
        frequency: decryptPatientValue(med.frequencyEncrypted),
        ingredientCodes: parseCodes(med.ingredientCodesJson),
      })),
    };
  }),

  upsertPatientMedicationProfile: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    customerProfileId: z.number().int().positive().optional(),
    allergies: z.string().trim().max(2000).optional(),
    allergyCodes: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
    conditions: z.string().trim().max(2000).optional(),
    conditionCodes: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
    pregnancyStatus: z.enum(["unknown", "not_pregnant", "pregnant", "breastfeeding"]).default("unknown"),
    renalImpairment: z.boolean().default(false),
    hepaticImpairment: z.boolean().default(false),
    consentStatus: z.enum(["pending", "granted", "withdrawn"]).default("pending"),
    preferredLanguage: z.string().trim().min(2).max(16).default("ar"),
    species: z.string().trim().max(80).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const values = {
      organizationId: input.organizationId, branchId: input.branchId, patientId: input.patientId,
      customerProfileId: input.customerProfileId ?? null,
      allergiesEncrypted: input.allergies ? encrypt(input.allergies) : null,
      allergyCodesJson: JSON.stringify(input.allergyCodes),
      conditionsEncrypted: input.conditions ? encrypt(input.conditions) : null,
      conditionCodesJson: JSON.stringify(input.conditionCodes),
      pregnancyStatus: input.pregnancyStatus,
      renalImpairment: input.renalImpairment ? 1 : 0,
      hepaticImpairment: input.hepaticImpairment ? 1 : 0,
      consentStatus: input.consentStatus,
      preferredLanguage: input.preferredLanguage,
      species: input.species ?? null,
      active: 1,
    };
    const existing = (await db.select().from(patientMedicationProfiles).where(and(
      eq(patientMedicationProfiles.organizationId, input.organizationId),
      eq(patientMedicationProfiles.branchId, input.branchId),
      eq(patientMedicationProfiles.patientId, input.patientId),
    )).limit(1))[0];
    const id = await db.transaction(async tx => {
      let profileId: number;
      if (existing) {
        await tx.update(patientMedicationProfiles).set(values).where(eq(patientMedicationProfiles.id, existing.id));
        profileId = existing.id;
      } else {
        const inserted = await tx.insert(patientMedicationProfiles).values({ ...values, createdByUserId: ctx.user.id });
        profileId = Number(inserted[0].insertId);
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_patient_med_profile_upserted", entityType: "patient_medication_profile", entityId: profileId });
      return profileId;
    });
    return { profileId: id };
  }),

  upsertPatientMedication: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    productId: z.number().int().positive().optional(),
    medicationName: z.string().trim().min(2).max(500),
    ingredientCodes: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
    therapeuticGroup: z.string().trim().max(160).optional(),
    dose: z.string().trim().max(500).optional(),
    frequency: z.string().trim().max(500).optional(),
    source: z.enum(["prescription", "patient_reported", "hospital", "other_pharmacy", "otc", "herbal", "other"]).default("patient_reported"),
    status: z.enum(["current", "past", "held", "discontinued"]).default("current"),
    adherencePercent: z.number().int().min(0).max(100).optional(),
    prescriberName: z.string().trim().max(240).optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    if (input.productId) await assertProduct(db, input.organizationId, input.productId);
    const existing = (await db.select().from(patientMedications)
      .where(eq(patientMedications.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { medicationId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(patientMedications).values({
        organizationId: input.organizationId, branchId: input.branchId, patientId: input.patientId,
        productId: input.productId ?? null,
        medicationNameEncrypted: encrypt(input.medicationName),
        ingredientCodesJson: JSON.stringify(input.ingredientCodes),
        therapeuticGroup: input.therapeuticGroup ?? null,
        doseEncrypted: input.dose ? encrypt(input.dose) : null,
        frequencyEncrypted: input.frequency ? encrypt(input.frequency) : null,
        source: input.source, status: input.status,
        adherencePercent: input.adherencePercent ?? null,
        prescriberNameEncrypted: input.prescriberName ? encrypt(input.prescriberName) : null,
        startedAt: new Date(),
        endedAt: input.status === "current" ? null : new Date(),
        idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const medicationId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_patient_medication_recorded", entityType: "patient_medication", entityId: medicationId });
      return medicationId;
    });
    return { medicationId: id, reused: false };
  }),

  screeningRules: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.select().from(clinicalScreeningRules).where(and(
      eq(clinicalScreeningRules.organizationId, input.organizationId),
      or(eq(clinicalScreeningRules.branchId, input.branchId), isNull(clinicalScreeningRules.branchId)),
    )).orderBy(desc(clinicalScreeningRules.id)).limit(500);
  }),

  upsertScreeningRule: protectedProcedure.input(scope.extend({
    ruleId: z.number().int().positive().optional(),
    countryCode: countryCode.optional(),
    ruleType: z.enum(["allergy", "interaction", "duplicate_therapy", "contraindication", "pregnancy", "renal", "hepatic"]),
    leftCode: z.string().trim().min(1).max(160),
    rightCode: z.string().trim().max(160).optional(),
    severity: z.enum(["info", "warning", "major", "contraindicated"]).default("warning"),
    messageAr: z.string().trim().min(3).max(1000),
    messageEn: z.string().trim().max(1000).optional(),
    sourceReference: z.string().trim().min(3).max(500),
    verified: z.boolean().default(false),
    active: z.boolean().default(false),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.active && !input.verified) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Screening rule must be verified before activation" });
    }
    const values = {
      organizationId: input.organizationId, branchId: input.branchId,
      countryCode: input.countryCode ?? null, ruleType: input.ruleType,
      leftCode: input.leftCode.toLowerCase(), rightCode: input.rightCode?.toLowerCase() ?? null,
      severity: input.severity, messageAr: input.messageAr, messageEn: input.messageEn ?? null,
      sourceReference: input.sourceReference,
      verifiedByUserId: input.verified ? ctx.user.id : null,
      verifiedAt: input.verified ? new Date() : null,
      active: input.active ? 1 : 0,
    };
    const id = await db.transaction(async tx => {
      let ruleId: number;
      if (input.ruleId) {
        const existing = (await tx.select().from(clinicalScreeningRules).where(and(
          eq(clinicalScreeningRules.id, input.ruleId),
          eq(clinicalScreeningRules.organizationId, input.organizationId),
        )).limit(1))[0];
        if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Screening rule not found" });
        await tx.update(clinicalScreeningRules).set(values).where(eq(clinicalScreeningRules.id, existing.id));
        ruleId = existing.id;
      } else {
        const inserted = await tx.insert(clinicalScreeningRules).values({ ...values, createdByUserId: ctx.user.id });
        ruleId = Number(inserted[0].insertId);
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_screening_rule_upserted", entityType: "clinical_screening_rule", entityId: ruleId });
      return ruleId;
    });
    return { ruleId: id };
  }),

  screenPatient: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    productId: z.number().int().positive(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const product = await assertProduct(db, input.organizationId, input.productId);
    const [profileRows, meds, rules] = await Promise.all([
      db.select().from(patientMedicationProfiles).where(and(
        eq(patientMedicationProfiles.organizationId, input.organizationId),
        eq(patientMedicationProfiles.branchId, input.branchId),
        eq(patientMedicationProfiles.patientId, input.patientId),
      )).limit(1),
      db.select().from(patientMedications).where(and(
        eq(patientMedications.organizationId, input.organizationId),
        eq(patientMedications.branchId, input.branchId),
        eq(patientMedications.patientId, input.patientId),
        eq(patientMedications.status, "current"),
      )),
      db.select().from(clinicalScreeningRules).where(and(
        eq(clinicalScreeningRules.organizationId, input.organizationId),
        eq(clinicalScreeningRules.active, 1),
      )),
    ]);
    const profile = profileRows[0];
    return screenMedication(
      rules.map(rule => ({
        ruleType: rule.ruleType, leftCode: rule.leftCode, rightCode: rule.rightCode,
        severity: rule.severity, messageAr: rule.messageAr,
        active: rule.active === 1, verified: Boolean(rule.verifiedByUserId && rule.verifiedAt),
      })),
      {
        allergyCodes: parseCodes(profile?.allergyCodesJson),
        conditionCodes: parseCodes(profile?.conditionCodesJson),
        currentIngredientCodes: meds.flatMap(med => parseCodes(med.ingredientCodesJson)),
        currentTherapeuticGroups: meds.map(med => med.therapeuticGroup).filter(Boolean) as string[],
        pregnancyStatus: profile?.pregnancyStatus ?? "unknown",
        renalImpairment: profile?.renalImpairment === 1,
        hepaticImpairment: profile?.hepaticImpairment === 1,
      },
      { ingredientCodes: parseCodes(product.ingredientCodesJson), therapeuticGroup: product.therapeuticGroup },
    );
  }),

  interventions: protectedProcedure.input(scope.extend({
    status: z.enum(["open", "pending_prescriber", "resolved", "rejected", "cancelled"]).optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(pharmacistInterventions).where(and(
      eq(pharmacistInterventions.organizationId, input.organizationId),
      eq(pharmacistInterventions.branchId, input.branchId),
      input.status ? eq(pharmacistInterventions.status, input.status) : undefined,
    )).orderBy(desc(pharmacistInterventions.id)).limit(200);
    return rows.map(row => ({
      ...row,
      detail: decryptPatientValue(row.detailEncrypted),
      action: decryptPatientValue(row.actionEncrypted),
      outcome: decryptPatientValue(row.outcomeEncrypted),
    }));
  }),

  createIntervention: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
    prescriptionId: z.number().int().positive().optional(),
    dispenseRecordId: z.number().int().positive().optional(),
    productId: z.number().int().positive().optional(),
    interventionType: z.enum(["clinical_check", "prescriber_query", "dose_clarification", "interaction", "allergy", "substitution", "adherence", "counselling", "other"]),
    severity: z.enum(["info", "warning", "major", "critical"]).default("warning"),
    detail: z.string().trim().min(3).max(4000),
    action: z.string().trim().max(4000).optional(),
    prescriberContacted: z.boolean().default(false),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.patientId) await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const existing = (await db.select().from(pharmacistInterventions)
      .where(eq(pharmacistInterventions.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { interventionId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(pharmacistInterventions).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId ?? null, prescriptionId: input.prescriptionId ?? null,
        dispenseRecordId: input.dispenseRecordId ?? null, productId: input.productId ?? null,
        interventionType: input.interventionType, severity: input.severity,
        detailEncrypted: encrypt(input.detail),
        actionEncrypted: input.action ? encrypt(input.action) : null,
        prescriberContacted: input.prescriberContacted ? 1 : 0,
        status: input.prescriberContacted ? "pending_prescriber" : "open",
        idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const interventionId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_intervention_created", entityType: "pharmacist_intervention", entityId: interventionId });
      return interventionId;
    });
    return { interventionId: id, reused: false };
  }),

  transitionIntervention: protectedProcedure.input(scope.extend({
    interventionId: z.number().int().positive(),
    to: z.enum(["open", "pending_prescriber", "resolved", "rejected", "cancelled"]),
    outcome: z.string().trim().max(4000).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(pharmacistInterventions).where(and(
      eq(pharmacistInterventions.id, input.interventionId),
      eq(pharmacistInterventions.organizationId, input.organizationId),
      eq(pharmacistInterventions.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Intervention not found" });
    if (input.to === "resolved" && !input.outcome) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Outcome is required to resolve an intervention" });
    }
    await db.transaction(async tx => {
      const updated = await tx.update(pharmacistInterventions).set({
        status: input.to,
        outcomeEncrypted: input.outcome ? encrypt(input.outcome) : row.outcomeEncrypted,
        resolvedByUserId: ["resolved", "rejected", "cancelled"].includes(input.to) ? ctx.user.id : null,
        resolvedAt: ["resolved", "rejected", "cancelled"].includes(input.to) ? new Date() : null,
      }).where(and(eq(pharmacistInterventions.id, row.id), eq(pharmacistInterventions.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Intervention changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_intervention_${input.to}`, entityType: "pharmacist_intervention", entityId: row.id });
    });
    return { interventionId: row.id, status: input.to };
  }),

  dispensingQueue: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.select().from(dispensingChecks).where(and(
      eq(dispensingChecks.organizationId, input.organizationId),
      eq(dispensingChecks.branchId, input.branchId),
    )).orderBy(desc(dispensingChecks.id)).limit(200);
  }),

  transitionDispensingCheck: protectedProcedure.input(scope.extend({
    checkId: z.number().int().positive(),
    to: z.enum(["received", "in_preparation", "pending_final_check", "ready", "will_call", "out_for_delivery", "picked_up", "delivered", "cancelled"]),
    checklist: z.record(z.string(), z.boolean()).optional(),
    counsellingCompleted: z.boolean().optional(),
    counsellingLanguage: z.string().trim().max(16).optional(),
    teachBackConfirmed: z.boolean().optional(),
    leafletProvided: z.boolean().optional(),
    pickupReference: z.string().trim().max(160).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(dispensingChecks).where(and(
      eq(dispensingChecks.id, input.checkId),
      eq(dispensingChecks.organizationId, input.organizationId),
      eq(dispensingChecks.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Dispensing check not found" });
    if (!canTransitionDispensingQueue(row.queueStatus, input.to)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Dispensing queue cannot move ${row.queueStatus} -> ${input.to}` });
    }
    if (row.queueStatus === "pending_final_check" && input.to === "ready"
      && row.preparedByUserId === ctx.user.id && ctx.user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Final checker must differ from preparer" });
    }
    await db.transaction(async tx => {
      const updated = await tx.update(dispensingChecks).set({
        queueStatus: input.to,
        checklistJson: input.checklist ? JSON.stringify(input.checklist) : row.checklistJson,
        counsellingCompleted: input.counsellingCompleted === undefined ? row.counsellingCompleted : input.counsellingCompleted ? 1 : 0,
        counsellingLanguage: input.counsellingLanguage ?? row.counsellingLanguage,
        teachBackConfirmed: input.teachBackConfirmed === undefined ? row.teachBackConfirmed : input.teachBackConfirmed ? 1 : 0,
        leafletProvided: input.leafletProvided === undefined ? row.leafletProvided : input.leafletProvided ? 1 : 0,
        finalCheckedByUserId: row.queueStatus === "pending_final_check" && input.to === "ready" ? ctx.user.id : row.finalCheckedByUserId,
        finalCheckedAt: row.queueStatus === "pending_final_check" && input.to === "ready" ? new Date() : row.finalCheckedAt,
        pickupReferenceHash: hashRef(input.pickupReference) ?? row.pickupReferenceHash,
      }).where(and(eq(dispensingChecks.id, row.id), eq(dispensingChecks.queueStatus, row.queueStatus))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Dispensing check changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_dispensing_${input.to}`, entityType: "dispensing_check", entityId: row.id });
    });
    return { checkId: row.id, status: input.to };
  }),

  refillPlans: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(refillPlans).where(and(
      eq(refillPlans.organizationId, input.organizationId),
      eq(refillPlans.branchId, input.branchId),
      input.patientId ? eq(refillPlans.patientId, input.patientId) : undefined,
    )).orderBy(asc(refillPlans.nextDueAt)).limit(500);
    const now = new Date();
    return rows.map(row => ({
      ...row,
      state: refillState({
        nextDueAt: new Date(row.nextDueAt), refillsAuthorized: row.refillsAuthorized,
        refillsUsed: row.refillsUsed, status: row.status, now,
      }),
    }));
  }),

  createRefillPlan: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    productId: z.number().int().positive(),
    prescriptionId: z.number().int().positive().optional(),
    prescriptionLineId: z.number().int().positive().optional(),
    daysSupply: z.number().int().positive().max(365),
    refillsAuthorized: z.number().int().min(0).max(24).default(0),
    lastDispensedAt: z.coerce.date().optional(),
    synchronizationGroup: z.string().trim().max(120).optional(),
    reminderChannel: z.enum(["none", "whatsapp", "phone", "sms", "in_person"]).default("none"),
    reminderConsent: z.boolean().default(false),
    blisterPackaging: z.boolean().default(false),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    await assertProduct(db, input.organizationId, input.productId);
    if (input.reminderChannel !== "none" && !input.reminderConsent) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Reminder consent is required" });
    }
    const existing = (await db.select().from(refillPlans)
      .where(eq(refillPlans.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { refillPlanId: existing.id, reused: true };
    const last = input.lastDispensedAt ?? new Date();
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(refillPlans).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId, productId: input.productId,
        prescriptionId: input.prescriptionId ?? null,
        prescriptionLineId: input.prescriptionLineId ?? null,
        daysSupply: input.daysSupply, refillsAuthorized: input.refillsAuthorized,
        lastDispensedAt: last, nextDueAt: refillDueDate(last, input.daysSupply),
        synchronizationGroup: input.synchronizationGroup ?? null,
        reminderChannel: input.reminderChannel,
        reminderConsent: input.reminderConsent ? 1 : 0,
        blisterPackaging: input.blisterPackaging ? 1 : 0,
        status: "active", idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const planId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_refill_plan_created", entityType: "refill_plan", entityId: planId });
      return planId;
    });
    return { refillPlanId: id, nextDueAt: refillDueDate(last, input.daysSupply), reused: false };
  }),

  transitionRefillPlan: protectedProcedure.input(scope.extend({
    refillPlanId: z.number().int().positive(),
    to: z.enum(["active", "paused", "completed", "expired", "cancelled", "dispensed"]),
    adherenceDaysSupply: z.number().nonnegative().optional(),
    adherencePeriodDays: z.number().positive().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(refillPlans).where(and(
      eq(refillPlans.id, input.refillPlanId),
      eq(refillPlans.organizationId, input.organizationId),
      eq(refillPlans.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Refill plan not found" });
    if (input.to === "dispensed" && row.refillsUsed >= row.refillsAuthorized) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No refills remain authorized" });
    }
    const now = new Date();
    const adherence = input.adherenceDaysSupply !== undefined && input.adherencePeriodDays
      ? adherencePercent(input.adherenceDaysSupply, input.adherencePeriodDays) : row.adherencePercent;
    await db.transaction(async tx => {
      await tx.update(refillPlans).set({
        status: input.to === "dispensed" ? "active" : input.to,
        refillsUsed: input.to === "dispensed" ? row.refillsUsed + 1 : row.refillsUsed,
        lastDispensedAt: input.to === "dispensed" ? now : row.lastDispensedAt,
        nextDueAt: input.to === "dispensed" ? refillDueDate(now, row.daysSupply) : row.nextDueAt,
        adherencePercent: adherence,
      }).where(eq(refillPlans.id, row.id));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_refill_${input.to}`, entityType: "refill_plan", entityId: row.id });
    });
    return { refillPlanId: row.id, status: input.to === "dispensed" ? "active" : input.to, adherencePercent: adherence };
  }),

  controlledRegister: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive().optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "controlled", input.organizationId, input.branchId);
    return db.select().from(controlledRegisterEntries).where(and(
      eq(controlledRegisterEntries.organizationId, input.organizationId),
      eq(controlledRegisterEntries.branchId, input.branchId),
      input.productId ? eq(controlledRegisterEntries.productId, input.productId) : undefined,
    )).orderBy(desc(controlledRegisterEntries.id)).limit(500);
  }),

  recordControlledEntry: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive(),
    batchId: z.number().int().positive().optional(),
    patientId: z.number().int().positive().optional(),
    entryType: z.enum(["receipt", "adjustment", "count", "destruction", "supplier_return", "transfer_in", "transfer_out", "opening_balance"]),
    quantityDelta: z.number(),
    countedQuantity: z.number().nonnegative().optional(),
    sourceReference: z.string().trim().max(240).optional(),
    reason: z.string().trim().min(3).max(1000),
    witnessUserId: z.number().int().positive(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "controlled", input.organizationId, input.branchId);
    const product = await assertProduct(db, input.organizationId, input.productId);
    if (!["controlled", "narcotic"].includes(product.scheduleClass)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Product is not classified controlled/narcotic" });
    }
    if (input.witnessUserId === ctx.user.id) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Witness must differ from recorder" });
    }
    const existing = (await db.select().from(controlledRegisterEntries)
      .where(eq(controlledRegisterEntries.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { entryId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const previous = (await tx.select().from(controlledRegisterEntries).where(and(
        eq(controlledRegisterEntries.organizationId, input.organizationId),
        eq(controlledRegisterEntries.branchId, input.branchId),
        eq(controlledRegisterEntries.productId, input.productId),
      )).orderBy(desc(controlledRegisterEntries.id)).limit(1))[0];
      const balance = controlledBalance(Number(previous?.balanceAfter ?? 0), input.quantityDelta);
      const inserted = await tx.insert(controlledRegisterEntries).values({
        organizationId: input.organizationId, branchId: input.branchId,
        productId: input.productId, batchId: input.batchId ?? null,
        patientId: input.patientId ?? null, entryType: input.entryType,
        quantityDelta: input.quantityDelta.toFixed(3),
        balanceAfter: balance.toFixed(3),
        countedQuantity: input.countedQuantity?.toFixed(3),
        discrepancyQuantity: input.countedQuantity === undefined
          ? null : (input.countedQuantity - balance).toFixed(3),
        sourceType: "manual", sourceId: hashRef(input.sourceReference) ?? input.idempotencyKey,
        reason: input.reason, witnessUserId: input.witnessUserId,
        idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const entryId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_controlled_${input.entryType}`, entityType: "controlled_register_entry", entityId: entryId });
      return entryId;
    });
    return { entryId: id, reused: false };
  }),

  recalls: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(recallCampaigns).where(and(
      eq(recallCampaigns.organizationId, input.organizationId),
      eq(recallCampaigns.branchId, input.branchId),
    )).orderBy(desc(recallCampaigns.id)).limit(200);
    return rows.map(row => ({ ...row, reason: decryptPatientValue(row.reasonEncrypted) }));
  }),

  createRecall: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive().optional(),
    batchId: z.number().int().positive().optional(),
    batchNumber: z.string().trim().max(120).optional(),
    reason: z.string().trim().min(3).max(2000),
    source: z.enum(["manufacturer", "authority", "supplier", "internal", "other"]).default("internal"),
    severity: z.enum(["low", "medium", "high", "critical"]).default("high"),
    externalReference: z.string().trim().max(240).optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (!input.productId && !input.batchId && !input.batchNumber) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Recall needs product, batch, or batch number" });
    }
    const existing = (await db.select().from(recallCampaigns)
      .where(eq(recallCampaigns.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { recallId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(recallCampaigns).values({
        organizationId: input.organizationId, branchId: input.branchId,
        productId: input.productId ?? null, batchId: input.batchId ?? null,
        batchNumber: input.batchNumber ?? null,
        recallReference: input.externalReference ?? input.idempotencyKey,
        sourceAuthority: input.source, reasonEncrypted: encrypt(input.reason),
        severity: input.severity, status: "quarantined",
        quarantineAppliedAt: new Date(),
        manualExternalReference: input.externalReference ?? null,
        externalGate: "not_configured",
        idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const recallId = Number(inserted[0].insertId);
      const batches = await tx.select().from(inventoryBatches).where(and(
        eq(inventoryBatches.organizationId, input.organizationId),
        eq(inventoryBatches.branchId, input.branchId),
        input.batchId ? eq(inventoryBatches.id, input.batchId) : undefined,
        input.productId ? eq(inventoryBatches.productId, input.productId) : undefined,
        input.batchNumber ? eq(inventoryBatches.batchNumber, input.batchNumber) : undefined,
      ));
      for (const batch of batches.filter(item => item.status === "available")) {
        await tx.update(inventoryBatches).set({ status: "recalled" }).where(eq(inventoryBatches.id, batch.id));
        await tx.insert(stockMovements).values({
          organizationId: input.organizationId, branchId: input.branchId,
          jurisdictionId: batch.jurisdictionId, productId: batch.productId, batchId: batch.id,
          movementType: "recall", quantityDelta: "0.000",
          quantityBefore: batch.quantityOnHand, quantityAfter: batch.quantityOnHand,
          sourceType: "recall_campaign", sourceId: String(recallId),
          reason: input.reason,
          idempotencyKey: `recall-hold:${recallId}:${batch.id}`,
          createdByUserId: ctx.user.id,
        });
      }
      const dispenses = await tx.select().from(dispenseRecords).where(and(
        eq(dispenseRecords.organizationId, input.organizationId),
        eq(dispenseRecords.branchId, input.branchId),
      )).orderBy(desc(dispenseRecords.id)).limit(5000);
      const patientIds = new Set<number>();
      for (const dispense of dispenses) {
        if (!dispense.patientId) continue;
        let allocations: Array<{ productId?: number; batchId?: number; batchNumber?: string }> = [];
        try { allocations = JSON.parse(dispense.allocationsJson ?? "[]"); } catch { allocations = []; }
        if (allocations.some(item =>
          (!input.productId || item.productId === input.productId)
          && (!input.batchId || item.batchId === input.batchId)
          && (!input.batchNumber || item.batchNumber === input.batchNumber))) {
          patientIds.add(dispense.patientId);
        }
      }
      for (const patientId of patientIds) {
        await tx.insert(recallActions).values({
          campaignId: recallId, organizationId: input.organizationId, branchId: input.branchId,
          patientId, actionType: "identified",
          idempotencyKey: `recall-identified:${recallId}:${patientId}`,
          createdByUserId: ctx.user.id,
        });
      }
      await tx.update(recallCampaigns).set({
        patientsIdentified: patientIds.size,
        quantityQuarantined: batches.filter(item => item.status === "available")
          .reduce((sum, item) => sum + Number(item.quantityOnHand), 0).toFixed(3),
      }).where(eq(recallCampaigns.id, recallId));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_recall_created", entityType: "recall_campaign", entityId: recallId });
      return recallId;
    });
    return { recallId: id, reused: false, externalGate: "not_configured" as const };
  }),

  transitionRecall: protectedProcedure.input(scope.extend({
    recallId: z.number().int().positive(),
    to: z.enum(["open", "quarantined", "notifying", "disposition", "closed", "cancelled"]),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(recallCampaigns).where(and(
      eq(recallCampaigns.id, input.recallId),
      eq(recallCampaigns.organizationId, input.organizationId),
      eq(recallCampaigns.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Recall not found" });
    if (!canTransitionRecall(row.status, input.to)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Recall cannot move ${row.status} -> ${input.to}` });
    }
    await db.transaction(async tx => {
      await tx.update(recallCampaigns).set({
        status: input.to,
        closedAt: input.to === "closed" ? new Date() : row.closedAt,
        closedByUserId: input.to === "closed" ? ctx.user.id : row.closedByUserId,
      }).where(eq(recallCampaigns.id, row.id));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_recall_${input.to}`, entityType: "recall_campaign", entityId: row.id });
    });
    return { recallId: row.id, status: input.to };
  }),

  recallActions: protectedProcedure.input(scope.extend({
    recallId: z.number().int().positive(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.select().from(recallActions).where(and(
      eq(recallActions.campaignId, input.recallId),
      eq(recallActions.organizationId, input.organizationId),
      eq(recallActions.branchId, input.branchId),
    )).orderBy(asc(recallActions.id)).limit(1000);
  }),

  recordRecallAction: protectedProcedure.input(scope.extend({
    recallId: z.number().int().positive(),
    patientId: z.number().int().positive().optional(),
    dispenseRecordId: z.number().int().positive().optional(),
    actionType: z.enum(["identified", "notified", "returned", "replaced", "refunded", "unreachable", "disposed", "other"]),
    channel: z.string().trim().max(80).optional(),
    note: z.string().trim().max(2000).optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const campaign = (await db.select().from(recallCampaigns).where(and(
      eq(recallCampaigns.id, input.recallId),
      eq(recallCampaigns.organizationId, input.organizationId),
      eq(recallCampaigns.branchId, input.branchId),
    )).limit(1))[0];
    if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Recall not found" });
    const existing = (await db.select().from(recallActions)
      .where(eq(recallActions.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { actionId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(recallActions).values({
        campaignId: input.recallId, organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId ?? null, dispenseRecordId: input.dispenseRecordId ?? null,
        actionType: input.actionType, channel: input.channel ?? null,
        noteEncrypted: input.note ? encrypt(input.note) : null,
        idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const actionId = Number(inserted[0].insertId);
      if (input.actionType === "notified") {
        await tx.update(recallCampaigns).set({ patientsNotified: campaign.patientsNotified + 1 })
          .where(eq(recallCampaigns.id, campaign.id));
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_recall_action_${input.actionType}`, entityType: "recall_action", entityId: actionId });
      return actionId;
    });
    return { actionId: id, reused: false };
  }),

  adverseEvents: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(adverseEventReports).where(and(
      eq(adverseEventReports.organizationId, input.organizationId),
      eq(adverseEventReports.branchId, input.branchId),
    )).orderBy(desc(adverseEventReports.id)).limit(200);
    return rows.map(row => ({
      ...row,
      event: decryptPatientValue(row.narrativeEncrypted),
      action: decryptPatientValue(row.outcomeEncrypted),
      externalGate: "not_configured" as const,
    }));
  }),

  createAdverseEvent: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
    productId: z.number().int().positive().optional(),
    batchId: z.number().int().positive().optional(),
    reportType: z.enum(["adverse_event", "medication_error", "near_miss", "product_quality", "other"]),
    severity: z.enum(["low", "medium", "high", "critical"]).default("medium"),
    serious: z.boolean().default(false),
    event: z.string().trim().min(3).max(6000),
    action: z.string().trim().max(4000).optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const existing = (await db.select().from(adverseEventReports)
      .where(eq(adverseEventReports.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { reportId: existing.id, reused: true, externalGate: "not_configured" as const };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(adverseEventReports).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId ?? null, productId: input.productId ?? null,
        batchId: input.batchId ?? null, reportType: input.reportType,
        severity: input.serious && input.severity === "low" ? "high" : input.severity,
        narrativeEncrypted: encrypt(input.event),
        outcomeEncrypted: input.action ? encrypt(input.action) : null,
        status: "open", externalGate: "not_configured", occurredAt: new Date(),
        idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const reportId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_adverse_event_created", entityType: "adverse_event_report", entityId: reportId });
      return reportId;
    });
    return { reportId: id, reused: false, externalGate: "not_configured" as const };
  }),

  transitionAdverseEvent: protectedProcedure.input(scope.extend({
    reportId: z.number().int().positive(),
    to: z.enum(["open", "under_review", "ready_for_manual_submission", "submitted_externally", "closed", "cancelled"]),
    externalReference: z.string().trim().max(240).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(adverseEventReports).where(and(
      eq(adverseEventReports.id, input.reportId),
      eq(adverseEventReports.organizationId, input.organizationId),
      eq(adverseEventReports.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Adverse-event report not found" });
    if (input.to === "submitted_externally" && !input.externalReference) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Manual external submission reference is required" });
    }
    await db.transaction(async tx => {
      await tx.update(adverseEventReports).set({
        status: input.to,
        manualExternalReference: input.externalReference ?? row.manualExternalReference,
        reviewedByUserId: ctx.user.id, reviewedAt: new Date(),
      }).where(eq(adverseEventReports.id, row.id));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_adverse_event_${input.to}`, entityType: "adverse_event_report", entityId: row.id });
    });
    return { reportId: row.id, status: input.to, externalGate: "not_configured" as const };
  }),

  serviceBookings: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(pharmacyServiceBookings).where(and(
      eq(pharmacyServiceBookings.organizationId, input.organizationId),
      eq(pharmacyServiceBookings.branchId, input.branchId),
    )).orderBy(desc(pharmacyServiceBookings.id)).limit(300);
    return rows.map(row => ({
      ...row,
      result: decryptPatientValue(row.outcomeEncrypted),
      eligibilityNote: decryptPatientValue(row.eligibilityNoteEncrypted),
    }));
  }),

  createServiceBooking: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    serviceType: z.enum(["medication_review", "mtm", "vaccination", "blood_pressure", "glucose", "cholesterol", "weight", "smoking_cessation", "inhaler_technique", "adherence_support", "screening", "home_visit", "telepharmacy", "other"]),
    scheduledAt: z.coerce.date(),
    consentStatus: z.enum(["pending", "granted", "withdrawn"]).default("pending"),
    eligibilityNote: z.string().trim().max(2000).optional(),
    feeAmount: z.number().nonnegative().optional(),
    currencyCode: z.string().trim().length(3).default("EGP"),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const existing = (await db.select().from(pharmacyServiceBookings)
      .where(eq(pharmacyServiceBookings.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { bookingId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(pharmacyServiceBookings).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId, serviceType: input.serviceType,
        scheduledAt: input.scheduledAt, consentStatus: input.consentStatus,
        eligibilityNoteEncrypted: input.eligibilityNote ? encrypt(input.eligibilityNote) : null,
        feeAmount: (input.feeAmount ?? 0).toFixed(3),
        currencyCode: input.currencyCode.toUpperCase(),
        status: "scheduled", idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const bookingId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_service_booked", entityType: "pharmacy_service_booking", entityId: bookingId });
      return bookingId;
    });
    return { bookingId: id, reused: false };
  }),

  transitionServiceBooking: protectedProcedure.input(scope.extend({
    bookingId: z.number().int().positive(),
    to: z.enum(["scheduled", "checked_in", "completed", "cancelled", "no_show"]),
    consentStatus: z.enum(["pending", "granted", "withdrawn"]).optional(),
    result: z.string().trim().max(4000).optional(),
    notes: z.string().trim().max(4000).optional(),
    followUpAt: z.coerce.date().optional(),
    vaccineBatchId: z.number().int().positive().optional(),
    vaccineQuantity: z.number().positive().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const row = (await db.select().from(pharmacyServiceBookings).where(and(
      eq(pharmacyServiceBookings.id, input.bookingId),
      eq(pharmacyServiceBookings.organizationId, input.organizationId),
      eq(pharmacyServiceBookings.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Service booking not found" });
    if (!canTransitionServiceBooking(row.status, input.to)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Service booking cannot move ${row.status} -> ${input.to}` });
    }
    const consent = input.consentStatus ?? row.consentStatus;
    if (input.to === "completed" && consent !== "granted") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Patient consent must be granted before completion" });
    }
    await db.transaction(async tx => {
      if (input.to === "completed" && row.serviceType === "vaccination" && input.vaccineBatchId) {
        const quantity = input.vaccineQuantity ?? 1;
        const batch = (await tx.select().from(inventoryBatches).where(and(
          eq(inventoryBatches.id, input.vaccineBatchId),
          eq(inventoryBatches.organizationId, input.organizationId),
          eq(inventoryBatches.branchId, input.branchId),
        )).limit(1))[0];
        if (!batch || batch.status !== "available" || new Date(batch.expiryDate) < new Date()) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Vaccine batch is not dispensable" });
        }
        const before = Number(batch.quantityOnHand);
        const updated = await tx.update(inventoryBatches).set({
          quantityOnHand: (before - quantity).toFixed(3),
        }).where(and(
          eq(inventoryBatches.id, batch.id),
          sql`${inventoryBatches.quantityOnHand} - ${inventoryBatches.reservedQuantity} >= ${quantity}`,
        )).execute();
        if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Vaccine stock changed concurrently" });
        await tx.insert(stockMovements).values({
          organizationId: input.organizationId, branchId: input.branchId,
          jurisdictionId: batch.jurisdictionId, productId: batch.productId, batchId: batch.id,
          movementType: "dispense", quantityDelta: (-quantity).toFixed(3),
          quantityBefore: before.toFixed(3), quantityAfter: (before - quantity).toFixed(3),
          unitCost: batch.unitCost, sourceType: "pharmacy_service_booking",
          sourceId: String(row.id),
          idempotencyKey: `service-vaccine:${row.id}:${batch.id}`,
          createdByUserId: ctx.user.id,
        });
      }
      const updated = await tx.update(pharmacyServiceBookings).set({
        status: input.to, consentStatus: consent,
        outcomeEncrypted: input.result ? encrypt(input.result) : row.outcomeEncrypted,
        eligibilityNoteEncrypted: input.notes ? encrypt(input.notes) : row.eligibilityNoteEncrypted,
        followUpAt: input.followUpAt ?? row.followUpAt,
        vaccineBatchId: input.vaccineBatchId ?? row.vaccineBatchId,
        completedByUserId: input.to === "completed" ? ctx.user.id : row.completedByUserId,
        completedAt: input.to === "completed" ? new Date() : row.completedAt,
      }).where(and(eq(pharmacyServiceBookings.id, row.id), eq(pharmacyServiceBookings.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Service booking changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_service_${input.to}`, entityType: "pharmacy_service_booking", entityId: row.id });
    });
    return { bookingId: row.id, status: input.to };
  }),

  formulary: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    return db.select().from(formularyItems).where(and(
      eq(formularyItems.organizationId, input.organizationId),
      or(eq(formularyItems.branchId, input.branchId), isNull(formularyItems.branchId)),
    )).orderBy(asc(formularyItems.id)).limit(1000);
  }),

  upsertFormularyItem: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive(),
    status: z.enum(["preferred", "approved", "restricted", "non_formulary", "removed"]).default("approved"),
    restrictionNote: z.string().trim().max(1000).optional(),
    therapeuticGroup: z.string().trim().max(160).optional(),
    priorAuthorizationRequired: z.boolean().default(false),
    effectiveFrom: z.coerce.date().optional(),
    effectiveTo: z.coerce.date().optional(),
    active: z.boolean().default(true),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "admin", input.organizationId, input.branchId);
    await assertProduct(db, input.organizationId, input.productId);
    const existing = (await db.select().from(formularyItems).where(and(
      eq(formularyItems.organizationId, input.organizationId),
      eq(formularyItems.branchId, input.branchId),
      eq(formularyItems.productId, input.productId),
    )).limit(1))[0];
    const values = {
      organizationId: input.organizationId, branchId: input.branchId,
      productId: input.productId, status: input.status,
      restrictionNote: input.restrictionNote ?? null,
      therapeuticGroup: input.therapeuticGroup ?? null,
      priorAuthorizationRequired: input.priorAuthorizationRequired ? 1 : 0,
      approvedByUserId: ctx.user.id,
      effectiveFrom: input.effectiveFrom ?? null,
      effectiveTo: input.effectiveTo ?? null,
      active: input.active ? 1 : 0,
    };
    const id = await db.transaction(async tx => {
      let itemId: number;
      if (existing) {
        await tx.update(formularyItems).set(values).where(eq(formularyItems.id, existing.id));
        itemId = existing.id;
      } else {
        const inserted = await tx.insert(formularyItems).values({ ...values, createdByUserId: ctx.user.id });
        itemId = Number(inserted[0].insertId);
      }
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_formulary_upserted", entityType: "formulary_item", entityId: itemId });
      return itemId;
    });
    return { formularyItemId: id };
  }),

  wardRequests: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.select().from(wardStockRequests).where(and(
      eq(wardStockRequests.organizationId, input.organizationId),
      eq(wardStockRequests.branchId, input.branchId),
    )).orderBy(desc(wardStockRequests.id)).limit(300);
  }),

  createWardRequest: protectedProcedure.input(scope.extend({
    requestType: z.enum(["ward_stock", "unit_dose", "patient_specific", "emergency", "satellite", "central_fill"]),
    wardName: z.string().trim().min(2).max(160),
    patientId: z.number().int().positive().optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
    lines: z.array(z.object({
      productId: z.number().int().positive(),
      requestedQuantity: z.number().positive(),
    })).min(1).max(100),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.requestType === "patient_specific" && !input.patientId) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Patient-specific request needs patientId" });
    }
    if (input.patientId) await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    for (const line of input.lines) await assertProduct(db, input.organizationId, line.productId);
    const existing = (await db.select().from(wardStockRequests)
      .where(eq(wardStockRequests.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { requestId: existing.id, reused: true };
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(wardStockRequests).values({
        organizationId: input.organizationId, branchId: input.branchId,
        requestType: input.requestType, wardName: input.wardName,
        patientId: input.patientId ?? null, priority: input.priority,
        status: "requested", idempotencyKey: input.idempotencyKey,
        requestedByUserId: ctx.user.id,
      });
      const requestId = Number(inserted[0].insertId);
      await tx.insert(wardStockRequestLines).values(input.lines.map(line => ({
        requestId, organizationId: input.organizationId, branchId: input.branchId,
        productId: line.productId,
        requestedQuantity: line.requestedQuantity.toFixed(3),
      })));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_ward_request_created", entityType: "ward_stock_request", entityId: requestId });
      return requestId;
    });
    return { requestId: id, reused: false };
  }),

  transitionWardRequest: protectedProcedure.input(scope.extend({
    requestId: z.number().int().positive(),
    to: z.enum(["requested", "approved", "preparing", "issued", "received", "rejected", "cancelled"]),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const request = (await db.select().from(wardStockRequests).where(and(
      eq(wardStockRequests.id, input.requestId),
      eq(wardStockRequests.organizationId, input.organizationId),
      eq(wardStockRequests.branchId, input.branchId),
    )).limit(1))[0];
    if (!request) throw new TRPCError({ code: "NOT_FOUND", message: "Ward request not found" });
    if (!canTransitionWardRequest(request.status, input.to)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Ward request cannot move ${request.status} -> ${input.to}` });
    }
    const lines = await db.select().from(wardStockRequestLines)
      .where(eq(wardStockRequestLines.requestId, request.id));
    await db.transaction(async tx => {
      if (input.to === "issued") {
        for (const line of lines) {
          let remaining = Number(line.requestedQuantity) - Number(line.issuedQuantity);
          if (remaining <= 0) continue;
          const batches = await tx.select().from(inventoryBatches).where(and(
            eq(inventoryBatches.organizationId, input.organizationId),
            eq(inventoryBatches.branchId, input.branchId),
            eq(inventoryBatches.productId, line.productId),
            eq(inventoryBatches.status, "available"),
          )).orderBy(asc(inventoryBatches.expiryDate), asc(inventoryBatches.id));
          const allocations: Array<{ batchId: number; batchNumber: string; quantity: number }> = [];
          for (const batch of batches) {
            if (remaining <= 0) break;
            if (new Date(batch.expiryDate) < new Date()) continue;
            const available = Number(batch.quantityOnHand) - Number(batch.reservedQuantity);
            if (available <= 0) continue;
            const quantity = Math.min(available, remaining);
            const before = Number(batch.quantityOnHand);
            const updated = await tx.update(inventoryBatches).set({
              quantityOnHand: (before - quantity).toFixed(3),
            }).where(and(
              eq(inventoryBatches.id, batch.id),
              sql`${inventoryBatches.quantityOnHand} - ${inventoryBatches.reservedQuantity} >= ${quantity}`,
            )).execute();
            if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Ward stock changed concurrently" });
            allocations.push({ batchId: batch.id, batchNumber: batch.batchNumber, quantity });
            await tx.insert(stockMovements).values({
              organizationId: input.organizationId, branchId: input.branchId,
              jurisdictionId: batch.jurisdictionId, productId: line.productId, batchId: batch.id,
              movementType: "ward_issue", quantityDelta: (-quantity).toFixed(3),
              quantityBefore: before.toFixed(3), quantityAfter: (before - quantity).toFixed(3),
              unitCost: batch.unitCost, sourceType: "ward_stock_request",
              sourceId: String(request.id),
              idempotencyKey: `ward-issue:${request.id}:${line.id}:${batch.id}`,
              createdByUserId: ctx.user.id,
            });
            remaining -= quantity;
          }
          const issuedNow = Number(line.requestedQuantity) - Number(line.issuedQuantity) - remaining;
          if (input.to === "issued" && remaining > 0.0005) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Insufficient stock for full ward issue" });
          }
          await tx.update(wardStockRequestLines).set({
            issuedQuantity: (Number(line.issuedQuantity) + issuedNow).toFixed(3),
            allocationsJson: JSON.stringify(allocations),
          }).where(eq(wardStockRequestLines.id, line.id));
          const wardProduct = (await tx.select({ sku: products.sku }).from(products)
            .where(eq(products.id, line.productId)).limit(1))[0];
          const itemCode = wardProduct?.sku ?? String(line.productId);
          const existingWard = (await tx.select().from(wardStock).where(and(
            eq(wardStock.organizationId, input.organizationId),
            eq(wardStock.branchId, input.branchId),
            eq(wardStock.itemCode, itemCode),
            eq(wardStock.wardName, request.wardName),
          )).limit(1))[0];
          if (existingWard) {
            await tx.update(wardStock).set({
              onHand: existingWard.onHand + Math.round(issuedNow),
            }).where(eq(wardStock.id, existingWard.id));
          } else {
            await tx.insert(wardStock).values({
              organizationId: input.organizationId, branchId: input.branchId,
              itemCode, wardName: request.wardName,
              onHand: Math.round(issuedNow),
            });
          }
        }
      }
      const updated = await tx.update(wardStockRequests).set({
        status: input.to,
        approvedByUserId: input.to === "approved" ? ctx.user.id : request.approvedByUserId,
        issuedByUserId: input.to === "issued" ? ctx.user.id : request.issuedByUserId,
        receivedByUserId: input.to === "received" ? ctx.user.id : request.receivedByUserId,
      }).where(and(eq(wardStockRequests.id, request.id), eq(wardStockRequests.status, request.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Ward request changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_ward_request_${input.to}`, entityType: "ward_stock_request", entityId: request.id });
    });
    return { requestId: request.id, status: input.to };
  }),

  executeInterBranchTransfer: protectedProcedure.input(scope.extend({
    transferId: z.number().int().positive(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const transfer = (await db.select().from(interBranchTransfers).where(and(
      eq(interBranchTransfers.id, input.transferId),
      eq(interBranchTransfers.organizationId, input.organizationId),
      eq(interBranchTransfers.sourceBranchId, input.branchId),
    )).limit(1))[0];
    if (!transfer) throw new TRPCError({ code: "NOT_FOUND", message: "Transfer is outside the source branch scope" });
    if (transfer.status === "completed") return { transferId: transfer.id, status: "completed" as const, reused: true };
    if (transfer.status !== "approved" || !["inventory", "mixed"].includes(transfer.transferType)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Transfer must be approved inventory/mixed" });
    }
    const destination = (await db.select().from(branches).where(and(
      eq(branches.id, transfer.destinationBranchId),
      eq(branches.organizationId, input.organizationId),
    )).limit(1))[0];
    if (!destination) throw new TRPCError({ code: "NOT_FOUND", message: "Destination branch not found" });
    const lines = await db.select().from(interBranchTransferLines).where(and(
      eq(interBranchTransferLines.transferId, transfer.id),
      eq(interBranchTransferLines.organizationId, input.organizationId),
    ));
    const inventoryLines = lines.filter(line => line.productId && Number(line.quantity ?? 0) > 0);
    if (!inventoryLines.length) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Transfer has no inventory lines" });
    }
    await db.transaction(async tx => {
      for (const line of inventoryLines) {
        let remaining = Number(line.quantity);
        const productId = line.productId!;
        const batches = await tx.select().from(inventoryBatches).where(and(
          eq(inventoryBatches.organizationId, input.organizationId),
          eq(inventoryBatches.branchId, input.branchId),
          eq(inventoryBatches.productId, productId),
          eq(inventoryBatches.status, "available"),
        )).orderBy(asc(inventoryBatches.expiryDate), asc(inventoryBatches.id));
        for (const batch of batches) {
          if (remaining <= 0) break;
          if (new Date(batch.expiryDate) < new Date()) continue;
          const available = Number(batch.quantityOnHand) - Number(batch.reservedQuantity);
          if (available <= 0) continue;
          const quantity = Math.min(available, remaining);
          const before = Number(batch.quantityOnHand);
          const updated = await tx.update(inventoryBatches).set({
            quantityOnHand: (before - quantity).toFixed(3),
          }).where(and(
            eq(inventoryBatches.id, batch.id),
            sql`${inventoryBatches.quantityOnHand} - ${inventoryBatches.reservedQuantity} >= ${quantity}`,
          )).execute();
          if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Transfer stock changed concurrently" });
          await tx.insert(stockMovements).values({
            organizationId: input.organizationId, branchId: input.branchId,
            jurisdictionId: batch.jurisdictionId ?? transfer.jurisdictionId,
            productId, batchId: batch.id,
            movementType: "transfer_out", quantityDelta: (-quantity).toFixed(3),
            quantityBefore: before.toFixed(3), quantityAfter: (before - quantity).toFixed(3),
            unitCost: batch.unitCost, sourceType: "inter_branch_transfer",
            sourceId: String(transfer.id),
            idempotencyKey: `transfer-out:${transfer.id}:${line.id}:${batch.id}`,
            createdByUserId: ctx.user.id,
          });
          const destinationBatch = (await tx.select().from(inventoryBatches).where(and(
            eq(inventoryBatches.organizationId, input.organizationId),
            eq(inventoryBatches.branchId, transfer.destinationBranchId),
            eq(inventoryBatches.productId, productId),
            eq(inventoryBatches.batchNumber, batch.batchNumber),
            eq(inventoryBatches.expiryDate, batch.expiryDate),
          )).limit(1))[0];
          let destinationBatchId: number;
          let destinationBefore = 0;
          if (destinationBatch) {
            destinationBatchId = destinationBatch.id;
            destinationBefore = Number(destinationBatch.quantityOnHand);
            await tx.update(inventoryBatches).set({
              quantityOnHand: (destinationBefore + quantity).toFixed(3),
              status: batch.status, unitCost: batch.unitCost,
              locationCode: batch.locationCode, supplierId: batch.supplierId,
            }).where(eq(inventoryBatches.id, destinationBatch.id));
          } else {
            const inserted = await tx.insert(inventoryBatches).values({
              organizationId: input.organizationId, branchId: transfer.destinationBranchId,
              jurisdictionId: transfer.jurisdictionId,
              productId, batchNumber: batch.batchNumber,
              expiryDate: batch.expiryDate, quantityOnHand: quantity.toFixed(3),
              status: batch.status, locationCode: batch.locationCode,
              supplierId: batch.supplierId, unitCost: batch.unitCost,
              reservedQuantity: "0.000", serialTracking: batch.serialTracking,
              receivedAt: new Date(),
            });
            destinationBatchId = Number(inserted[0].insertId);
          }
          await tx.insert(stockMovements).values({
            organizationId: input.organizationId, branchId: transfer.destinationBranchId,
            jurisdictionId: transfer.jurisdictionId, productId, batchId: destinationBatchId,
            movementType: "transfer_in", quantityDelta: quantity.toFixed(3),
            quantityBefore: destinationBefore.toFixed(3),
            quantityAfter: (destinationBefore + quantity).toFixed(3),
            unitCost: batch.unitCost, sourceType: "inter_branch_transfer",
            sourceId: String(transfer.id),
            idempotencyKey: `transfer-in:${transfer.id}:${line.id}:${batch.id}`,
            createdByUserId: ctx.user.id,
          });
          remaining -= quantity;
        }
        if (remaining > 0.0005) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Insufficient dispensable stock for transfer" });
        }
      }
      const updated = await tx.update(interBranchTransfers).set({
        status: "completed", completedByUserId: ctx.user.id,
      }).where(and(eq(interBranchTransfers.id, transfer.id), eq(interBranchTransfers.status, "approved"))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Transfer changed concurrently" });
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_transfer_completed", entityType: "inter_branch_transfer", entityId: transfer.id });
    });
    return { transferId: transfer.id, status: "completed" as const, reused: false };
  }),

  supplierInvoices: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    return db.select().from(supplierInvoices).where(and(
      eq(supplierInvoices.organizationId, input.organizationId),
      eq(supplierInvoices.branchId, input.branchId),
    )).orderBy(desc(supplierInvoices.id)).limit(300);
  }),

  createSupplierInvoice: protectedProcedure.input(scope.extend({
    supplierId: z.number().int().positive(),
    purchaseOrderId: z.number().int().positive().optional(),
    goodsReceiptId: z.number().int().positive().optional(),
    invoiceNumber: z.string().trim().min(1).max(160),
    invoiceDate: z.coerce.date(),
    dueDate: z.coerce.date().optional(),
    subtotal: z.number().nonnegative(),
    taxAmount: z.number().nonnegative().default(0),
    discountAmount: z.number().nonnegative().default(0),
    totalAmount: z.number().nonnegative(),
    currencyCode: z.string().trim().length(3).default("EGP"),
    tolerance: z.number().nonnegative().max(1000).default(0.01),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const existing = (await db.select().from(supplierInvoices)
      .where(eq(supplierInvoices.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { invoiceId: existing.id, status: existing.status, varianceAmount: existing.varianceAmount ? Number(existing.varianceAmount) : null, reused: true };
    let poTotal: number | null = null;
    let receiptTotal: number | null = null;
    if (input.purchaseOrderId) {
      const po = (await db.select().from(purchaseOrders).where(and(
        eq(purchaseOrders.id, input.purchaseOrderId),
        eq(purchaseOrders.organizationId, input.organizationId),
        eq(purchaseOrders.branchId, input.branchId),
      )).limit(1))[0];
      if (!po) throw new TRPCError({ code: "NOT_FOUND", message: "Purchase order not found" });
      poTotal = Number(po.totalAmount);
    }
    if (input.goodsReceiptId) {
      const receipt = (await db.select().from(goodsReceipts).where(and(
        eq(goodsReceipts.id, input.goodsReceiptId),
        eq(goodsReceipts.organizationId, input.organizationId),
        eq(goodsReceipts.branchId, input.branchId),
      )).limit(1))[0];
      if (!receipt) throw new TRPCError({ code: "NOT_FOUND", message: "Goods receipt not found" });
      const lines = await db.select().from(goodsReceiptLines)
        .where(eq(goodsReceiptLines.goodsReceiptId, receipt.id));
      receiptTotal = lines.reduce((sum, line) =>
        sum + Number(line.quantity) * Number(line.unitCost ?? 0), 0);
    }
    const match = threeWayMatch({
      invoiceTotal: input.totalAmount, purchaseOrderTotal: poTotal,
      goodsReceiptValue: receiptTotal, tolerance: input.tolerance,
    });
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(supplierInvoices).values({
        organizationId: input.organizationId, branchId: input.branchId,
        supplierId: input.supplierId,
        purchaseOrderId: input.purchaseOrderId ?? null,
        goodsReceiptId: input.goodsReceiptId ?? null,
        invoiceNumber: input.invoiceNumber,
        issuedAt: input.invoiceDate, dueAt: input.dueDate ?? null,
        subtotalAmount: input.subtotal.toFixed(3), taxAmount: input.taxAmount.toFixed(3),
        totalAmount: input.totalAmount.toFixed(3),
        currencyCode: input.currencyCode.toUpperCase(),
        matchedAmount: match.matchedAmount?.toFixed(3) ?? null,
        varianceAmount: match.varianceAmount?.toFixed(3) ?? null,
        status: match.status, idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const invoiceId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_supplier_invoice_created", entityType: "supplier_invoice", entityId: invoiceId });
      return invoiceId;
    });
    return { invoiceId: id, status: match.status, varianceAmount: match.varianceAmount, reason: match.reason, reused: false };
  }),

  transitionSupplierInvoice: protectedProcedure.input(scope.extend({
    invoiceId: z.number().int().positive(),
    to: z.enum(["draft", "matched", "variance", "approved", "partially_paid", "paid", "cancelled"]),
    paidAmount: z.number().nonnegative().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "admin", input.organizationId, input.branchId);
    const row = (await db.select().from(supplierInvoices).where(and(
      eq(supplierInvoices.id, input.invoiceId),
      eq(supplierInvoices.organizationId, input.organizationId),
      eq(supplierInvoices.branchId, input.branchId),
    )).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Supplier invoice not found" });
    if (["approved", "paid"].includes(input.to) && row.status === "variance") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Resolve invoice variance before approval/payment" });
    }
    const paid = input.paidAmount ?? Number(row.paidAmount);
    await db.transaction(async tx => {
      await tx.update(supplierInvoices).set({
        status: input.to,
        paidAmount: paid.toFixed(3),
        approvedByUserId: input.to === "approved" ? ctx.user.id : row.approvedByUserId,
      }).where(eq(supplierInvoices.id, row.id));
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `pharmacy_supplier_invoice_${input.to}`, entityType: "supplier_invoice", entityId: row.id });
    });
    return { invoiceId: row.id, status: input.to, paidAmount: paid };
  }),

  priceHistory: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive().optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    return db.select().from(pharmacyPriceHistory).where(and(
      eq(pharmacyPriceHistory.organizationId, input.organizationId),
      or(eq(pharmacyPriceHistory.branchId, input.branchId), isNull(pharmacyPriceHistory.branchId)),
      input.productId ? eq(pharmacyPriceHistory.productId, input.productId) : undefined,
    )).orderBy(desc(pharmacyPriceHistory.id)).limit(500);
  }),

  recordPriceChange: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive(),
    priceType: z.enum(["selling", "cost", "official"]),
    newPrice: z.number().nonnegative(),
    currencyCode: z.string().trim().length(3).default("EGP"),
    countryCode: countryCode.optional(),
    reason: z.string().trim().min(3).max(500),
    effectiveAt: z.coerce.date().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "admin", input.organizationId, input.branchId);
    const product = await assertProduct(db, input.organizationId, input.productId);
    const id = await db.transaction(async tx => {
      if (input.priceType === "cost") {
        await tx.update(products).set({ costPrice: input.newPrice.toFixed(3) }).where(eq(products.id, product.id));
      } else {
        await tx.update(products).set({ officialPrice: input.newPrice.toFixed(3) }).where(eq(products.id, product.id));
      }
      const inserted = await tx.insert(pharmacyPriceHistory).values({
        organizationId: input.organizationId, branchId: input.branchId,
        productId: input.productId,
        countryCode: input.countryCode ?? product.countryCode,
        currencyCode: input.currencyCode.toUpperCase(),
        oldCostPrice: product.costPrice,
        newCostPrice: input.priceType === "cost" ? input.newPrice.toFixed(3) : product.costPrice,
        oldSellingPrice: product.officialPrice,
        newSellingPrice: input.priceType === "cost" ? product.officialPrice : input.newPrice.toFixed(3),
        reason: input.reason, sourceReference: input.priceType,
        effectiveAt: input.effectiveAt ?? new Date(),
        approvedByUserId: ctx.user.id, createdByUserId: ctx.user.id,
      });
      const historyId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_price_changed", entityType: "pharmacy_price_history", entityId: historyId });
      return historyId;
    });
    return { priceHistoryId: id };
  }),

  substitutionRecords: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.select().from(substitutionRecords).where(and(
      eq(substitutionRecords.organizationId, input.organizationId),
      eq(substitutionRecords.branchId, input.branchId),
    )).orderBy(desc(substitutionRecords.id)).limit(300);
  }),

  recordSubstitution: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
    prescriptionId: z.number().int().positive().optional(),
    originalProductId: z.number().int().positive(),
    substituteProductId: z.number().int().positive(),
    quantity: z.number().positive(),
    reason: z.string().trim().min(3).max(1000),
    patientConsent: z.boolean(),
    prescriberConsent: z.boolean().default(false),
    substitutionAllowedByPrescriber: z.boolean().default(true),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const [original, substitute] = await Promise.all([
      assertProduct(db, input.organizationId, input.originalProductId),
      assertProduct(db, input.organizationId, input.substituteProductId),
    ]);
    const equivalent = Boolean(original.substitutionGroup && substitute.substitutionGroup
      && original.substitutionGroup === substitute.substitutionGroup)
      || Boolean(original.genericName && substitute.genericName
        && original.genericName.toLowerCase() === substitute.genericName.toLowerCase()
        && original.strength === substitute.strength
        && original.dosageForm === substitute.dosageForm);
    const decision = substitutionAllowed({
      equivalenceVerified: equivalent, patientConsent: input.patientConsent,
      prescriberConsent: input.prescriberConsent,
      prescriptionAllowsSubstitution: input.substitutionAllowedByPrescriber,
    });
    if (!decision.allowed) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: decision.reason });
    }
    if (["controlled", "narcotic"].includes(substitute.scheduleClass) && !input.prescriberConsent) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Controlled substitution requires prescriber consent" });
    }
    const existing = (await db.select().from(substitutionRecords)
      .where(eq(substitutionRecords.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { substitutionId: existing.id, reused: true };
    const priceDifference = (Number(substitute.officialPrice) - Number(original.officialPrice)) * input.quantity;
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(substitutionRecords).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId ?? null,
        prescriptionId: input.prescriptionId ?? null,
        originalProductId: input.originalProductId,
        dispensedProductId: input.substituteProductId,
        equivalenceVerified: 1, reason: input.reason,
        patientConsent: input.patientConsent ? 1 : 0,
        prescriberConsent: input.prescriberConsent ? 1 : 0,
        priceDifference: priceDifference.toFixed(3),
        idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const substitutionId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_substitution_recorded", entityType: "substitution_record", entityId: substitutionId });
      return substitutionId;
    });
    return { substitutionId: id, priceDifference, reused: false };
  }),

  recordDataMatrixScan: protectedProcedure.input(scope.extend({
    rawCode: z.string().trim().min(8).max(500),
    productId: z.number().int().positive().optional(),
    batchId: z.number().int().positive().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "inventory", input.organizationId, input.branchId);
    const parsed = parseGs1DataMatrix(input.rawCode);
    const id = await db.transaction(async tx => {
      const inserted = await tx.insert(datamatrixScanLog).values({
        organizationId: input.organizationId, branchId: input.branchId,
        gtin: parsed.gtin, serial: parsed.serial, batch: parsed.batch,
        expiry: parsed.expiry ? new Date(parsed.expiry) : null,
        valid: parsed.valid ? 1 : 0,
        scannedByUserId: ctx.user.id,
      });
      const scanId = Number(inserted[0].insertId);
      await writeAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "pharmacy_datamatrix_scanned", entityType: "datamatrix_scan", entityId: scanId });
      return scanId;
    });
    return { scanId: id, parsed: { gtin: parsed.gtin, expiry: parsed.expiry, batch: parsed.batch, serial: parsed.serial ? "masked" : null, valid: parsed.valid, errors: parsed.errors } };
  }),

  patientTimeline: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatient(db, input.organizationId, input.branchId, input.patientId);
    const [dispenses, medications, refills, interventions, services, adverse] = await Promise.all([
      db.select().from(dispenseRecords).where(and(
        eq(dispenseRecords.organizationId, input.organizationId),
        eq(dispenseRecords.branchId, input.branchId),
        eq(dispenseRecords.patientId, input.patientId),
      )).orderBy(desc(dispenseRecords.id)).limit(200),
      db.select().from(patientMedications).where(and(
        eq(patientMedications.organizationId, input.organizationId),
        eq(patientMedications.branchId, input.branchId),
        eq(patientMedications.patientId, input.patientId),
      )).orderBy(desc(patientMedications.id)).limit(200),
      db.select().from(refillPlans).where(and(
        eq(refillPlans.organizationId, input.organizationId),
        eq(refillPlans.branchId, input.branchId),
        eq(refillPlans.patientId, input.patientId),
      )).orderBy(desc(refillPlans.id)).limit(100),
      db.select().from(pharmacistInterventions).where(and(
        eq(pharmacistInterventions.organizationId, input.organizationId),
        eq(pharmacistInterventions.branchId, input.branchId),
        eq(pharmacistInterventions.patientId, input.patientId),
      )).orderBy(desc(pharmacistInterventions.id)).limit(100),
      db.select().from(pharmacyServiceBookings).where(and(
        eq(pharmacyServiceBookings.organizationId, input.organizationId),
        eq(pharmacyServiceBookings.branchId, input.branchId),
        eq(pharmacyServiceBookings.patientId, input.patientId),
      )).orderBy(desc(pharmacyServiceBookings.id)).limit(100),
      db.select().from(adverseEventReports).where(and(
        eq(adverseEventReports.organizationId, input.organizationId),
        eq(adverseEventReports.branchId, input.branchId),
        eq(adverseEventReports.patientId, input.patientId),
      )).orderBy(desc(adverseEventReports.id)).limit(100),
    ]);
    return { dispenses, medications, refills, interventions, services, adverseEvents: adverse };
  }),

  reports: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertScope(db, ctx.user, "read", input.organizationId, input.branchId);
    const [productRows, batchRows, controlled, refills, invoices, dispenses, recalls] = await Promise.all([
      db.select().from(products).where(eq(products.organizationId, input.organizationId)).limit(5000),
      db.select().from(inventoryBatches).where(and(
        eq(inventoryBatches.organizationId, input.organizationId),
        eq(inventoryBatches.branchId, input.branchId),
      )).limit(10000),
      db.select().from(controlledRegisterEntries).where(and(
        eq(controlledRegisterEntries.organizationId, input.organizationId),
        eq(controlledRegisterEntries.branchId, input.branchId),
      )).orderBy(desc(controlledRegisterEntries.id)).limit(1000),
      db.select().from(refillPlans).where(and(
        eq(refillPlans.organizationId, input.organizationId),
        eq(refillPlans.branchId, input.branchId),
        eq(refillPlans.status, "active"),
      )).limit(1000),
      db.select().from(supplierInvoices).where(and(
        eq(supplierInvoices.organizationId, input.organizationId),
        eq(supplierInvoices.branchId, input.branchId),
      )).limit(1000),
      db.select().from(dispenseRecords).where(and(
        eq(dispenseRecords.organizationId, input.organizationId),
        eq(dispenseRecords.branchId, input.branchId),
      )).orderBy(desc(dispenseRecords.id)).limit(1000),
      db.select().from(recallCampaigns).where(and(
        eq(recallCampaigns.organizationId, input.organizationId),
        eq(recallCampaigns.branchId, input.branchId),
      )).limit(500),
    ]);
    const stockByProduct = new Map<number, number>();
    let stockValueAtCost = 0;
    let stockValueAtSelling = 0;
    const expiry = { expired: 0, within_30_days: 0, within_90_days: 0, ok: 0 };
    const productById = new Map(productRows.map(product => [product.id, product]));
    for (const batch of batchRows) {
      const quantity = Number(batch.quantityOnHand);
      if (batch.status === "available") {
        stockByProduct.set(batch.productId, (stockByProduct.get(batch.productId) ?? 0) + quantity);
        stockValueAtCost += quantity * Number(batch.unitCost ?? productById.get(batch.productId)?.costPrice ?? 0);
        stockValueAtSelling += quantity * Number(productById.get(batch.productId)?.officialPrice ?? 0);
      }
      expiry[expiryBucket(new Date(batch.expiryDate))] += quantity;
    }
    const lowStock = productRows.filter(product =>
      Number(product.minStock ?? 0) > 0
      && (stockByProduct.get(product.id) ?? 0) <= Number(product.minStock))
      .map(product => ({ productId: product.id, name: product.nameAr, stock: stockByProduct.get(product.id) ?? 0, minStock: Number(product.minStock) }));
    const controlledBalances = new Map<number, number>();
    for (const entry of controlled) {
      if (!controlledBalances.has(entry.productId)) {
        controlledBalances.set(entry.productId, Number(entry.balanceAfter));
      }
    }
    const now = new Date();
    return {
      expiry, lowStock,
      stockValueAtCost: Number(stockValueAtCost.toFixed(3)),
      stockValueAtSelling: Number(stockValueAtSelling.toFixed(3)),
      controlledBalances: [...controlledBalances.entries()].map(([productId, balance]) => ({ productId, balance })),
      refillDue: refills.filter(plan => refillState({
        nextDueAt: new Date(plan.nextDueAt), refillsAuthorized: plan.refillsAuthorized,
        refillsUsed: plan.refillsUsed, status: plan.status, now,
      }) === "due" || refillState({
        nextDueAt: new Date(plan.nextDueAt), refillsAuthorized: plan.refillsAuthorized,
        refillsUsed: plan.refillsUsed, status: plan.status, now,
      }) === "overdue").length,
      supplierInvoiceAging: invoices.filter(invoice =>
        !["paid", "cancelled"].includes(invoice.status)
        && invoice.dueAt && new Date(invoice.dueAt) < now).length,
      openRecalls: recalls.filter(recall => !["closed", "cancelled"].includes(recall.status)).length,
      dispenses: dispenses.length,
      grossMarginKnownCost: null as number | null,
    };
  }),
});
