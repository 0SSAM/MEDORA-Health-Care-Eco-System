import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import {
  auditLogs, branches, branchUsers, compoundingPreparationComponents,
  compoundingPreparations, inventoryBatches, organizationMemberships, products,
} from "../../drizzle/schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { allocateFefo } from "../domain/dispense-policy";
import {
  canCompound, canTransitionPreparation, isPastBeyondUseDate, releaseGate,
  requiredComponentQuantity, validateBeyondUseDate,
} from "../domain/compounding-policy";

/**
 * Compounding (full): BOM creation into the enterprise ERP tables
 * (erp_boms / erp_bom_lines stay the BOM system of record), preparation
 * batches with FEFO stock deduction on start, sterile-preparation
 * tracking (batch/lot, preparer/checker four-eyes, beyond-use date,
 * status workflow), role gate (admin/manager/pharmacist) + branch scope
 * + hash-chained audit on every write.
 */

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function dbOrThrow(db: Awaited<ReturnType<typeof getDb>>): Db {
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

async function assertCompoundingScope(db: Db, user: { id: number; role: string }, organizationId: number, branchId: number) {
  if (!canCompound(user.role)) throw new TRPCError({ code: "FORBIDDEN", message: "Compounding requires admin, manager or pharmacist role" });
  const branch = await db.select({ id: branches.id }).from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId))).limit(1);
  if (!branch.length) throw new TRPCError({ code: "NOT_FOUND", message: "Branch is outside the organization scope" });
  if (user.role === "admin") return;
  const membership = await db.select({ id: organizationMemberships.id }).from(organizationMemberships)
    .where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, user.id), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Organization access denied" });
  const branchMembership = await db.select({ id: branchUsers.id }).from(branchUsers)
    .where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, user.id), eq(branchUsers.active, 1))).limit(1);
  if (!branchMembership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Branch access denied" });
}

type AuditWriter = Pick<Db, "select" | "insert">;
async function writeAudit(db: AuditWriter, input: { userId: number; organizationId: number; branchId: number; action: string; entityId: number }) {
  const previous = await db.select({ recordHash: auditLogs.recordHash }).from(auditLogs)
    .where(and(eq(auditLogs.organizationId, input.organizationId), eq(auditLogs.branchId, input.branchId)))
    .orderBy(desc(auditLogs.id)).limit(1);
  const previousHash = previous[0]?.recordHash ?? null;
  const recordHash = hashAuditRecord({
    previousHash, eventType: input.action, userId: input.userId,
    organizationId: input.organizationId, branchId: input.branchId,
    requestId: `compounding_preparation:${input.entityId}`, createdAt: new Date().toISOString(),
  });
  await db.insert(auditLogs).values({
    userId: input.userId, organizationId: input.organizationId, branchId: input.branchId,
    action: input.action, entityType: "compounding_preparation", entityId: String(input.entityId),
    previousHash, recordHash,
  });
}

const scope = z.object({
  organizationId: z.number().int().positive(),
  branchId: z.number().int().positive(),
});

function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
}

