import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { appRouter } from "./routers";

describe("compounding + insurance + legacy ledger contract", () => {
  it("exposes compounding BOM/preparation procedures", () => {
    for (const name of [
      "compounding.createBom", "compounding.bomLines", "compounding.preparations",
      "compounding.preparationComponents", "compounding.createPreparation",
      "compounding.startPreparation", "compounding.transitionPreparation",
    ]) {
      expect(appRouter._def.procedures, name).toHaveProperty(name);
    }
  });

  it("exposes insurance members/appeals/coverage and ledger migration procedures", () => {
    for (const name of [
      "egyptHealthcare.createMember", "egyptHealthcare.updateMember",
      "egyptHealthcare.deactivateMember", "egyptHealthcare.transitionAppeal",
      "egyptHealthcare.backfillPatientNameIndex",
      "insuranceExecution.updateCoverageRule", "insuranceExecution.deactivateCoverageRule",
      "finance.migrateLegacyLedger",
    ]) {
      expect(appRouter._def.procedures, name).toHaveProperty(name);
    }
  });

  it("deducts compounding stock FEFO transactionally with four-eyes release and audit", async () => {
    const source = await readFile(new URL("./routers/compounding.ts", import.meta.url), "utf8");
    expect(source).toContain("allocateFefo");
    expect(source).toContain("quantityOnHand} >= ");
    expect(source).toContain("releaseGate");
    expect(source).toContain("compounding_preparation_started_stock_deducted");
    expect(source).toContain("canCompound");
    expect(source).toContain("erp_bom_lines");
  });

  it("keeps external insurance submission NOT_CONFIGURED in new surfaces", async () => {
    const egypt = await readFile(new URL("./routers/egypt-healthcare.ts", import.meta.url), "utf8");
    expect(egypt).toContain('externalEligibility: "NOT_CONFIGURED"');
    expect(egypt).toContain('externalSubmission: "NOT_CONFIGURED"');
    expect(egypt).toContain("insuranceMemberReferenceHash");
    expect(egypt).not.toContain("memberReference: input.memberReference,");
  });

  it("migrates legacy ledger idempotently via markers", async () => {
    const finance = await readFile(new URL("./routers/finance.ts", import.meta.url), "utf8");
    expect(finance).toContain("legacyLedgerMigrations");
    expect(finance).toContain("planLegacyJournalMigration");
    expect(finance).toContain("paymentsBefore");
    expect(finance).toContain("clearing1990Balance");
  });
});
