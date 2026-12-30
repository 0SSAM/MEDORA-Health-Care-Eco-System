import { describe, expect, it } from "vitest";
import {
  planLegacyJournalMigration, planLegacyPaymentMigration, plannedMigrationBalanced,
} from "./legacy-ledger-migration";

const journal = [
  { id: 1, branchId: 2, lines: [
    { accountCode: "1010", accountNameAr: "نقدية", accountType: "asset" as const, debit: 500, credit: 0 },
    { accountCode: "4010", accountNameAr: "مبيعات", accountType: "revenue" as const, debit: 0, credit: 500 },
  ]},
  { id: 2, branchId: 2, lines: [
    { accountCode: "5010", accountNameAr: "مصروف", accountType: "expense" as const, debit: 100, credit: 0 },
    { accountCode: "1010", accountNameAr: "نقدية", accountType: "asset" as const, debit: 0, credit: 90 },
  ]},
];

describe("legacy journal -> GL migration planning", () => {
  it("plans balanced entries preserving account codes", () => {
    const { planned, skippedUnbalanced } = planLegacyJournalMigration(journal, new Set());
    expect(planned).toHaveLength(1);
    expect(planned[0].entryGroupId).toBe("legacy-journal:1");
    expect(planned[0].debitTotal).toBe(500);
    expect(plannedMigrationBalanced(planned)).toBe(true);
    expect(skippedUnbalanced).toEqual([2]);
  });

  it("is idempotent: already-migrated sources are skipped on re-run", () => {
    const first = planLegacyJournalMigration(journal, new Set());
    const markers = new Set(first.planned.map(p => `${p.sourceType}:${p.sourceId}`));
    const second = planLegacyJournalMigration(journal, markers);
    expect(second.planned).toHaveLength(0);
    expect(second.skippedAlreadyMigrated).toBe(1);
    // Unbalanced entry stays reported, never force-balanced.
    expect(second.skippedUnbalanced).toEqual([2]);
  });
});

describe("legacy payments -> GL migration planning", () => {
  it("posts cash vs clearing 1990 in both directions, balanced", () => {
    const { planned } = planLegacyPaymentMigration([
      { id: 10, branchId: 2, direction: "in", amount: 300 },
      { id: 11, branchId: 2, direction: "out", amount: 120.5 },
    ], new Set());
    expect(planned).toHaveLength(2);
    expect(planned[0].lines).toEqual([
      expect.objectContaining({ accountCode: "1010", debit: 300, credit: 0 }),
      expect.objectContaining({ accountCode: "1990", debit: 0, credit: 300 }),
    ]);
    expect(planned[1].lines).toEqual([
      expect.objectContaining({ accountCode: "1990", debit: 120.5, credit: 0 }),
      expect.objectContaining({ accountCode: "1010", debit: 0, credit: 120.5 }),
    ]);
    expect(plannedMigrationBalanced(planned)).toBe(true);
  });

  it("re-run after markers exist plans nothing (no double-posting)", () => {
    const payments = [{ id: 10, branchId: 2, direction: "in" as const, amount: 300 }];
    const first = planLegacyPaymentMigration(payments, new Set());
    const markers = new Set(first.planned.map(p => `${p.sourceType}:${p.sourceId}`));
    const second = planLegacyPaymentMigration(payments, markers);
    expect(second.planned).toHaveLength(0);
    expect(second.skippedAlreadyMigrated).toBe(1);
  });
});
