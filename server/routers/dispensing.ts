/**
 * dispensing.ts — صرف الوصفات الطبية (Prescription Dispensing).
 *
 * P0b: this router no longer writes the orphan prescription_dispenses table
 * (which only existed via scripts/seed-dispensing.mjs and 500ed on
 * migration-only deploys). recordDispense delegates to the unified
 * dispensing transaction (FEFO stock decrement + sale + insurance claim
 * draft + GL journal + audit, idempotent), listDispenses reads the
 * dispense_records ledger, and recordReturn reverses a dispense exactly
 * once. All three require a pharmacist/manager/admin role.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { router, protectedProcedure } from "../_core/trpc";
import { getDb } from "../db";
import {
  branchJurisdictions,
  branchUsers,
  branches,
  dispenseRecords,
  organizationMemberships,
} from "../../drizzle/schema";
import { canDispense } from "../domain/dispense-policy";
import {
  DispenseError,
  executeDispenseReturn,
  executeUnifiedDispense,
} from "../domain/unified-dispense";

const pharmacistProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!canDispense(ctx.user.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Pharmacist dispensing permission required" });
  }
  return next();
});

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "قاعدة البيانات غير متاحة." });
  return db;
}

async function assertOrgScope(
  db: Awaited<ReturnType<typeof dbOrThrow>>,
  ctx: { user: { id: number; role: string } },
  organizationId: number,
) {
  if (ctx.user.role === "admin") return;
  const membership = (
    await db
      .select({ id: organizationMemberships.id })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.userId, ctx.user.id),
          eq(organizationMemberships.active, 1),
        ),
      )
      .limit(1)
  )[0];
  if (!membership) throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك عضوية فعّالة في هذه المنظمة." });
}

function mapError(error: unknown): TRPCError {
  if (error instanceof DispenseError) {
    const code =
      error.code === "INSUFFICIENT_STOCK"
        ? "BAD_REQUEST"
        : error.code === "NOT_FOUND"
          ? "NOT_FOUND"
          : error.code === "RETURN_NOT_ALLOWED" || error.code === "IDEMPOTENCY_CONFLICT"
            ? "CONFLICT"
            : "PRECONDITION_FAILED";
    return new TRPCError({ code, message: error.message });
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Dispensing could not be completed safely" });
}

export const dispensingRouter = router({
  /**
   * تسجيل صرف دواء لوصفة — عبر مسار الصرف الموحّد.
   * branchId + productId are required so stock/sale/claim/GL stay unified;
   * the legacy free-text-only shape fails closed with guidance.
   */
  recordDispense: pharmacistProcedure
    .input(
      z.object({
        organizationId: z.number().int().positive(),
        branchId: z.number().int().positive().optional(),
        productId: z.number().int().positive().optional(),
        prescriptionId: z.number().int().positive().optional(),
        patientId: z.number().int().positive().optional(),
        patientName: z.string().min(2).max(255),
        patientPhone: z.string().max(64).optional(),
        drugCode: z.string().max(64).optional(),
        drugName: z.string().min(1).max(255),
        quantity: z.number().positive().max(9999),
        unitPriceEgp: z.number().min(0).optional(),
        paymentMethod: z.enum(["cash", "meeza", "instapay", "insurance", "card", "bank_transfer", "wallet", "cod", "credit"]).default("cash"),
        payerCode: z.string().regex(/^[A-Z0-9._-]{2,80}$/i).optional(),
        safetyOverrideReason: z.string().trim().min(5).max(1000).optional(),
        controlledWitnessUserId: z.number().int().positive().optional(),
        idempotencyKey: z.string().trim().min(8).max(180).optional(),
        notes: z.string().max(1000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await assertOrgScope(db, ctx, input.organizationId);
      if (!input.branchId || !input.productId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Unified dispensing requires branchId and productId so stock, sale, claim and journal stay in one transaction",
        });
      }
      const branch = (
        await db.select().from(branches).where(eq(branches.id, input.branchId)).limit(1)
      )[0];
      if (!branch || branch.organizationId !== input.organizationId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Branch is outside the organization scope" });
      }
      if (ctx.user.role !== "admin") {
        const assignment = (
          await db
            .select({ id: branchUsers.id })
            .from(branchUsers)
            .where(
              and(
                eq(branchUsers.branchId, input.branchId),
                eq(branchUsers.userId, ctx.user.id),
                eq(branchUsers.active, 1),
              ),
            )
            .limit(1)
        )[0];
        if (!assignment) throw new TRPCError({ code: "FORBIDDEN", message: "User is not assigned to this branch" });
      }
      const jurisdiction = (
        await db
          .select()
          .from(branchJurisdictions)
          .where(eq(branchJurisdictions.branchId, input.branchId))
          .limit(1)
      )[0];
      if (!jurisdiction) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Branch has no jurisdiction assignment" });
      }
      try {
        const result = await executeUnifiedDispense(db, {
          organizationId: input.organizationId,
          branchId: input.branchId,
          jurisdictionId: jurisdiction.jurisdictionId,
          actorUserId: ctx.user.id,
          source: "manual",
          paymentMethod: input.paymentMethod,
          idempotencyKey:
            input.idempotencyKey ??
            `manual:${input.organizationId}:${input.branchId}:${input.productId}:${input.quantity}:${ctx.user.id}:${Date.now()}`,
          patientId: input.patientId,
          insurance: input.payerCode ? { payerCode: input.payerCode } : undefined,
          prescriptionId: input.prescriptionId,
          actorRole: ctx.user.role,
          safetyOverrideReason: input.safetyOverrideReason,
          controlledWitnessUserId: input.controlledWitnessUserId,
          lines: [{ productId: input.productId, quantity: input.quantity, unitPrice: input.unitPriceEgp }],
        });
        return {
          id: result.dispenseRecordId,
          totalEgp: result.totalAmount,
          saleId: result.saleId,
          claimId: result.claimId,
          journalEntryGroupId: result.journalEntryGroupId,
          idempotentReplay: result.idempotentReplay,
        };
      } catch (error) {
        throw mapError(error);
      }
    }),

  /** سجل عمليات الصرف لمنظمة (من دفتر الصرف الموحّد) */
  listDispenses: pharmacistProcedure
    .input(z.object({ organizationId: z.number().int().positive(), limit: z.number().int().max(100).default(50) }))
    .query(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await assertOrgScope(db, ctx, input.organizationId);
      const rows = await db
        .select()
        .from(dispenseRecords)
        .where(eq(dispenseRecords.organizationId, input.organizationId))
        .orderBy(desc(dispenseRecords.id))
        .limit(input.limit);
      return rows.map((row) => ({
        id: row.id,
        prescription_id: row.prescriptionId,
        patient_id: row.patientId,
        source: row.source,
        sale_id: row.saleId,
        claim_id: row.claimId,
        payment_method: row.paymentMethod,
        total_egp: Number(row.totalAmount),
        status: row.status,
        created_at: row.createdAt,
      }));
    }),

  /** إرجاع صرف: يعكس المخزون والبيع والقيد مرة واحدة فقط */
  recordReturn: pharmacistProcedure
    .input(z.object({ organizationId: z.number().int().positive(), id: z.number().int().positive(), reason: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await assertOrgScope(db, ctx, input.organizationId);
      try {
        const result = await executeDispenseReturn(db, {
          organizationId: input.organizationId,
          dispenseRecordId: input.id,
          actorUserId: ctx.user.id,
          reason: input.reason,
        });
        return { success: true, ...result };
      } catch (error) {
        throw mapError(error);
      }
    }),
});
