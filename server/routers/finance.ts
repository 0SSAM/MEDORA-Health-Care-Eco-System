import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { router, protectedProcedure } from "../_core/trpc";
import { getDb } from "../db";
import { getRawPool } from "../channels/db";
import {
  balanceLedgerEntries,
  generalLedgerAccounts,
  generalLedgerEntries,
  legacyLedgerMigrations,
} from "../../drizzle/schema";
import {
  ledgerDiscrepancies,
  summarizeLedgerTotals,
} from "../domain/ledger-reconciliation";
import {
  planLegacyJournalMigration,
  planLegacyPaymentMigration,
  plannedMigrationBalanced,
  type PlannedMigration,
} from "../domain/legacy-ledger-migration";

/**
 * Finance hub API (P1 ledger consolidation).
 *
 * System of record is the ERP general ledger
 * (general_ledger_accounts / general_ledger_entries) — the same GL that
 * POS/unified dispensing and erp.accounting post to. This router no
 * longer writes its separate raw-SQL chart_of_accounts/journal_* tables;
 * those legacy tables plus the payments cash book and the party
 * balance subledger are surfaced read-only via `reconciliation`.
 */

const scope = z.object({
  organizationId: z.number().int().positive(),
  branchId: z.number().int().positive(),
  jurisdictionId: z.number().int().nonnegative(),
});
type Scope = z.infer<typeof scope>;

function assertScope(
  ctx: {
    user: { id: number; role: string };
    internalSession: {
      session: { organizationId: number; branchId: number; jurisdictionId: number };
    } | null;
  },
  input: Scope,
) {
  const s = ctx.internalSession?.session;
  if (
    !s ||
    s.organizationId !== input.organizationId ||
    s.branchId !== input.branchId ||
    s.jurisdictionId !== input.jurisdictionId
  ) {
    throw new TRPCError({ code: "FORBIDDEN", message: "نطاق الجلسة لا يطابق." });
  }
  if (!["admin", "manager"].includes(ctx.user.role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Finance access requires admin or manager role.",
    });
  }
}

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

type Db = Awaited<ReturnType<typeof dbOrThrow>>;

function accountScope(input: Scope) {
  return and(
    eq(generalLedgerAccounts.organizationId, input.organizationId),
    eq(generalLedgerAccounts.active, 1),
    or(
      eq(generalLedgerAccounts.branchId, input.branchId),
      isNull(generalLedgerAccounts.branchId),
    ),
  );
}

function entryScope(input: Scope) {
  return and(
    eq(generalLedgerEntries.organizationId, input.organizationId),
    or(
      eq(generalLedgerEntries.branchId, input.branchId),
      isNull(generalLedgerEntries.branchId),
    ),
  );
}

async function cashTotals(db: Db, input: Scope) {
  const cashAccounts = await db
    .select({ id: generalLedgerAccounts.id })
    .from(generalLedgerAccounts)
    .where(and(accountScope(input), eq(generalLedgerAccounts.code, "1010")));
  if (!cashAccounts.length) return { inflow: 0, outflow: 0, net: 0 };
  const [totals] = await db
    .select({
      debit: sql<string>`COALESCE(SUM(${generalLedgerEntries.debitAmount}), 0)`,
      credit: sql<string>`COALESCE(SUM(${generalLedgerEntries.creditAmount}), 0)`,
    })
    .from(generalLedgerEntries)
    .where(
      and(
        entryScope(input),
        inArray(
          generalLedgerEntries.accountId,
          cashAccounts.map(account => account.id),
        ),
      ),
    );
  const inflow = Number(totals?.debit ?? 0);
  const outflow = Number(totals?.credit ?? 0);
  return { inflow, outflow, net: Math.round((inflow - outflow) * 100) / 100 };
}

