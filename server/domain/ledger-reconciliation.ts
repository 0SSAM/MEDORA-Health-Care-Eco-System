/**
 * Ledger consolidation (P1).
 *
 * System of record: the ERP general ledger
 * (`general_ledger_accounts` / `general_ledger_entries`) — the same GL
 * POS/unified dispensing and erp.accounting post to. The finance router
 * now reads/writes that GL instead of its separate raw-SQL
 * chart_of_accounts/journal_* tables; those legacy tables and the
 * `payments` cash book are reported read-only in reconciliation so any
 * historical divergence is visible instead of silently split.
 * `balance_ledger_entries` is the supplier/customer party subledger: it
 * is expected to support, not equal, GL control totals.
 */

export interface LedgerTotals {
  debit: number;
  credit: number;
  entries: number;
}

export function summarizeLedgerTotals(
  rows: Array<{ debit: number | string; credit: number | string }>,
): LedgerTotals & { balanced: boolean; difference: number } {
  const debit = rows.reduce((sum, row) => sum + (Number(row.debit) || 0), 0);
  const credit = rows.reduce((sum, row) => sum + (Number(row.credit) || 0), 0);
  const difference = Math.round((debit - credit) * 100) / 100;
  return {
    debit: Math.round(debit * 100) / 100,
    credit: Math.round(credit * 100) / 100,
    entries: rows.length,
    difference,
    balanced: Math.abs(difference) <= 0.005,
  };
}

export function ledgerDiscrepancies(input: {
  gl: LedgerTotals & { balanced: boolean; difference: number };
  legacyJournal: (LedgerTotals & { balanced: boolean; difference: number }) | null;
  paymentsNet: number;
  glCashBalance: number;
  /** Debit total of legacy journal already migrated into the GL. */
  migratedLegacyJournalDebit?: number;
  /** Unallocated payments-clearing (1990) balance awaiting allocation. */
  clearing1990Balance?: number;
}): string[] {
  const notes: string[] = [];
  if (!input.gl.balanced) {
    notes.push(`general_ledger_unbalanced:${input.gl.difference}`);
  }
  if (input.legacyJournal && (input.legacyJournal.debit > 0 || input.legacyJournal.credit > 0)) {
    const migrated = input.migratedLegacyJournalDebit ?? 0;
    if (Math.abs(migrated - input.legacyJournal.debit) <= 0.005 && migrated > 0) {
      notes.push(
        `legacy_journal_migrated:debit=${input.legacyJournal.debit} fully migrated into GL (legacy tables read-only history)`,
      );
    } else {
      notes.push(
        `legacy_journal_present:debit=${input.legacyJournal.debit},credit=${input.legacyJournal.credit},migratedDebit=${migrated} (run finance.migrateLegacyLedger; GL is system of record)`,
      );
    }
  }
  if (input.clearing1990Balance !== undefined && Math.abs(input.clearing1990Balance) > 0.005) {
    notes.push(
      `payments_clearing_1990_unallocated:${input.clearing1990Balance} (allocate via manual journal once the source revenue/expense is identified)`,
    );
  }
  const cashDifference = Math.round((input.glCashBalance - input.paymentsNet) * 100) / 100;
  if (Math.abs(cashDifference) > 0.005) {
    notes.push(
      `cash_book_vs_gl_cash_difference:${cashDifference} (payments cash book vs GL account 1010; POS cash sales post to GL only)`,
    );
  }
  return notes;
}
