import { and, asc, desc, eq, gte, lte, or, isNull } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import {
  auditLogs, branchJurisdictions, branches, branchUsers, compliancePacks, countryPayerProfiles,
  countryTaxSettings, eInvoiceDrafts, jurisdictionProfiles, organizationMemberships,
  productTaxTreatments, products, sales, taxInvoices,
} from "../../drizzle/schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { insuranceMemberReferenceHash } from "../domain/patient-registration";
import { REQUIRED_COUNTRY_PACK_DOMAINS } from "../domain/country-pack-policy";
import {
  buildEInvoiceDraft, calculateTax, canTransitionEInvoiceDraft, countryPackProfile,
  COUNTRY_PACK_PROFILES, maskIdentityNumber, normalizeMobile, PAYER_TEMPLATES,
  regulationChecklist, validateIdentity, validateMemberId, validateTaxNumber,
  type FocusCountryCode, type TaxLineInput,
} from "../../shared/country-packs";

/**
 * Country packs EG/SA/OM (migration 0069): per-branch tax settings,
 * product tax treatments, a standalone tax calculator, e-invoice DRAFTS
 * (ETA/ZATCA/OTA-shaped payloads generated locally; submitted/accepted
 * are manual records only — credentialGate/externalSubmission stay
 * NOT_CONFIGURED and Medora never contacts any authority), configurable
 * insurance payer records (no eligibility/claim submission), identity
 * validation, and draft compliance-pack seeding through the existing
 * evidence + human-approval lifecycle (never auto-verified).
 *
 * Defaults (VAT 14/15/5, currencies, timezones) require local
 * verification before production use; `verifiedLocally` records that a
 * human asserted that verification, it is never set automatically.
 */

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const READ_ORG_ROLES = ["owner", "org_admin", "clinical_lead", "operations_manager", "staff", "compliance_officer", "auditor"];
const WRITE_ORG_ROLES = ["owner", "org_admin", "operations_manager", "compliance_officer"];

function dbOrThrow(db: Awaited<ReturnType<typeof getDb>>): Db {
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

async function assertCountryScope(
  db: Db, user: { id: number; role: string }, write: boolean, organizationId: number, branchId: number,
) {
  const allowedGlobal = write ? ["admin", "manager"] : ["admin", "manager", "pharmacist"];
  if (!allowedGlobal.includes(user.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: write
      ? "Country-pack changes require admin or manager role"
      : "Country packs require admin, manager or pharmacist role" });
  }
  const branch = await db.select({ id: branches.id }).from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId))).limit(1);
  if (!branch.length) throw new TRPCError({ code: "NOT_FOUND", message: "Branch is outside the organization scope" });
  if (user.role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.organizationId, organizationId),
      eq(organizationMemberships.userId, user.id), eq(organizationMemberships.active, 1))).limit(1);
  const allowed = write ? WRITE_ORG_ROLES : READ_ORG_ROLES;
  if (!membership.length || !allowed.includes(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Organization role is not permitted for country packs" });
  }
  const branchMembership = await db.select({ id: branchUsers.id }).from(branchUsers)
    .where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, user.id), eq(branchUsers.active, 1))).limit(1);
  if (!branchMembership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Branch access denied" });
}

