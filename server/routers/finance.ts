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

const line = z.object({
  accountCode: z.string().trim().min(1).max(64),
  debit: z.number().finite().min(0).default(0),
  credit: z.number().finite().min(0).default(0),
}).refine((value) => (value.debit > 0) !== (value.credit > 0), {
  message: "يجب أن يحتوي السطر على مدين أو دائن فقط، وليس كليهما أو لا شيء.",
});

export const financeRouter = router({
  chartOfAccounts: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [rows] = await pool.query("SELECT id, code, nameAr, type, active FROM chart_of_accounts WHERE organizationId=? AND active=1 ORDER BY code", [input.organizationId]);
    return { accounts: rows as Array<{ id: number; code: string; nameAr: string; type: string }> };
  }),

  postJournal: protectedProcedure.input(scope.extend({
    memo: z.string().max(255).optional(),
    lines: z.array(line).min(2).max(500),
  })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);

    const sumD = input.lines.reduce((a, l) => a + l.debit, 0);
    const sumC = input.lines.reduce((a, l) => a + l.credit, 0);
    if (!Number.isFinite(sumD) || !Number.isFinite(sumC) || Math.abs(sumD - sumC) > 0.005) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `القيد غير متوازن: مدين ${sumD} ≠ دائن ${sumC}` });
    }
    if (sumD <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "قيد فارغ." });

    const pool = getRawPool();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const [accRows] = await connection.query(
        "SELECT id, code FROM chart_of_accounts WHERE organizationId=? AND active=1 AND code IN (?) FOR UPDATE",
        [input.organizationId, input.lines.map((l) => l.accountCode)],
      );
      const map = new Map((accRows as Array<{ id: number; code: string }>).map((r) => [r.code, r.id]));
      for (const l of input.lines) {
        if (!map.has(l.accountCode)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `حساب غير موجود أو غير نشط: ${l.accountCode}` });
        }
      }

      const [ins] = await connection.query(
        "INSERT INTO journal_entries (organizationId,branchId,entryDate,memo,status,createdByUserId) VALUES (?,?,CURDATE(),?,'posted',?)",
        [input.organizationId, input.branchId, input.memo ?? null, ctx.user.id],
      );
      const jeId = Number((ins as { insertId: number }).insertId);

      for (const l of input.lines) {
        await connection.query(
          "INSERT INTO journal_lines (journalEntryId,accountId,debit,credit) VALUES (?,?,?,?)",
          [jeId, map.get(l.accountCode), l.debit, l.credit],
        );
      }

      await connection.commit();
      return { journalEntryId: jeId, posted: true, total: sumD };
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // Preserve the original posting error; connection cleanup still runs below.
      }
      throw error;
    } finally {
      connection.release();
    }
  }),

  trialBalance: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [rows] = await pool.query(
      `SELECT a.code, a.nameAr, a.type,
              COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit ELSE 0 END),0) debit,
              COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit ELSE 0 END),0) credit
       FROM chart_of_accounts a
       LEFT JOIN journal_lines l ON l.accountId=a.id
       LEFT JOIN journal_entries e
         ON e.id=l.journalEntryId
        AND e.organizationId=a.organizationId
        AND e.status='posted'
       WHERE a.organizationId=?
       GROUP BY a.id, a.code, a.nameAr, a.type
       ORDER BY a.code`,
      [input.organizationId],
    );
    const list = rows as Array<{ code: string; nameAr: string; type: string; debit: string; credit: string }>;
    return { rows: list.map((r) => ({ ...r, debit: Number(r.debit), credit: Number(r.credit), balance: Number(r.debit) - Number(r.credit) })) };
  }),

  recordPayment: protectedProcedure.input(scope.extend({
    direction: z.enum(["in", "out"]),
    method: z.enum(["cash", "card", "transfer", "wallet"]).default("cash"),
    amount: z.number().finite().positive(),
    refType: z.string().max(40).optional(),
  })).mutation(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [ins] = await pool.query("INSERT INTO payments (organizationId,branchId,direction,method,amount,refType,createdByUserId) VALUES (?,?,?,?,?,?,?)", [input.organizationId, input.branchId, input.direction, input.method, input.amount, input.refType ?? null, ctx.user.id]);
    return { paymentId: Number((ins as { insertId: number }).insertId), recorded: true };
  }),

  cashPosition: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const pool = getRawPool();
    const [rows] = await pool.query("SELECT direction, COALESCE(SUM(amount),0) total FROM payments WHERE organizationId=? GROUP BY direction", [input.organizationId]);
    const m = new Map((rows as Array<{ direction: string; total: string }>).map((r) => [r.direction, Number(r.total)]));
    const inflow = m.get("in") ?? 0, outflow = m.get("out") ?? 0;
    return { inflow, outflow, net: inflow - outflow };
  }),
});
