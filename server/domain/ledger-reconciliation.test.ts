import { describe, expect, it } from "vitest";
import { ledgerDiscrepancies, summarizeLedgerTotals } from "./ledger-reconciliation";

describe("ledger reconciliation", () => {
  it("summarizes balanced GL totals", () => {
    const totals = summarizeLedgerTotals([
      { debit: "100.00", credit: 0 },
      { debit: 0, credit: "100.00" },
    ]);
    expect(totals).toMatchObject({ debit: 100, credit: 100, entries: 2, balanced: true, difference: 0 });
  });

  it("flags unbalanced GL, legacy journal presence, and cash divergence", () => {
    const notes = ledgerDiscrepancies({
      gl: { debit: 120, credit: 100, entries: 3, balanced: false, difference: 20 },
      legacyJournal: { debit: 50, credit: 50, entries: 2, balanced: true, difference: 0 },
      paymentsNet: 30,
      glCashBalance: 80,
    });
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("general_ledger_unbalanced:20");
    expect(notes[1]).toContain("legacy_journal_present");
    expect(notes[2]).toContain("cash_book_vs_gl_cash_difference:50");
  });

  it("reports no discrepancies when GL is balanced and cash agrees", () => {
    expect(ledgerDiscrepancies({
      gl: { debit: 10, credit: 10, entries: 2, balanced: true, difference: 0 },
      legacyJournal: { debit: 0, credit: 0, entries: 0, balanced: true, difference: 0 },
      paymentsNet: 10,
      glCashBalance: 10,
    })).toEqual([]);
  });
});