export const compoundingRouter = router({
  /** Create a BOM (draft) + lines in erp_boms/erp_bom_lines. */
  createBom: protectedProcedure.input(scope.extend({
    productId: z.number().int().positive(),
    revision: z.string().trim().min(1).max(40),
    yieldQuantity: z.number().finite().positive(),
    effectiveFrom: z.date().optional(),
    lines: z.array(z.object({
      componentProductId: z.number().int().positive(),
      quantity: z.number().finite().positive(),
      scrapPercent: z.number().finite().min(0).max(100).default(0),
    })).min(1).max(100),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    const productIds = [...new Set([input.productId, ...input.lines.map(l => l.componentProductId)])];
    if (input.lines.some(l => l.componentProductId === input.productId)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A BOM component cannot be the finished product itself" });
    }
    const found = await db.select({ id: products.id }).from(products)
      .where(and(eq(products.organizationId, input.organizationId), eq(products.active, 1),
        sql`${products.id} IN (${sql.join(productIds.map(id => sql`${id}`), sql`, `)})`));
    if (found.length !== productIds.length) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Finished product or a component is outside the organization scope" });
    }
    try {
      const bomId = await db.transaction(async tx => {
        const inserted = (await tx.execute(sql`
          INSERT INTO erp_boms (organization_id, product_id, revision, effective_from, status, yield_quantity)
          VALUES (${input.organizationId}, ${input.productId}, ${input.revision}, ${input.effectiveFrom ?? new Date()}, 'draft', ${input.yieldQuantity.toFixed(3)})`)) as any;
        const id = Number(inserted?.[0]?.insertId);
        for (const [index, line] of input.lines.entries()) {
          await tx.execute(sql`
            INSERT INTO erp_bom_lines (bom_id, component_product_id, quantity, scrap_percent, operation_sequence)
            VALUES (${id}, ${line.componentProductId}, ${line.quantity.toFixed(3)}, ${line.scrapPercent.toFixed(3)}, ${index + 1})`);
        }
        await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "compounding_bom_created", entityId: id });
        return id;
      });
      return { bomId, status: "draft" as const };
    } catch (error) {
      const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "A BOM with this product and revision already exists" });
      throw error;
    }
  }),

  bomLines: protectedProcedure.input(scope.extend({ bomId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    const bom = (await db.execute(sql`SELECT id FROM erp_boms WHERE id=${input.bomId} AND organization_id=${input.organizationId} LIMIT 1`)) as any;
    if (!bom?.[0]?.[0]) throw new TRPCError({ code: "NOT_FOUND", message: "BOM not found in organization scope" });
    const rows = (await db.execute(sql`
      SELECT l.id, l.component_product_id AS componentProductId, l.quantity, l.scrap_percent AS scrapPercent,
             l.operation_sequence AS operationSequence, p.nameAr AS componentNameAr, p.sku AS componentSku
        FROM erp_bom_lines l LEFT JOIN products p ON p.id = l.component_product_id
       WHERE l.bom_id=${input.bomId} ORDER BY l.operation_sequence, l.id`)) as any;
    return (rows?.[0] ?? []) as Array<Record<string, unknown>>;
  }),

  preparations: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    const rows = await db.select().from(compoundingPreparations)
      .where(and(eq(compoundingPreparations.organizationId, input.organizationId), eq(compoundingPreparations.branchId, input.branchId)))
      .orderBy(desc(compoundingPreparations.id)).limit(200);
    const now = new Date();
    return rows.map(row => ({ ...row, pastBeyondUseDate: isPastBeyondUseDate(new Date(row.beyondUseDate), now) }));
  }),

  preparationComponents: protectedProcedure.input(scope.extend({ preparationId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    const prep = (await db.select({ id: compoundingPreparations.id }).from(compoundingPreparations)
      .where(and(eq(compoundingPreparations.id, input.preparationId), eq(compoundingPreparations.organizationId, input.organizationId), eq(compoundingPreparations.branchId, input.branchId))).limit(1))[0];
    if (!prep) throw new TRPCError({ code: "NOT_FOUND", message: "Preparation not found in scope" });
    return db.select().from(compoundingPreparationComponents)
      .where(eq(compoundingPreparationComponents.preparationId, input.preparationId))
      .orderBy(asc(compoundingPreparationComponents.id));
  }),

  /** Plan a preparation batch from an approved BOM (no stock movement yet). */
  createPreparation: protectedProcedure.input(scope.extend({
    bomId: z.number().int().positive(),
    batchLot: z.string().trim().min(2).max(80),
    sterile: z.boolean().default(false),
    batchCount: z.number().finite().positive().default(1),
    beyondUseDate: z.date(),
    idempotencyKey: z.string().min(8).max(180),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    const budError = validateBeyondUseDate(input.beyondUseDate);
    if (budError) throw new TRPCError({ code: "BAD_REQUEST", message: budError });
    const existing = (await db.select({ id: compoundingPreparations.id, status: compoundingPreparations.status })
      .from(compoundingPreparations).where(eq(compoundingPreparations.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) return { preparationId: existing.id, status: existing.status, reused: true };
    const bomRows = (await db.execute(sql`
      SELECT id, product_id, status, yield_quantity FROM erp_boms
       WHERE id=${input.bomId} AND organization_id=${input.organizationId} LIMIT 1`)) as any;
    const bom = bomRows?.[0]?.[0];
    if (!bom) throw new TRPCError({ code: "NOT_FOUND", message: "BOM not found in organization scope" });
    if (bom.status !== "approved") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an approved BOM can be prepared" });
    try {
      const preparationId = await db.transaction(async tx => {
        const inserted = await tx.insert(compoundingPreparations).values({
          organizationId: input.organizationId, branchId: input.branchId, bomId: input.bomId,
          productId: Number(bom.product_id), batchLot: input.batchLot, sterile: input.sterile ? 1 : 0,
          status: "planned", batchCount: input.batchCount.toFixed(3),
          yieldQuantity: (Number(bom.yield_quantity) * input.batchCount).toFixed(3),
          beyondUseDate: input.beyondUseDate, idempotencyKey: input.idempotencyKey,
          createdByUserId: ctx.user.id,
        });
        const id = Number(inserted[0].insertId);
        await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "compounding_preparation_planned", entityId: id });
        return id;
      });
      return { preparationId, status: "planned" as const, reused: false };
    } catch (error) {
      const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "Batch/lot already exists in this branch (or idempotency key reused)" });
      throw error;
    }
  }),

  /**
   * Start preparation: FEFO-deduct every BOM component from branch
   * inventory_batches in one transaction (conditional decrement is the
   * oversell guard), record allocation rows, mark preparer + time.
   * Any shortage rolls the whole deduction back.
   */
  startPreparation: protectedProcedure.input(scope.extend({ preparationId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const prep = (await tx.select().from(compoundingPreparations)
        .where(and(eq(compoundingPreparations.id, input.preparationId), eq(compoundingPreparations.organizationId, input.organizationId), eq(compoundingPreparations.branchId, input.branchId)))
        .limit(1))[0];
      if (!prep) throw new TRPCError({ code: "NOT_FOUND", message: "Preparation not found in scope" });
      if (!canTransitionPreparation(prep.status, "in_preparation")) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Preparation cannot start from ${prep.status}` });
      }
      if (isPastBeyondUseDate(new Date(prep.beyondUseDate))) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "beyond_use_date_passed" });
      }
      const lineRows = (await tx.execute(sql`
        SELECT component_product_id, quantity, scrap_percent FROM erp_bom_lines
         WHERE bom_id=${prep.bomId} ORDER BY operation_sequence, id`)) as any;
      const lines = (lineRows?.[0] ?? []) as Array<{ component_product_id: number; quantity: string; scrap_percent: string }>;
      if (!lines.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "BOM has no component lines" });

      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      const allocations: Array<typeof compoundingPreparationComponents.$inferInsert> = [];
      for (const line of lines) {
        const required = requiredComponentQuantity(Number(line.quantity), Number(line.scrap_percent), Number(prep.batchCount));
        const batches = await tx.select().from(inventoryBatches)
          .where(and(
            eq(inventoryBatches.organizationId, input.organizationId),
            eq(inventoryBatches.branchId, input.branchId),
            eq(inventoryBatches.productId, Number(line.component_product_id)),
            sql`${inventoryBatches.quantityOnHand} > 0`,
          ))
          .orderBy(asc(inventoryBatches.expiryDate), asc(inventoryBatches.id));
        let plan;
        try {
          plan = allocateFefo(batches.map(b => ({ batchId: b.id, expiryDate: new Date(b.expiryDate), quantityOnHand: Number(b.quantityOnHand) })), required, startOfDay);
        } catch {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Insufficient unexpired stock for component product ${line.component_product_id} (need ${required})` });
        }
        const byId = new Map(batches.map(b => [b.id, b]));
        for (const allocation of plan) {
          const updated = await tx.update(inventoryBatches)
            .set({ quantityOnHand: sql`${inventoryBatches.quantityOnHand} - ${allocation.quantity.toFixed(3)}` })
            .where(and(
              eq(inventoryBatches.id, allocation.batchId),
              eq(inventoryBatches.organizationId, input.organizationId),
              eq(inventoryBatches.branchId, input.branchId),
              sql`${inventoryBatches.quantityOnHand} >= ${allocation.quantity.toFixed(3)}`,
            )).execute();
          if (affectedRows(updated) !== 1) {
            throw new TRPCError({ code: "CONFLICT", message: "Component stock changed concurrently; preparation was not started" });
          }
          const batch = byId.get(allocation.batchId)!;
          allocations.push({
            preparationId: prep.id, componentProductId: Number(line.component_product_id),
            inventoryBatchId: allocation.batchId, batchNumber: batch.batchNumber,
            expiryDate: new Date(batch.expiryDate), requiredQuantity: required.toFixed(3),
            deductedQuantity: allocation.quantity.toFixed(3),
          });
        }
      }
      await tx.insert(compoundingPreparationComponents).values(allocations);
      const now = new Date();
      const updated = await tx.update(compoundingPreparations)
        .set({ status: "in_preparation", preparedByUserId: ctx.user.id, preparedAt: now, stockDeductedAt: now })
        .where(and(eq(compoundingPreparations.id, prep.id), eq(compoundingPreparations.status, "planned"))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Preparation changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "compounding_preparation_started_stock_deducted", entityId: prep.id });
      return { preparationId: prep.id, status: "in_preparation" as const, allocations: allocations.length };
    });
  }),

  /** Workflow transitions after start (check/release/reject/dispense/expire/cancel). */
  transitionPreparation: protectedProcedure.input(scope.extend({
    preparationId: z.number().int().positive(),
    toStatus: z.enum(["pending_check", "released", "rejected", "dispensed", "expired", "cancelled"]),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertCompoundingScope(db, ctx.user, input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const prep = (await tx.select().from(compoundingPreparations)
        .where(and(eq(compoundingPreparations.id, input.preparationId), eq(compoundingPreparations.organizationId, input.organizationId), eq(compoundingPreparations.branchId, input.branchId)))
        .limit(1))[0];
      if (!prep) throw new TRPCError({ code: "NOT_FOUND", message: "Preparation not found in scope" });
      if (!canTransitionPreparation(prep.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Preparation cannot move from ${prep.status} to ${input.toStatus}` });
      }
      if (input.toStatus === "released") {
        const gate = releaseGate({
          status: prep.status, preparedByUserId: prep.preparedByUserId,
          checkerUserId: ctx.user.id, beyondUseDate: new Date(prep.beyondUseDate),
        });
        if (gate) throw new TRPCError({ code: "PRECONDITION_FAILED", message: gate });
      }
      if (input.toStatus === "dispensed" && isPastBeyondUseDate(new Date(prep.beyondUseDate))) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "beyond_use_date_passed: mark expired instead of dispensing" });
      }
      const updated = await tx.update(compoundingPreparations)
        .set({
          status: input.toStatus,
          ...(input.toStatus === "released" || input.toStatus === "rejected" ? { checkedByUserId: ctx.user.id } : {}),
        })
        .where(and(eq(compoundingPreparations.id, prep.id), eq(compoundingPreparations.status, prep.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Preparation changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `compounding_preparation_${input.toStatus}`, entityId: prep.id });
      return { preparationId: prep.id, status: input.toStatus };
    });
  }),
});