type AuditWriter = Pick<Db, "select" | "insert">;
async function writeAudit(db: AuditWriter, input: {
  userId: number; organizationId: number; branchId: number; action: string; entityType: string; entityId: number;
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
const countryCode = z.enum(["EG", "SA", "OM"]);
const taxLine = z.object({
  description: z.string().trim().min(1).max(240),
  quantity: z.number().finite().positive(),
  unitPrice: z.number().finite().min(0),
  treatment: z.enum(["standard", "exempt", "zero_rated", "out_of_scope"]).optional(),
  vatRatePercent: z.number().finite().min(0).max(100).optional(),
  productId: z.number().int().positive().optional(),
});

function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
}

async function loadTaxSetting(db: Db, organizationId: number, branchId: number, code: FocusCountryCode) {
  return (await db.select().from(countryTaxSettings)
    .where(and(eq(countryTaxSettings.organizationId, organizationId),
      eq(countryTaxSettings.branchId, branchId), eq(countryTaxSettings.countryCode, code),
      eq(countryTaxSettings.active, 1))).limit(1))[0] ?? null;
}

/** Resolve product tax treatments for lines that reference a product. */
async function resolveLineTreatments(
  db: Db, organizationId: number, code: FocusCountryCode,
  lines: Array<z.infer<typeof taxLine>>,
): Promise<TaxLineInput[]> {
  const resolved: TaxLineInput[] = [];
  for (const line of lines) {
    const { productId, ...rest } = line;
    if (productId && !line.treatment) {
      const treatment = (await db.select().from(productTaxTreatments)
        .where(and(eq(productTaxTreatments.organizationId, organizationId),
          eq(productTaxTreatments.countryCode, code),
          eq(productTaxTreatments.productId, productId),
          eq(productTaxTreatments.active, 1))).limit(1))[0];
      if (treatment) {
        resolved.push({
          ...rest, treatment: treatment.treatment,
          vatRatePercent: line.vatRatePercent
            ?? (treatment.vatRatePercent ? Number(treatment.vatRatePercent) : undefined),
        });
        continue;
      }
    }
    resolved.push(rest);
  }
  return resolved;
}

export const countryPacksRouter = router({
  /** Built-in EG/SA/OM defaults + honesty boundary. No scope needed. */
  profiles: protectedProcedure.query(() => ({
    profiles: Object.values(COUNTRY_PACK_PROFILES),
    defaultsRequireLocalVerification: true as const,
    externalSubmission: "NOT_CONFIGURED" as const,
    credentialGate: "NOT_CONFIGURED" as const,
    noticeAr: "القيم الافتراضية (ضريبة/عملة/لوائح) تحتاج تأكيداً محلياً قبل الاستخدام الإنتاجي. لا يوجد أي إرسال آلي لأي جهة حكومية أو تأمينية.",
    noticeEn: "Defaults (tax/currency/regulations) require local verification before production use. Nothing is submitted automatically to any government or insurance body.",
  })),

  /** Format validation only; raw identity/mobile are never stored or logged. */
  validateIdentity: protectedProcedure.input(z.object({
    countryCode,
    identity: z.string().trim().min(4).max(40).optional(),
    mobile: z.string().trim().min(6).max(30).optional(),
    memberId: z.string().trim().min(1).max(60).optional(),
  })).mutation(({ ctx, input }) => {
    if (!["admin", "manager", "pharmacist", "cashier"].includes(ctx.user.role)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Identity validation requires a staff role" });
    }
    const identity = input.identity ? validateIdentity(input.countryCode, input.identity) : null;
    const mobileNormalized = input.mobile ? normalizeMobile(input.countryCode, input.mobile) : null;
    return {
      countryCode: input.countryCode,
      identity,
      mobile: input.mobile
        ? { ok: mobileNormalized !== null, masked: mobileNormalized ? maskIdentityNumber(mobileNormalized) : null }
        : null,
      memberId: input.memberId ? validateMemberId(input.countryCode, input.memberId) : null,
      formatOnlyNoAuthorityCheck: true as const,
    };
  }),

  regulationChecklist: protectedProcedure.input(z.object({ countryCode })).query(({ input }) => ({
    countryCode: input.countryCode,
    items: regulationChecklist(input.countryCode),
    status: "draft_template_requires_evidence_and_human_approval" as const,
  })),

  /** Branch jurisdiction assignment + tax settings + payer records. */
  branchCountry: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    const assignment = (await db.select().from(branchJurisdictions)
      .where(eq(branchJurisdictions.branchId, input.branchId)).limit(1))[0] ?? null;
    const jurisdiction = assignment
      ? (await db.select().from(jurisdictionProfiles)
        .where(eq(jurisdictionProfiles.id, assignment.jurisdictionId)).limit(1))[0] ?? null
      : null;
    const [settings, payers] = await Promise.all([
      db.select().from(countryTaxSettings)
        .where(and(eq(countryTaxSettings.organizationId, input.organizationId),
          eq(countryTaxSettings.branchId, input.branchId), eq(countryTaxSettings.active, 1)))
        .orderBy(asc(countryTaxSettings.countryCode)),
      db.select().from(countryPayerProfiles)
        .where(and(eq(countryPayerProfiles.organizationId, input.organizationId),
          or(eq(countryPayerProfiles.branchId, input.branchId), isNull(countryPayerProfiles.branchId)),
          eq(countryPayerProfiles.active, 1)))
        .orderBy(asc(countryPayerProfiles.countryCode), asc(countryPayerProfiles.payerCode)),
    ]);
    return { assignment, jurisdiction, taxSettings: settings, payerProfiles: payers };
  }),

  saveTaxSettings: protectedProcedure.input(scope.extend({
    countryCode,
    vatRatePercent: z.number().finite().min(0).max(100),
    pricesIncludeTax: z.boolean().default(false),
    sellerName: z.string().trim().min(2).max(240).optional(),
    sellerTaxNumber: z.string().trim().max(40).optional(),
    jurisdictionId: z.number().int().positive().optional(),
    /** Human assertion that defaults were verified locally. Never automatic. */
    verifiedLocally: z.boolean().default(false),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, true, input.organizationId, input.branchId);
    const profile = countryPackProfile(input.countryCode);
    if (input.sellerTaxNumber && !validateTaxNumber(input.countryCode, input.sellerTaxNumber)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "seller_tax_number_invalid_for_country" });
    }
    if (input.jurisdictionId) {
      const jurisdiction = await db.select({ id: jurisdictionProfiles.id, countryCode: jurisdictionProfiles.countryCode })
        .from(jurisdictionProfiles).where(eq(jurisdictionProfiles.id, input.jurisdictionId)).limit(1);
      if (!jurisdiction.length || jurisdiction[0].countryCode !== input.countryCode) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Jurisdiction profile does not match the country" });
      }
    }
    const values = {
      organizationId: input.organizationId, branchId: input.branchId,
      jurisdictionId: input.jurisdictionId ?? null, countryCode: input.countryCode,
      currencyCode: profile.currencyCode, currencyDecimals: profile.currencyDecimals,
      vatRatePercent: input.vatRatePercent.toFixed(2),
      pricesIncludeTax: input.pricesIncludeTax ? 1 : 0,
      sellerName: input.sellerName ?? null, sellerTaxNumber: input.sellerTaxNumber ?? null,
      eInvoiceProfile: profile.eInvoiceProfile,
      verifiedLocally: input.verifiedLocally ? 1 : 0,
      active: 1, createdByUserId: ctx.user.id,
    };
    const existing = await loadTaxSetting(db, input.organizationId, input.branchId, input.countryCode);
    const settingId = await db.transaction(async tx => {
      let id: number;
      if (existing) {
        await tx.update(countryTaxSettings).set(values).where(eq(countryTaxSettings.id, existing.id));
        id = existing.id;
      } else {
        const inserted = await tx.insert(countryTaxSettings).values(values);
        id = Number(inserted[0].insertId);
      }
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "country_tax_settings_saved", entityType: "country_tax_setting", entityId: id });
      return id;
    });
    return { settingId, countryCode: input.countryCode, verifiedLocally: input.verifiedLocally };
  }),

  upsertProductTaxTreatment: protectedProcedure.input(scope.extend({
    countryCode,
    productId: z.number().int().positive(),
    categoryCode: z.string().trim().min(2).max(80),
    treatment: z.enum(["standard", "exempt", "zero_rated", "out_of_scope"]),
    vatRatePercent: z.number().finite().min(0).max(100).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, true, input.organizationId, input.branchId);
    const product = await db.select({ id: products.id }).from(products)
      .where(and(eq(products.id, input.productId), eq(products.organizationId, input.organizationId))).limit(1);
    if (!product.length) throw new TRPCError({ code: "NOT_FOUND", message: "Product is outside the organization scope" });
    const existing = (await db.select({ id: productTaxTreatments.id }).from(productTaxTreatments)
      .where(and(eq(productTaxTreatments.organizationId, input.organizationId),
        eq(productTaxTreatments.countryCode, input.countryCode),
        eq(productTaxTreatments.productId, input.productId))).limit(1))[0];
    const values = {
      organizationId: input.organizationId, branchId: input.branchId, countryCode: input.countryCode,
      productId: input.productId, categoryCode: input.categoryCode, treatment: input.treatment,
      vatRatePercent: input.vatRatePercent?.toFixed(2) ?? null, active: 1, createdByUserId: ctx.user.id,
    };
    const treatmentId = await db.transaction(async tx => {
      let id: number;
      if (existing) {
        await tx.update(productTaxTreatments).set(values).where(eq(productTaxTreatments.id, existing.id));
        id = existing.id;
      } else {
        const inserted = await tx.insert(productTaxTreatments).values(values);
        id = Number(inserted[0].insertId);
      }
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "product_tax_treatment_saved", entityType: "product_tax_treatment", entityId: id });
      return id;
    });
    return { treatmentId, treatment: input.treatment };
  }),

  productTaxTreatments: protectedProcedure.input(scope.extend({ countryCode })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    return db.select().from(productTaxTreatments)
      .where(and(eq(productTaxTreatments.organizationId, input.organizationId),
        eq(productTaxTreatments.countryCode, input.countryCode), eq(productTaxTreatments.active, 1)))
      .orderBy(asc(productTaxTreatments.productId)).limit(300);
  }),

  /**
   * Standalone tax calculator using branch settings (or country
   * defaults). Deliberately NOT wired into POS totals: changing live
   * sale math needs a separate, locally-verified decision.
   */
  calculateTax: protectedProcedure.input(scope.extend({
    countryCode,
    lines: z.array(taxLine).min(1).max(200),
    pricesIncludeTax: z.boolean().optional(),
    vatRatePercent: z.number().finite().min(0).max(100).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    const setting = await loadTaxSetting(db, input.organizationId, input.branchId, input.countryCode);
    const lines = await resolveLineTreatments(db, input.organizationId, input.countryCode, input.lines);
    try {
      const calculation = calculateTax({
        countryCode: input.countryCode, lines,
        pricesIncludeTax: input.pricesIncludeTax ?? (setting ? setting.pricesIncludeTax === 1 : false),
        vatRatePercent: input.vatRatePercent ?? (setting ? Number(setting.vatRatePercent) : undefined),
      });
      return {
        ...calculation,
        rateSource: input.vatRatePercent !== undefined ? "request" as const
          : setting ? "branch_settings" as const : "country_default_unverified" as const,
        verifiedLocally: setting?.verifiedLocally === 1,
      };
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "tax_calculation_invalid" });
    }
  }),

  createEInvoiceDraft: protectedProcedure.input(scope.extend({
    countryCode,
    invoiceNumber: z.string().trim().min(1).max(80),
    sellerName: z.string().trim().min(2).max(240).optional(),
    sellerTaxNumber: z.string().trim().max(40).optional(),
    buyerName: z.string().trim().max(240).optional(),
    buyerId: z.string().trim().max(60).optional(),
    lines: z.array(taxLine).min(1).max(200).optional(),
    taxInvoiceId: z.number().int().positive().optional(),
    saleId: z.number().int().positive().optional(),
    issuedAt: z.date().optional(),
    idempotencyKey: z.string().min(8).max(180),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    if (!["admin", "manager", "pharmacist"].includes(ctx.user.role)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "E-invoice drafts require admin, manager or pharmacist role" });
    }
    const profile = countryPackProfile(input.countryCode);
    const setting = await loadTaxSetting(db, input.organizationId, input.branchId, input.countryCode);
    const sellerName = input.sellerName ?? setting?.sellerName ?? undefined;
    const sellerTaxNumber = input.sellerTaxNumber ?? setting?.sellerTaxNumber ?? undefined;
    if (!sellerName || !sellerTaxNumber) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "seller_name_and_tax_number_required_in_settings_or_request" });
    }
    if (input.buyerId) {
      const member = validateMemberId(input.countryCode, input.buyerId);
      const identity = validateIdentity(input.countryCode, input.buyerId);
      if (!member.ok && !identity.ok && !validateTaxNumber(input.countryCode, input.buyerId)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "buyer_id_format_invalid_for_country" });
      }
    }

    let lines: TaxLineInput[];
    let issuedAt = input.issuedAt ?? new Date();
    if (input.lines?.length) {
      lines = await resolveLineTreatments(db, input.organizationId, input.countryCode, input.lines);
    } else if (input.taxInvoiceId) {
      const invoice = (await db.select().from(taxInvoices)
        .where(and(eq(taxInvoices.id, input.taxInvoiceId),
          eq(taxInvoices.organizationId, input.organizationId),
          eq(taxInvoices.branchId, input.branchId))).limit(1))[0];
      if (!invoice) throw new TRPCError({ code: "NOT_FOUND", message: "Tax invoice not found in scope" });
      if (invoice.currencyCode !== profile.currencyCode) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "tax_invoice_currency_does_not_match_country" });
      }
      const subtotal = Number(invoice.subtotal);
      const vat = Number(invoice.vatAmount);
      const derivedRate = subtotal > 0 ? Math.round((vat / subtotal) * 10000) / 100 : 0;
      lines = [{
        description: `Tax invoice ${invoice.invoiceNumber}`,
        quantity: 1, unitPrice: subtotal, vatRatePercent: derivedRate,
      }];
      issuedAt = input.issuedAt ?? invoice.issuedAt ?? invoice.createdAt;
    } else if (input.saleId) {
      const sale = (await db.select().from(sales)
        .where(and(eq(sales.id, input.saleId), eq(sales.organizationId, input.organizationId),
          eq(sales.branchId, input.branchId))).limit(1))[0];
      if (!sale) throw new TRPCError({ code: "NOT_FOUND", message: "Sale not found in scope" });
      // Sale totals do not record a tax split; the draft treats the
      // discounted subtotal as net and applies branch/default rate.
      // Staff must verify against the actual receipt before any use.
      lines = [{
        description: `Sale ${sale.invoiceNumber}`,
        quantity: 1,
        unitPrice: Math.max(0, Number(sale.subtotal) - Number(sale.discountAmount)),
      }];
      issuedAt = input.issuedAt ?? sale.createdAt;
    } else {
      throw new TRPCError({ code: "BAD_REQUEST", message: "lines_or_tax_invoice_or_sale_required" });
    }

    const existing = (await db.select({ id: eInvoiceDrafts.id, organizationId: eInvoiceDrafts.organizationId, branchId: eInvoiceDrafts.branchId, status: eInvoiceDrafts.status })
      .from(eInvoiceDrafts).where(eq(eInvoiceDrafts.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { draftId: existing.id, status: existing.status, credentialGate: "NOT_CONFIGURED" as const, reused: true };
    }

    let draft;
    try {
      draft = buildEInvoiceDraft({
        countryCode: input.countryCode, invoiceNumber: input.invoiceNumber, issuedAt,
        sellerName, sellerTaxNumber, buyerName: input.buyerName, buyerId: input.buyerId,
        lines,
        pricesIncludeTax: input.lines?.length && setting ? setting.pricesIncludeTax === 1 : false,
        vatRatePercent: setting && !input.taxInvoiceId ? Number(setting.vatRatePercent) : undefined,
      });
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "e_invoice_draft_invalid" });
    }

    const decimals = profile.currencyDecimals;
    const draftId = await db.transaction(async tx => {
      const inserted = await tx.insert(eInvoiceDrafts).values({
        organizationId: input.organizationId, branchId: input.branchId,
        jurisdictionId: setting?.jurisdictionId ?? null, countryCode: input.countryCode,
        profile: draft.profile, taxInvoiceId: input.taxInvoiceId ?? null, saleId: input.saleId ?? null,
        invoiceNumber: input.invoiceNumber, status: "draft", credentialGate: "not_configured",
        currencyCode: draft.currencyCode,
        subtotalNet: draft.calculation.subtotalNet.toFixed(decimals),
        taxAmount: draft.calculation.totalTax.toFixed(decimals),
        totalGross: draft.calculation.totalGross.toFixed(decimals),
        sellerName, sellerTaxNumber, buyerName: input.buyerName ?? null,
        buyerIdMasked: draft.buyer.idMasked,
        buyerIdHash: input.buyerId ? insuranceMemberReferenceHash(input.countryCode, input.buyerId) : null,
        payloadJson: JSON.stringify(draft.payload), payloadXml: draft.payloadXml,
        qrPayload: draft.qrPayload, issuedAt, idempotencyKey: input.idempotencyKey,
        createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "e_invoice_draft_created", entityType: "e_invoice_draft", entityId: id });
      return id;
    });
    return {
      draftId, status: "draft" as const, profile: draft.profile,
      credentialGate: "NOT_CONFIGURED" as const, externalSubmission: "NOT_CONFIGURED" as const,
      qrPayload: draft.qrPayload, reused: false,
    };
  }),

  eInvoiceDrafts: protectedProcedure.input(scope.extend({
    countryCode: countryCode.optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    const rows = await db.select().from(eInvoiceDrafts)
      .where(and(eq(eInvoiceDrafts.organizationId, input.organizationId),
        eq(eInvoiceDrafts.branchId, input.branchId),
        input.countryCode ? eq(eInvoiceDrafts.countryCode, input.countryCode) : undefined))
      .orderBy(desc(eInvoiceDrafts.id)).limit(200);
    return rows.map(row => ({
      ...row,
      credentialGate: "NOT_CONFIGURED" as const,
      externalSubmission: "NOT_CONFIGURED" as const,
    }));
  }),

  transitionEInvoiceDraft: protectedProcedure.input(scope.extend({
    draftId: z.number().int().positive(),
    toStatus: z.enum(["ready", "submitted_externally", "accepted", "rejected", "cancelled", "draft"]),
    manualExternalReference: z.string().trim().min(2).max(240).optional(),
    manualStatusNote: z.string().trim().max(2000).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, true, input.organizationId, input.branchId);
    if (["submitted_externally", "accepted"].includes(input.toStatus) && !input.manualExternalReference) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "manual_external_reference_required" });
    }
    return db.transaction(async tx => {
      const row = (await tx.select().from(eInvoiceDrafts)
        .where(and(eq(eInvoiceDrafts.id, input.draftId),
          eq(eInvoiceDrafts.organizationId, input.organizationId),
          eq(eInvoiceDrafts.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "E-invoice draft not found in scope" });
      if (!canTransitionEInvoiceDraft(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `E-invoice draft cannot move from ${row.status} to ${input.toStatus}` });
      }
      const updated = await tx.update(eInvoiceDrafts).set({
        status: input.toStatus,
        credentialGate: "not_configured",
        manualExternalReference: input.manualExternalReference ?? row.manualExternalReference,
        manualStatusNote: input.manualStatusNote ?? row.manualStatusNote,
      }).where(and(eq(eInvoiceDrafts.id, row.id), eq(eInvoiceDrafts.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "E-invoice draft changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `e_invoice_draft_${input.toStatus}_manual`, entityType: "e_invoice_draft", entityId: row.id });
      return {
        draftId: row.id, status: input.toStatus,
        credentialGate: "NOT_CONFIGURED" as const, externalSubmission: "NOT_CONFIGURED" as const,
        manualRecordingOnly: true as const,
      };
    });
  }),

  /** Tax summary by period from local e-invoice drafts (not a filing). */
  taxSummary: protectedProcedure.input(scope.extend({
    countryCode,
    from: z.date(),
    to: z.date(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    if (input.to < input.from) throw new TRPCError({ code: "BAD_REQUEST", message: "period_end_before_start" });
    const rows = await db.select().from(eInvoiceDrafts)
      .where(and(eq(eInvoiceDrafts.organizationId, input.organizationId),
        eq(eInvoiceDrafts.branchId, input.branchId), eq(eInvoiceDrafts.countryCode, input.countryCode),
        gte(eInvoiceDrafts.issuedAt, input.from), lte(eInvoiceDrafts.issuedAt, input.to)))
      .orderBy(asc(eInvoiceDrafts.issuedAt)).limit(5000);
    const profile = countryPackProfile(input.countryCode);
    const byStatus: Record<string, { count: number; subtotalNet: number; taxAmount: number; totalGross: number }> = {};
    for (const row of rows) {
      const bucket = byStatus[row.status] ?? { count: 0, subtotalNet: 0, taxAmount: 0, totalGross: 0 };
      bucket.count += 1;
      bucket.subtotalNet += Number(row.subtotalNet);
      bucket.taxAmount += Number(row.taxAmount);
      bucket.totalGross += Number(row.totalGross);
      byStatus[row.status] = bucket;
    }
    const round = (value: number) => Number(value.toFixed(profile.currencyDecimals));
    for (const bucket of Object.values(byStatus)) {
      bucket.subtotalNet = round(bucket.subtotalNet);
      bucket.taxAmount = round(bucket.taxAmount);
      bucket.totalGross = round(bucket.totalGross);
    }
    const accepted = byStatus.accepted ?? { count: 0, subtotalNet: 0, taxAmount: 0, totalGross: 0 };
    return {
      countryCode: input.countryCode, currencyCode: profile.currencyCode,
      currencyDecimals: profile.currencyDecimals,
      from: input.from, to: input.to, draftCount: rows.length, byStatus,
      acceptedTotals: accepted,
      source: "local_e_invoice_drafts_not_a_tax_filing" as const,
    };
  }),

  payerProfiles: protectedProcedure.input(scope.extend({
    countryCode: countryCode.optional(),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, false, input.organizationId, input.branchId);
    const rows = await db.select().from(countryPayerProfiles)
      .where(and(eq(countryPayerProfiles.organizationId, input.organizationId),
        or(eq(countryPayerProfiles.branchId, input.branchId), isNull(countryPayerProfiles.branchId)),
        input.countryCode ? eq(countryPayerProfiles.countryCode, input.countryCode) : undefined,
        eq(countryPayerProfiles.active, 1)))
      .orderBy(asc(countryPayerProfiles.countryCode), asc(countryPayerProfiles.payerCode)).limit(200);
    return rows.map(row => ({ ...row, externalGate: "NOT_CONFIGURED" as const }));
  }),

  upsertPayerProfile: protectedProcedure.input(scope.extend({
    countryCode,
    payerCode: z.string().trim().min(2).max(80),
    payerNameAr: z.string().trim().min(2).max(240),
    payerNameEn: z.string().trim().max(240).optional(),
    payerType: z.enum(["government", "private", "tpa"]),
    schemeCode: z.string().trim().min(2).max(40),
    memberIdHintAr: z.string().trim().max(240).optional(),
    organizationWide: z.boolean().default(true),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, true, input.organizationId, input.branchId);
    const existing = (await db.select({ id: countryPayerProfiles.id }).from(countryPayerProfiles)
      .where(and(eq(countryPayerProfiles.organizationId, input.organizationId),
        eq(countryPayerProfiles.countryCode, input.countryCode),
        eq(countryPayerProfiles.payerCode, input.payerCode))).limit(1))[0];
    const values = {
      organizationId: input.organizationId,
      branchId: input.organizationWide ? null : input.branchId,
      countryCode: input.countryCode, payerCode: input.payerCode,
      payerNameAr: input.payerNameAr, payerNameEn: input.payerNameEn ?? null,
      payerType: input.payerType, schemeCode: input.schemeCode,
      memberIdHintAr: input.memberIdHintAr ?? null,
      externalGate: "not_configured" as const, active: 1, createdByUserId: ctx.user.id,
    };
    const payerProfileId = await db.transaction(async tx => {
      let id: number;
      if (existing) {
        await tx.update(countryPayerProfiles).set(values).where(eq(countryPayerProfiles.id, existing.id));
        id = existing.id;
      } else {
        const inserted = await tx.insert(countryPayerProfiles).values(values);
        id = Number(inserted[0].insertId);
      }
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "country_payer_profile_saved", entityType: "country_payer_profile", entityId: id });
      return id;
    });
    return { payerProfileId, externalGate: "NOT_CONFIGURED" as const };
  }),

  /**
   * Seed a country pack for a branch: default tax settings (unverified),
   * payer-record templates, and a DRAFT compliance pack (when a
   * jurisdiction profile exists) whose checklist rules still require
   * verified evidence + human approval through the regional lifecycle.
   * Idempotent; never marks anything verified or approved.
   */
  seedCountryPack: protectedProcedure.input(scope.extend({ countryCode })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCountryScope(db, ctx.user, true, input.organizationId, input.branchId);
    const profile = countryPackProfile(input.countryCode);
    const jurisdiction = (await db.select().from(jurisdictionProfiles)
      .where(eq(jurisdictionProfiles.countryCode, input.countryCode)).limit(1))[0] ?? null;

    const result = await db.transaction(async tx => {
      let taxSettingId: number | null = null;
      const existingSetting = (await tx.select({ id: countryTaxSettings.id }).from(countryTaxSettings)
        .where(and(eq(countryTaxSettings.organizationId, input.organizationId),
          eq(countryTaxSettings.branchId, input.branchId),
          eq(countryTaxSettings.countryCode, input.countryCode))).limit(1))[0];
      if (existingSetting) {
        taxSettingId = existingSetting.id;
      } else {
        const inserted = await tx.insert(countryTaxSettings).values({
          organizationId: input.organizationId, branchId: input.branchId,
          jurisdictionId: jurisdiction?.id ?? null, countryCode: input.countryCode,
          currencyCode: profile.currencyCode, currencyDecimals: profile.currencyDecimals,
          vatRatePercent: profile.defaultVatRatePercent.toFixed(2), pricesIncludeTax: 0,
          eInvoiceProfile: profile.eInvoiceProfile, verifiedLocally: 0,
          createdByUserId: ctx.user.id,
        });
        taxSettingId = Number(inserted[0].insertId);
      }

      let payerTemplatesCreated = 0;
      for (const template of PAYER_TEMPLATES[input.countryCode]) {
        const existingPayer = (await tx.select({ id: countryPayerProfiles.id }).from(countryPayerProfiles)
          .where(and(eq(countryPayerProfiles.organizationId, input.organizationId),
            eq(countryPayerProfiles.countryCode, input.countryCode),
            eq(countryPayerProfiles.payerCode, template.payerCode))).limit(1))[0];
        if (!existingPayer) {
          await tx.insert(countryPayerProfiles).values({
            organizationId: input.organizationId, branchId: null, countryCode: input.countryCode,
            payerCode: template.payerCode, payerNameAr: template.payerNameAr,
            payerNameEn: template.payerNameEn, payerType: template.payerType,
            schemeCode: template.schemeCode, memberIdHintAr: template.memberIdHintAr,
            externalGate: "not_configured", createdByUserId: ctx.user.id,
          });
          payerTemplatesCreated += 1;
        }
      }

      let compliancePackId: number | null = null;
      let compliancePackStatus: string | null = null;
      if (jurisdiction) {
        const packVersion = `country-pack-${input.countryCode.toLowerCase()}-draft-v1`;
        const existingPack = (await tx.select({ id: compliancePacks.id, status: compliancePacks.status })
          .from(compliancePacks)
          .where(and(eq(compliancePacks.jurisdictionId, jurisdiction.id),
            eq(compliancePacks.packVersion, packVersion))).limit(1))[0];
        if (existingPack) {
          compliancePackId = existingPack.id;
          compliancePackStatus = existingPack.status;
        } else {
          const rules: Record<string, boolean> = {};
          for (const domain of REQUIRED_COUNTRY_PACK_DOMAINS) rules[domain] = true;
          for (const item of regulationChecklist(input.countryCode)) rules[item.ruleKey] = true;
          const inserted = await tx.insert(compliancePacks).values({
            jurisdictionId: jurisdiction.id, packVersion,
            authorityName: profile.eInvoiceAuthority,
            // No source URL is invented; evidence must supply real sources.
            sourceUrl: "",
            effectiveFrom: new Date(),
            reviewDueAt: new Date(Date.now() + 90 * 86_400_000),
            status: "draft", rulesJson: JSON.stringify(rules),
            createdByUserId: ctx.user.id,
          });
          compliancePackId = Number(inserted[0].insertId);
          compliancePackStatus = "draft";
        }
      }

      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "country_pack_seeded_draft", entityType: "country_tax_setting", entityId: taxSettingId ?? 0 });
      return { taxSettingId, payerTemplatesCreated, compliancePackId, compliancePackStatus };
    });

    return {
      countryCode: input.countryCode,
      ...result,
      jurisdictionProfileFound: jurisdiction !== null,
      verifiedLocally: false as const,
      externalSubmission: "NOT_CONFIGURED" as const,
      checklist: regulationChecklist(input.countryCode),
    };
  }),
});