async function findOrCreateAccount(
  db: Db,
  input: Scope,
  account: {
    code: string;
    nameAr: string;
    nameEn: string;
    accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
    normalBalance: "debit" | "credit";
  },
) {
  const existing = (
    await db
      .select()
      .from(generalLedgerAccounts)
      .where(
        and(
          eq(generalLedgerAccounts.organizationId, input.organizationId),
          eq(generalLedgerAccounts.branchId, input.branchId),
          eq(generalLedgerAccounts.code, account.code),
        ),
      )
      .limit(1)
  )[0];
  if (existing) return existing;
  const inserted = await db.insert(generalLedgerAccounts).values({
    organizationId: input.organizationId,
    branchId: input.branchId,
    code: account.code,
    nameAr: account.nameAr,
    nameEn: account.nameEn,
    accountType: account.accountType,
    normalBalance: account.normalBalance,
    level: 0,
    isPostingAllowed: 1,
    active: 1,
  });
  return { id: Number(inserted[0].insertId) };
}

const line = z
  .object({
    accountCode: z.string().trim().min(1).max(64),
    debit: z.number().finite().min(0).default(0),
    credit: z.number().finite().min(0).default(0),
  })
  .refine(value => value.debit > 0 !== value.credit > 0, {
    message: "يجب أن يحتوي السطر على مدين أو دائن فقط، وليس كليهما أو لا شيء.",
  });

