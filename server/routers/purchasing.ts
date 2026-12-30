import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure } from "../_core/trpc";
import { getRawPool } from "../channels/db";

const scope = z.object({ organizationId: z.number().int().positive(), branchId: z.number().int().positive(), jurisdictionId: z.number().int().nonnegative() });
function assertScope(ctx: { internalSession: { session: { organizationId: number; branchId: number; jurisdictionId: number } } | null }, input: z.infer<typeof scope>) {
  const s = ctx.internalSession?.session;
  if (!s || s.organizationId !== input.organizationId || s.branchId !== input.branchId || s.jurisdictionId !== input.jurisdictionId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "نطاق الجلسة لا يطابق." });
  }
}

export const purchasingRouter = router({
  suppliers: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [rows] = await pool.query("SELECT id, name, supplierCode, phone, paymentTermsDays, creditLimit, active FROM suppliers WHERE organizationId=? AND active=1 ORDER BY name LIMIT 200", [input.organizationId]);
    return { suppliers: rows as Array<{ id: number; name: string; supplierCode: string; phone: string | null; paymentTermsDays: number | null; creditLimit: string | null }> };
  }),

  createSupplier: protectedProcedure.input(scope.extend({ name: z.string().min(2).max(160), phone: z.string().max(30).optional(), paymentTermsDays: z.number().int().min(0).max(365).default(30) })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const code = "SUP-" + String(Math.floor(1000 + Math.random() * 9000));
    const [ins] = await pool.query("INSERT INTO suppliers (organizationId,branchId,jurisdictionId,name,supplierCode,phone,paymentTermsDays,active,createdByUserId) VALUES (?,?,?,?,?,?,?,1,?)", [input.organizationId, input.branchId, input.jurisdictionId, input.name, code, input.phone ?? null, input.paymentTermsDays, ctx.user?.id ?? 0]);
    return { supplierId: Number((ins as { insertId: number }).insertId), supplierCode: code };
  }),

  createPurchaseOrder: protectedProcedure.input(scope.extend({
    supplierId: z.number().int().positive(),
    currencyCode: z.string().length(3).default("EGP"),
    lines: z.array(z.object({ productId: z.number().int().positive(), orderedQuantity: z.number().int().positive(), unitCost: z.number().min(0) })).min(1),
  })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const total = input.lines.reduce((a, l) => a + l.orderedQuantity * l.unitCost, 0);
    const pool = getRawPool();
    const orderNumber = "PO-" + Date.now().toString(36).toUpperCase();
    const [ins] = await pool.query("INSERT INTO purchase_orders (organizationId,branchId,jurisdictionId,supplierId,orderNumber,status,currencyCode,totalAmount,createdByUserId) VALUES (?,?,?,?,?,'draft',?,?,?)", [input.organizationId, input.branchId, input.jurisdictionId, input.supplierId, orderNumber, input.currencyCode, total, ctx.user?.id ?? 0]);
    const poId = Number((ins as { insertId: number }).insertId);
    for (const l of input.lines) await pool.query("INSERT INTO purchase_order_lines (purchaseOrderId,productId,orderedQuantity,receivedQuantity,unitCost) VALUES (?,?,?,0,?)", [poId, l.productId, l.orderedQuantity, l.unitCost]);
    return { purchaseOrderId: poId, orderNumber, totalAmount: total, status: "draft" as const };
  }),

  approvePurchaseOrder: protectedProcedure.input(scope.extend({ purchaseOrderId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [r] = await pool.query("UPDATE purchase_orders SET status='approved', approvedByUserId=?, approvedAt=NOW() WHERE id=? AND organizationId=? AND status='draft'", [ctx.user?.id ?? 0, input.purchaseOrderId, input.organizationId]);
    const changed = (r as { affectedRows: number }).affectedRows;
    if (!changed) throw new TRPCError({ code: "CONFLICT", message: "أمر الشراء غير موجود أو ليس مسودة." });
    return { approved: true };
  }),

  receivePurchaseOrder: protectedProcedure.input(scope.extend({
    purchaseOrderId: z.number().int().positive(),
    warehouseId: z.number().int().positive(),
    allowExpiredQuarantine: z.boolean().default(false),
    receipts: z.array(z.object({
      productId: z.number().int().positive(),
      itemCode: z.string().min(1).max(64),
      qty: z.number().positive().finite(),
      batchNo: z.string().trim().min(1).max(80).optional(),
      expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      locationCode: z.string().trim().max(80).optional(),
    })).min(1).max(500),
  })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [warehouseRows] = await connection.query(
        "SELECT id FROM warehouses WHERE id=? AND organizationId=? AND branchId=? AND active=1 LIMIT 1",
        [input.warehouseId, input.organizationId, input.branchId],
      );
      if (!(warehouseRows as Array<{ id: number }>).length) {
        throw new TRPCError({ code: "FORBIDDEN", message: "المخزن خارج نطاق الفرع أو غير نشط." });
      }
      const [poRows] = await connection.query(
        "SELECT id, supplierId, status, currencyCode FROM purchase_orders WHERE id=? AND organizationId=? AND branchId=? LIMIT 1 FOR UPDATE",
        [input.purchaseOrderId, input.organizationId, input.branchId],
      );
      const po = (poRows as Array<{ id: number; supplierId: number; status: string; currencyCode: string }>)[0];
      if (!po) throw new TRPCError({ code: "NOT_FOUND", message: "أمر الشراء غير موجود." });
      if (!["approved", "partially_received"].includes(po.status)) {
        throw new TRPCError({ code: "CONFLICT", message: "أمر الشراء يجب أن يكون معتمدًا قبل الاستلام." });
      }

      // Validate every receipt against its PO line + product scope before writing.
      const prepared: Array<{
        productId: number; itemCode: string; qty: number; batchNo: string; expiryDate: string;
        locationCode: string | null; purchaseOrderLineId: number; unitCost: number;
        scheduleClass: string; oldCostPrice: string | null; officialPrice: string;
        countryCode: string | null; expired: boolean;
      }> = [];
      for (const r of input.receipts) {
        const [lineRows] = await connection.query(
          `SELECT l.id, l.orderedQuantity, l.receivedQuantity, l.unitCost, l.batchNumber, l.expiryDate,
                  p.sku, p.scheduleClass, p.costPrice, p.officialPrice, p.countryCode
             FROM purchase_order_lines l
             JOIN products p ON p.id=l.productId
            WHERE l.purchaseOrderId=? AND l.productId=?
              AND p.organizationId=? AND p.jurisdictionId=? AND p.active=1
            LIMIT 1 FOR UPDATE`,
          [input.purchaseOrderId, r.productId, input.organizationId, input.jurisdictionId],
        );
        const line = (lineRows as Array<Record<string, unknown>>)[0];
        if (!line) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `المنتج ${r.productId} ليس ضمن أمر الشراء أو خارج النطاق.` });
        }
        const remaining = Number(line.orderedQuantity) - Number(line.receivedQuantity);
        if (r.qty > remaining + 1e-9) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: `الكمية المستلمة تتجاوز المتبقي (${remaining}) للمنتج ${r.productId}.` });
        }
        const batchNo = r.batchNo ?? (line.batchNumber ? String(line.batchNumber) : "");
        const expiryRaw = r.expiryDate ?? (line.expiryDate ? new Date(line.expiryDate as string).toISOString().slice(0, 10) : "");
        if (!batchNo || !expiryRaw) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "رقم التشغيلة وتاريخ الانتهاء مطلوبان لاستلام الصيدلية." });
        }
        const expired = new Date(`${expiryRaw}T23:59:59`).getTime() < Date.now();
        if (expired && !input.allowExpiredQuarantine) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "لا يمكن استلام تشغيلة منتهية إلا كحجر صحي صريح." });
        }
        prepared.push({
          productId: r.productId,
          itemCode: r.itemCode || String(line.sku),
          qty: r.qty,
          batchNo,
          expiryDate: expiryRaw,
          locationCode: r.locationCode ?? null,
          purchaseOrderLineId: Number(line.id),
          unitCost: Number(line.unitCost),
          scheduleClass: String(line.scheduleClass ?? "otc"),
          oldCostPrice: line.costPrice === null ? null : String(line.costPrice),
          officialPrice: String(line.officialPrice),
          countryCode: line.countryCode ? String(line.countryCode) : null,
          expired,
        });
      }

      const grNum = "GR-" + Date.now().toString(36).toUpperCase();
      const idem = `purchasing:${input.organizationId}:${input.branchId}:${input.purchaseOrderId}:${Date.now().toString(36)}`;
      const [grIns] = await connection.query(
        "INSERT INTO goods_receipts (organizationId,branchId,jurisdictionId,purchaseOrderId,receiptNumber,idempotencyKey,status,receivedByUserId,postedAt) VALUES (?,?,?,?,?,?, 'posted',?,NOW())",
        [input.organizationId, input.branchId, input.jurisdictionId, input.purchaseOrderId, grNum, idem, ctx.user?.id ?? 0],
      );
      const grId = Number((grIns as { insertId: number }).insertId);

      for (const r of prepared) {
        await connection.query(
          "INSERT INTO goods_receipt_lines (goodsReceiptId,purchaseOrderLineId,productId,batchNumber,expiryDate,quantity,unitCost) VALUES (?,?,?,?,?,?,?)",
          [grId, r.purchaseOrderLineId, r.productId, r.batchNo, r.expiryDate, r.qty, r.unitCost],
        );
        await connection.query(
          "UPDATE purchase_order_lines SET receivedQuantity=receivedQuantity+? WHERE id=?",
          [r.qty, r.purchaseOrderLineId],
        );

        const [batchRows] = await connection.query(
          `SELECT id, quantityOnHand FROM inventory_batches
            WHERE organizationId=? AND branchId=? AND jurisdictionId=? AND productId=?
              AND batchNumber=? AND DATE(expiryDate)=?
            LIMIT 1 FOR UPDATE`,
          [input.organizationId, input.branchId, input.jurisdictionId, r.productId, r.batchNo, r.expiryDate],
        );
        const existingBatch = (batchRows as Array<{ id: number; quantityOnHand: string }>)[0];
        const quantityBefore = existingBatch ? Number(existingBatch.quantityOnHand) : 0;
        const quantityAfter = quantityBefore + r.qty;
        let batchId: number;
        if (existingBatch) {
          batchId = existingBatch.id;
          await connection.query(
            `UPDATE inventory_batches
                SET quantityOnHand=?, status=?, locationCode=COALESCE(?,locationCode),
                    supplierId=?, unitCost=?, receivedAt=NOW()
              WHERE id=?`,
            [quantityAfter, r.expired ? "quarantined" : "available", r.locationCode, po.supplierId, r.unitCost, batchId],
          );
        } else {
          const [batchIns] = await connection.query(
            `INSERT INTO inventory_batches
               (jurisdictionId,organizationId,branchId,productId,batchNumber,expiryDate,quantityOnHand,
                reorderPoint,status,locationCode,supplierId,unitCost,reservedQuantity,serialTracking,receivedAt)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,0,NOW())`,
            [input.jurisdictionId, input.organizationId, input.branchId, r.productId, r.batchNo,
             r.expiryDate, r.qty, 0, r.expired ? "quarantined" : "available", r.locationCode,
             po.supplierId, r.unitCost],
          );
          batchId = Number((batchIns as { insertId: number }).insertId);
        }

        await connection.query(
          `INSERT INTO pharmacy_stock_movements
             (organizationId,branchId,jurisdictionId,productId,batchId,movementType,quantityDelta,
              quantityBefore,quantityAfter,unitCost,sourceType,sourceId,reason,idempotencyKey,createdByUserId)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [input.organizationId, input.branchId, input.jurisdictionId, r.productId, batchId,
           r.expired ? "quarantine" : "receipt", r.qty, quantityBefore, quantityAfter, r.unitCost,
           "goods_receipt", String(grId), r.expired ? "استلام منتهي إلى الحجر" : "استلام مشتريات",
           `${idem}:${r.purchaseOrderLineId}:${batchId}`, ctx.user?.id ?? 0],
        );
        // Legacy warehouse subledger kept in sync for SupplyHub warehouse views.
        await connection.query(
          "INSERT INTO stock_movements (organizationId,branchId,warehouseId,itemCode,batchNo,expiryDate,qty,direction,reason,refType,refId,movedByUserId) VALUES (?,?,?,?,?,?,?,'in','استلام مشتريات','purchase_order',?,?)",
          [input.organizationId, input.branchId, input.warehouseId, r.itemCode, r.batchNo, r.expiryDate, Math.round(r.qty), input.purchaseOrderId, ctx.user?.id ?? 0],
        );

        if (["controlled", "narcotic"].includes(r.scheduleClass) && !r.expired) {
          const [balanceRows] = await connection.query(
            `SELECT balanceAfter FROM controlled_register_entries
              WHERE organizationId=? AND branchId=? AND productId=?
              ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [input.organizationId, input.branchId, r.productId],
          );
          const previous = Number((balanceRows as Array<{ balanceAfter: string }>)[0]?.balanceAfter ?? 0);
          await connection.query(
            `INSERT INTO controlled_register_entries
               (organizationId,branchId,productId,batchId,entryType,quantityDelta,balanceAfter,
                sourceType,sourceId,reason,idempotencyKey,createdByUserId)
             VALUES (?,?,?,?, 'receipt',?,?,?,?,?,?,?)`,
            [input.organizationId, input.branchId, r.productId, batchId, r.qty, previous + r.qty,
             "goods_receipt", String(grId), "استلام مراقبة من أمر شراء",
             `${idem}:controlled:${r.purchaseOrderLineId}`, ctx.user?.id ?? 0],
          );
        }

        if (r.oldCostPrice === null || Math.abs(Number(r.oldCostPrice) - r.unitCost) > 1e-9) {
          await connection.query("UPDATE products SET costPrice=? WHERE id=?", [r.unitCost, r.productId]);
          await connection.query(
            `INSERT INTO pharmacy_price_history
               (organizationId,branchId,productId,countryCode,currencyCode,oldCostPrice,newCostPrice,
                oldSellingPrice,newSellingPrice,reason,sourceReference,createdByUserId)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            [input.organizationId, input.branchId, r.productId, r.countryCode, po.currencyCode,
             r.oldCostPrice, r.unitCost, r.officialPrice, r.officialPrice,
             "تحديث تكلفة من استلام مشتريات", `goods_receipt:${grId}`, ctx.user?.id ?? 0],
          );
        }
      }

      const [chk] = await connection.query(
        "SELECT SUM(orderedQuantity) o, SUM(receivedQuantity) r FROM purchase_order_lines WHERE purchaseOrderId=?",
        [input.purchaseOrderId],
      );
      const t = (chk as Array<{ o: number; r: number }>)[0];
      const done = Number(t.r) >= Number(t.o);
      await connection.query("UPDATE purchase_orders SET status=? WHERE id=?", [done ? "received" : "partially_received", input.purchaseOrderId]);
      await connection.commit();
      return { goodsReceiptId: grId, status: done ? "received" as const : "partially_received" as const };
    } catch (error) {
      await connection.rollback();
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "تعذر استلام أمر الشراء." });
    } finally {
      connection.release();
    }
  }),

  listPurchaseOrders: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [rows] = await pool.query(
      `SELECT p.id, p.orderNumber, p.status, p.totalAmount, p.currencyCode, p.createdAt, s.name supplier
       FROM purchase_orders p JOIN suppliers s ON s.id=p.supplierId
       WHERE p.organizationId=? ORDER BY p.id DESC LIMIT 100`, [input.organizationId]);
    return { orders: rows as Array<{ id: number; orderNumber: string; status: string; totalAmount: string; currencyCode: string; supplier: string }> };
  }),
});
