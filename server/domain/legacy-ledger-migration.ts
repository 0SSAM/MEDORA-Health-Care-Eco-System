/**
 * Legacy ledger -> GL migration planning (pure, unit-tested).
 *
 * Sources migrated into the ERP general ledger
 * (general_ledger_accounts / general_ledger_entries, the system of
 * record):
 *  1. Legacy journal: journal_entries (status='posted') + journal_lines
 *     joined to chart_of_accounts for the account code/name/type. Each
 *     legacy entry becomes one balanced GL entry group, preserving the
 *     original debit/credit per account code. Unbalanced legacy entries
 *     are skipped and reported, never force-balanced.
 *  2. Payments cash book rows that predate GL posting: each payment
 *     becomes cash (1010) vs payments clearing (1990), exactly like
 *     finance.recordPayment posts today. Payments already represented
 *     in the GL are NOT re-migrated: recordPayment writes a marker row
 *     for every payment it posts, and historical cash-book rows are
 *     only migrated before an admin-confirmed cutoff date (before GL
 *     payment posting began), so nothing is double-posted.
 *
 * Clearing 1990 allocation: migrated payments keep their 1990 clearing
 * leg (the offsetting revenue/expense allocation is unknown for legacy
 * cash rows). The 1990 balance therefore equals the unallocated legacy
 * cash position; finance allocates it with a manual journal
 * (Dr 1990 / Cr revenue or Dr expense / Cr 1990) once the source is
 * identified. This is documented in HANDOVER and surfaced in
 * reconciliation as `clearing1990Balance`.
 *
 * Idempotency: legacy_ledger_migrations has a unique
 * (organizationId, sourceType, sourceId) key; planning skips any source
 * already marked, and the router inserts marker + GL rows in one
 * transaction, so a re-run posts nothing twice.
 */

export interface LegacyJournalLine {
  accountCode: string;
  accountNameAr: string;
  accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
  debit: number;
  credit: number;
}
export interface LegacyJournalEntry {
  id: number;
  branchId: number;
  lines: LegacyJournalLine[];
}
export interface LegacyPayment {
  id: number;
  branchId: number;
  direction: "in" | "out";
  amount: number;
}
export interface PlannedGlLine {
  accountCode: string;
  accountNameAr: string;
  accountType: LegacyJournalLine["accountType"];
  debit: number;
  credit: number;
}
export interface PlannedMigration {
  sourceType: "legacy_journal" | "legacy_payment";
  sourceId: string;
  branchId: number;
  entryGroupId: string;
  lines: PlannedGlLine[];
  debitTotal: number;
  creditTotal: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function planLegacyJournalMigration(
  entries: LegacyJournalEntry[],
  alreadyMigrated: ReadonlySet<string>,
): { planned: PlannedMigration[]; skippedUnbalanced: number[]; skippedAlreadyMigrated: number } {
  const planned: PlannedMigration[] = [];
  const skippedUnbalanced: number[] = [];
  let skippedAlreadyMigrated = 0;
  for (const entry of entries) {
    const sourceId = String(entry.id);
    if (alreadyMigrated.has(`legacy_journal:${sourceId}`)) { skippedAlreadyMigrated++; continue; }
    const lines = entry.lines
      .map(line => ({ ...line, debit: round2(Number(line.debit) || 0), credit: round2(Number(line.credit) || 0) }))
      .filter(line => line.debit > 0 || line.credit > 0);
    const debitTotal = round2(lines.reduce((s, l) => s + l.debit, 0));
    const creditTotal = round2(lines.reduce((s, l) => s + l.credit, 0));
    if (!lines.length || debitTotal <= 0 || Math.abs(debitTotal - creditTotal) > 0.005) {
      skippedUnbalanced.push(entry.id);
      continue;
    }
    planned.push({
      sourceType: "legacy_journal", sourceId, branchId: entry.branchId,
      entryGroupId: `legacy-journal:${entry.id}`,
      lines, debitTotal, creditTotal,
    });
  }
  return { planned, skippedUnbalanced, skippedAlreadyMigrated };
}

export const CASH_ACCOUNT = { accountCode: "1010", accountNameAr: "النقدية بالصيدلية", accountType: "asset" as const };
export const CLEARING_ACCOUNT = { accountCode: "1990", accountNameAr: "حساب تسوية المدفوعات", accountType: "liability" as const };

export function planLegacyPaymentMigration(
  payments: LegacyPayment[],
  alreadyMigrated: ReadonlySet<string>,
): { planned: PlannedMigration[]; skippedAlreadyMigrated: number } {
  const planned: PlannedMigration[] = [];
  let skippedAlreadyMigrated = 0;
  for (const payment of payments) {
    const sourceId = String(payment.id);
    if (alreadyMigrated.has(`legacy_payment:${sourceId}`)) { skippedAlreadyMigrated++; continue; }
    const amount = round2(Number(payment.amount) || 0);
    if (amount <= 0) continue;
    const lines: PlannedGlLine[] = payment.direction === "in"
      ? [{ ...CASH_ACCOUNT, debit: amount, credit: 0 }, { ...CLEARING_ACCOUNT, debit: 0, credit: amount }]
      : [{ ...CLEARING_ACCOUNT, debit: amount, credit: 0 }, { ...CASH_ACCOUNT, debit: 0, credit: amount }];
    planned.push({
      sourceType: "legacy_payment", sourceId, branchId: payment.branchId,
      entryGroupId: `legacy-payment:${payment.id}`,
      lines, debitTotal: amount, creditTotal: amount,
    });
  }
  return { planned, skippedAlreadyMigrated };
}

/** Every planned group must balance; used by tests and the router guard. */
export function plannedMigrationBalanced(planned: PlannedMigration[]): boolean {
  return planned.every(p => Math.abs(p.debitTotal - p.creditTotal) <= 0.005 && p.debitTotal > 0);
}