export const financeRouter = router({
  chartOfAccounts: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const db = await dbOrThrow();
    const rows = await db
      .select({
        id: generalLedgerAccounts.id,
        code: generalLedgerAccounts.code,
        nameAr: generalLedgerAccounts.nameAr,
        type: generalLedgerAccounts.accountType,
        branchId: generalLedgerAccounts.branchId,
        isPostingAllowed: generalLedgerAccounts.isPostingAllowed,
      })
      .from(generalLedgerAccounts)
      .where(accountScope(input))
      .orderBy(generalLedgerAccounts.code);
    return { accounts: rows, systemOfRecord: "general_ledger" as const };
  }),

  postJournal: protectedProcedure
    .input(scope.extend({ memo: z.string().max(255).optional(), lines: z.array(line).min(2).max(500) }))
    .mutation(async ({ ctx, input }) => {
      assertScope(ctx, input);
      const sumD = input.lines.reduce((a, l) => a + l.debit, 0);
      const sumC = input.lines.reduce((a, l) => a + l.credit, 0);
      if (!Number.isFinite(sumD) || !Number.isFinite(sumC) || Math.abs(sumD - sumC) > 0.005) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `القيد غير متوازن: مدين ${sumD} ≠ دائن ${sumC}` });
      }
      if (sumD <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "قيد فارغ." });
      const db = await dbOrThrow();
      const codes = [...new Set(input.lines.map(l => l.accountCode))];
      const accounts = await db.select().from(generalLedgerAccounts)
        .where(and(accountScope(input), inArray(generalLedgerAccounts.code, codes)));
      const byCode = new Map<string, (typeof accounts)[number]>();
      for (const account of accounts) {
        const current = byCode.get(account.code);
        if (!current || (current.branchId === null && account.branchId === input.branchId)) {
          byCode.set(account.code, account);
        }
      }
      for (const l of input.lines) {
        const account = byCode.get(l.accountCode);
        if (!account || account.isPostingAllowed !== 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `حساب غير موجود أو غير قابل للترحيل في دفتر الأستاذ العام: ${l.accountCode}` });
        }
      }
      const entryGroupId = `finance-journal:${Date.now()}:${ctx.user.id}`;
      await db.transaction(async tx => {
        await tx.insert(generalLedgerEntries).values(
          input.lines.map(l => ({
            organizationId: input.organizationId,
            branchId: input.branchId,
            accountId: byCode.get(l.accountCode)!.id,
            entryGroupId,
            debitAmount: l.debit.toFixed(2),
            creditAmount: l.credit.toFixed(2),
            sourceType: "manual_journal",
            sourceId: entryGroupId.slice(0, 80),
            createdByUserId: ctx.user.id,
          })),
        );
      });
      return { journalEntryId: entryGroupId, posted: true, total: Math.round(sumD * 100) / 100, systemOfRecord: "general_ledger" as const };
    }),

  trialBalance: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const db = await dbOrThrow();
    const accounts = await db.select().from(generalLedgerAccounts)
      .where(accountScope(input)).orderBy(generalLedgerAccounts.code);
    const entries = await db
      .select({
        accountId: generalLedgerEntries.accountId,
        debit: sql<string>`COALESCE(SUM(${generalLedgerEntries.debitAmount}), 0)`,
        credit: sql<string>`COALESCE(SUM(${generalLedgerEntries.creditAmount}), 0)`,
      })
      .from(generalLedgerEntries).where(entryScope(input))
      .groupBy(generalLedgerEntries.accountId);
    const totals = new Map(entries.map(row => [row.accountId, row]));
    const rows = accounts.map(account => {
      const debit = Number(totals.get(account.id)?.debit ?? 0);
      const credit = Number(totals.get(account.id)?.credit ?? 0);
      return { code: account.code, nameAr: account.nameAr, type: account.accountType, debit, credit, balance: Math.round((debit - credit) * 100) / 100 };
    });
    return { rows, systemOfRecord: "general_ledger" as const };
  }),

  recordPayment: protectedProcedure
    .input(scope.extend({
      direction: z.enum(["in", "out"]),
      method: z.enum(["cash", "card", "transfer", "wallet"]).default("cash"),
      amount: z.number().finite().positive(),
      refType: z.string().max(40).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      assertScope(ctx, input);
      const db = await dbOrThrow();
      const cash = await findOrCreateAccount(db, input, {
        code: "1010", nameAr: "النقدية بالصيدلية", nameEn: "Pharmacy cash",
        accountType: "asset", normalBalance: "debit",
      });
      const clearing = await findOrCreateAccount(db, input, {
        code: "1990", nameAr: "حساب تسوية المدفوعات", nameEn: "Payments clearing",
        accountType: "liability", normalBalance: "credit",
      });
      const entryGroupId = `finance-payment:${Date.now()}:${ctx.user.id}`;
      const amount = input.amount.toFixed(2);
      // Cash book row (legacy payments table) + balanced GL journal against
      // the payments-clearing account, so cash position and GL agree.
      const pool = getRawPool();
      const [ins] = await pool.query(
        "INSERT INTO payments (organizationId,branchId,direction,method,amount,refType,createdByUserId) VALUES (?,?,?,?,?,?,?)",
        [input.organizationId, input.branchId, input.direction, input.method, input.amount, input.refType ?? null, ctx.user.id],
      );
      await db.insert(generalLedgerEntries).values([
        {
          organizationId: input.organizationId, branchId: input.branchId, accountId: cash.id, entryGroupId,
          debitAmount: input.direction === "in" ? amount : "0.00",
          creditAmount: input.direction === "in" ? "0.00" : amount,
          sourceType: "finance_payment", sourceId: entryGroupId.slice(0, 80), createdByUserId: ctx.user.id,
        },
        {
          organizationId: input.organizationId, branchId: input.branchId, accountId: clearing.id, entryGroupId,
          debitAmount: input.direction === "in" ? "0.00" : amount,
          creditAmount: input.direction === "in" ? amount : "0.00",
          sourceType: "finance_payment", sourceId: entryGroupId.slice(0, 80), createdByUserId: ctx.user.id,
        },
      ]);
      const paymentId = Number((ins as { insertId: number }).insertId);
      // Marker: this payment already posted to the GL, so the legacy
      // migration must never post it again.
      await db.insert(legacyLedgerMigrations).values({
        organizationId: input.organizationId, branchId: input.branchId,
        sourceType: "legacy_payment", sourceId: String(paymentId), entryGroupId,
        debitTotal: amount, creditTotal: amount, migratedByUserId: ctx.user.id,
      }).onDuplicateKeyUpdate({ set: { sourceId: sql`sourceId` } });
      return { paymentId, recorded: true, entryGroupId, systemOfRecord: "general_ledger" as const };
    }),

  cashPosition: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const db = await dbOrThrow();
    const totals = await cashTotals(db, input);
    return { ...totals, systemOfRecord: "general_ledger" as const, accountCode: "1010" };
  }),


  /**
   * Migrate legacy ledger rows into the GL (admin/manager, session scope).
   * Idempotent: legacy_ledger_migrations unique (org, sourceType,
   * sourceId) + marker and GL rows written in one transaction per source
   * record, so re-running posts nothing twice. Legacy journal entries
   * (posted only) keep their account codes; unbalanced legacy entries
   * are skipped and reported, never force-balanced.
   *
   * Payments: only migrated when `paymentsBefore` is supplied. Payments
   * recorded through recordPayment already post GL + a marker and are
   * always excluded; historical cash-book rows from before GL posting
   * have no marker, so the admin confirms the cutoff date (before GL
   * payment posting began) to avoid double-posting. Migrated payments
   * post cash 1010 vs clearing 1990; the 1990 leg stays unallocated
   * until finance allocates it with a manual journal (see HANDOVER).
   */
  migrateLegacyLedger: protectedProcedure
    .input(scope.extend({
      paymentsBefore: z.date().optional(),
      dryRun: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      assertScope(ctx, input);
      const db = await dbOrThrow();
      const pool = getRawPool();

      const markers = await db.select({
        sourceType: legacyLedgerMigrations.sourceType,
        sourceId: legacyLedgerMigrations.sourceId,
      }).from(legacyLedgerMigrations)
        .where(eq(legacyLedgerMigrations.organizationId, input.organizationId));
      const alreadyMigrated = new Set(markers.map(m => `${m.sourceType}:${m.sourceId}`));
      // Extra guard: GL rows already carrying a legacy source id.
      const glLegacy = await db.select({ sourceType: generalLedgerEntries.sourceType, sourceId: generalLedgerEntries.sourceId })
        .from(generalLedgerEntries)
        .where(and(
          eq(generalLedgerEntries.organizationId, input.organizationId),
          inArray(generalLedgerEntries.sourceType, ["legacy_journal_migration", "legacy_payment_migration"]),
        ));
      for (const row of glLegacy) {
        alreadyMigrated.add(`${row.sourceType === "legacy_journal_migration" ? "legacy_journal" : "legacy_payment"}:${row.sourceId}`);
      }

      let journalPlan = { planned: [] as PlannedMigration[], skippedUnbalanced: [] as number[], skippedAlreadyMigrated: 0 };
      let legacyTablesAvailable = true;
      try {
        const [entryRows] = await pool.query(
          `SELECT e.id, e.branchId FROM journal_entries e
            WHERE e.organizationId = ? AND e.branchId = ? AND e.status = 'posted' ORDER BY e.id`,
          [input.organizationId, input.branchId],
        );
        const entries = entryRows as Array<{ id: number; branchId: number }>;
        if (entries.length) {
          const [lineRows] = await pool.query(
            `SELECT l.journalEntryId, l.debit, l.credit, a.code, a.nameAr, a.type
               FROM journal_lines l
               JOIN journal_entries e ON e.id = l.journalEntryId
               JOIN chart_of_accounts a ON a.id = l.accountId
              WHERE e.organizationId = ? AND e.branchId = ? AND e.status = 'posted'`,
            [input.organizationId, input.branchId],
          );
          const byEntry = new Map<number, Array<{ accountCode: string; accountNameAr: string; accountType: PlannedMigration["lines"][number]["accountType"]; debit: number; credit: number }>>();
          for (const line of lineRows as Array<{ journalEntryId: number; debit: string; credit: string; code: string; nameAr: string; type: PlannedMigration["lines"][number]["accountType"] }>) {
            const list = byEntry.get(Number(line.journalEntryId)) ?? [];
            list.push({ accountCode: line.code, accountNameAr: line.nameAr, accountType: line.type, debit: Number(line.debit), credit: Number(line.credit) });
            byEntry.set(Number(line.journalEntryId), list);
          }
          journalPlan = planLegacyJournalMigration(
            entries.map(e => ({ id: Number(e.id), branchId: Number(e.branchId), lines: byEntry.get(Number(e.id)) ?? [] })),
            alreadyMigrated,
          );
        }
      } catch {
        legacyTablesAvailable = false;
      }

      let paymentPlan = { planned: [] as PlannedMigration[], skippedAlreadyMigrated: 0 };
      if (input.paymentsBefore && legacyTablesAvailable) {
        const [paymentRows] = await pool.query(
          `SELECT id, branchId, direction, amount FROM payments
            WHERE organizationId = ? AND branchId = ? AND paidAt < ? ORDER BY id`,
          [input.organizationId, input.branchId, input.paymentsBefore],
        );
        paymentPlan = planLegacyPaymentMigration(
          (paymentRows as Array<{ id: number; branchId: number; direction: "in" | "out"; amount: string }>)
            .map(row => ({ id: Number(row.id), branchId: Number(row.branchId), direction: row.direction, amount: Number(row.amount) })),
          alreadyMigrated,
        );
      }

      const planned = [...journalPlan.planned, ...paymentPlan.planned];
      if (!plannedMigrationBalanced(planned)) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Migration plan is unbalanced; nothing was posted" });
      }
      if (input.dryRun) {
        return {
          dryRun: true, legacyTablesAvailable,
          journalToMigrate: journalPlan.planned.length,
          paymentsToMigrate: paymentPlan.planned.length,
          skippedUnbalancedJournalIds: journalPlan.skippedUnbalanced,
          skippedAlreadyMigrated: journalPlan.skippedAlreadyMigrated + paymentPlan.skippedAlreadyMigrated,
          debitTotal: Math.round(planned.reduce((sum, p) => sum + p.debitTotal, 0) * 100) / 100,
        };
      }

      let migratedJournal = 0;
      let migratedPayments = 0;
      for (const item of planned) {
        await db.transaction(async tx => {
          const accountIds = new Map<string, number>();
          for (const line of item.lines) {
            if (!accountIds.has(line.accountCode)) {
              const account = await findOrCreateAccount(tx as unknown as Db, input, {
                code: line.accountCode, nameAr: line.accountNameAr, nameEn: line.accountCode,
                accountType: line.accountType,
                normalBalance: ["asset", "expense"].includes(line.accountType) ? "debit" : "credit",
              });
              accountIds.set(line.accountCode, account.id);
            }
          }
          // Marker first: unique key arbitrates concurrent migration runs.
          await tx.insert(legacyLedgerMigrations).values({
            organizationId: input.organizationId, branchId: item.branchId,
            sourceType: item.sourceType, sourceId: item.sourceId,
            entryGroupId: item.entryGroupId,
            debitTotal: item.debitTotal.toFixed(2), creditTotal: item.creditTotal.toFixed(2),
            migratedByUserId: ctx.user.id,
          });
          await tx.insert(generalLedgerEntries).values(item.lines.map(line => ({
            organizationId: input.organizationId, branchId: item.branchId,
            accountId: accountIds.get(line.accountCode)!,
            entryGroupId: item.entryGroupId,
            debitAmount: line.debit.toFixed(2), creditAmount: line.credit.toFixed(2),
            sourceType: item.sourceType === "legacy_journal" ? "legacy_journal_migration" : "legacy_payment_migration",
            sourceId: item.sourceId, createdByUserId: ctx.user.id,
          })));
        });
        if (item.sourceType === "legacy_journal") migratedJournal++; else migratedPayments++;
      }
      return {
        dryRun: false, legacyTablesAvailable, migratedJournal, migratedPayments,
        skippedUnbalancedJournalIds: journalPlan.skippedUnbalanced,
        skippedAlreadyMigrated: journalPlan.skippedAlreadyMigrated + paymentPlan.skippedAlreadyMigrated,
        debitTotal: Math.round(planned.reduce((sum, p) => sum + p.debitTotal, 0) * 100) / 100,
        systemOfRecord: "general_ledger" as const,
      };
    }),

  reconciliation: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    assertScope(ctx, input);
    const db = await dbOrThrow();
    const glRows = await db
      .select({ debit: generalLedgerEntries.debitAmount, credit: generalLedgerEntries.creditAmount })
      .from(generalLedgerEntries).where(entryScope(input));
    const gl = summarizeLedgerTotals(glRows);
    const cash = await cashTotals(db, input);

    let legacyJournal: ReturnType<typeof summarizeLedgerTotals> | null = null;
    let payments = { inflow: 0, outflow: 0, net: 0 };
    try {
      const pool = getRawPool();
      const [legacyRows] = await pool.query(
        `SELECT COALESCE(SUM(l.debit),0) debit, COALESCE(SUM(l.credit),0) credit, COUNT(*) entries
           FROM journal_lines l JOIN journal_entries e ON e.id = l.journalEntryId
          WHERE e.organizationId = ? AND e.status = 'posted'`,
        [input.organizationId],
      );
      const legacy = (legacyRows as Array<{ debit: string; credit: string; entries: number }>)[0];
      legacyJournal = {
        ...summarizeLedgerTotals([{ debit: Number(legacy?.debit ?? 0), credit: Number(legacy?.credit ?? 0) }]),
        entries: Number(legacy?.entries ?? 0),
      };
      const [paymentRows] = await pool.query(
        "SELECT direction, COALESCE(SUM(amount),0) total FROM payments WHERE organizationId=? AND branchId=? GROUP BY direction",
        [input.organizationId, input.branchId],
      );
      const byDirection = new Map(
        (paymentRows as Array<{ direction: string; total: string }>).map(row => [row.direction, Number(row.total)]),
      );
      payments = {
        inflow: byDirection.get("in") ?? 0,
        outflow: byDirection.get("out") ?? 0,
        net: Math.round(((byDirection.get("in") ?? 0) - (byDirection.get("out") ?? 0)) * 100) / 100,
      };
    } catch {
      legacyJournal = null;
    }

    const subledgerRows = await db
      .select({
        direction: balanceLedgerEntries.direction,
        amount: balanceLedgerEntries.amount,
        approvalStatus: balanceLedgerEntries.approvalStatus,
      })
      .from(balanceLedgerEntries)
      .where(and(
        eq(balanceLedgerEntries.organizationId, input.organizationId),
        eq(balanceLedgerEntries.branchId, input.branchId),
      ));
    const approved = subledgerRows.filter(row => row.approvalStatus === "approved");
    const balanceSubledger = {
      approvedDebit: approved.filter(row => row.direction === "debit").reduce((sum, row) => sum + Number(row.amount), 0),
      approvedCredit: approved.filter(row => row.direction === "credit").reduce((sum, row) => sum + Number(row.amount), 0),
      pendingCount: subledgerRows.filter(row => row.approvalStatus === "pending").length,
      entries: subledgerRows.length,
    };

    const migrationRows = await db.select({
      sourceType: legacyLedgerMigrations.sourceType,
      debitTotal: legacyLedgerMigrations.debitTotal,
    }).from(legacyLedgerMigrations).where(and(
      eq(legacyLedgerMigrations.organizationId, input.organizationId),
      eq(legacyLedgerMigrations.branchId, input.branchId),
    ));
    const migrated = {
      journalEntries: migrationRows.filter(r => r.sourceType === "legacy_journal").length,
      journalDebit: Math.round(migrationRows.filter(r => r.sourceType === "legacy_journal").reduce((sum, r) => sum + Number(r.debitTotal), 0) * 100) / 100,
      payments: migrationRows.filter(r => r.sourceType === "legacy_payment").length,
      paymentsDebit: Math.round(migrationRows.filter(r => r.sourceType === "legacy_payment").reduce((sum, r) => sum + Number(r.debitTotal), 0) * 100) / 100,
    };
    const clearingAccounts = await db.select({ id: generalLedgerAccounts.id }).from(generalLedgerAccounts)
      .where(and(accountScope(input), eq(generalLedgerAccounts.code, "1990")));
    let clearing1990Balance = 0;
    if (clearingAccounts.length) {
      const [totals] = await db.select({
        debit: sql<string>`COALESCE(SUM(${generalLedgerEntries.debitAmount}), 0)`,
        credit: sql<string>`COALESCE(SUM(${generalLedgerEntries.creditAmount}), 0)`,
      }).from(generalLedgerEntries).where(and(
        entryScope(input),
        inArray(generalLedgerEntries.accountId, clearingAccounts.map(a => a.id)),
      ));
      clearing1990Balance = Math.round((Number(totals?.debit ?? 0) - Number(totals?.credit ?? 0)) * 100) / 100;
    }

    return {
      systemOfRecord: "general_ledger" as const,
      gl,
      legacyJournal,
      payments,
      glCashBalance: cash.net,
      balanceSubledger,
      migrated,
      clearing1990Balance,
      discrepancies: ledgerDiscrepancies({
        gl,
        legacyJournal,
        paymentsNet: payments.net,
        glCashBalance: cash.net,
        migratedLegacyJournalDebit: migrated.journalDebit,
        clearing1990Balance,
      }),
    };
  }),
});
