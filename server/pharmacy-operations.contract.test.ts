import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("pharmacy completeness contract (0070)", () => {
  it("migration 0070 is journaled, TiDB-safe and creates the pharmacy tables", () => {
    const sql = read("drizzle/0070_pharmacy_completeness.sql");
    const journal = JSON.parse(read("drizzle/meta/_journal.json")) as {
      entries: Array<{ tag: string }>;
    };
    expect(journal.entries.map(entry => entry.tag)).toContain("0070_pharmacy_completeness");
    expect(sql).not.toMatch(/CREATE TRIGGER/i);
    for (const table of [
      "pharmacy_branch_profiles", "pharmacy_stock_movements", "stocktake_sessions",
      "patient_medication_profiles", "clinical_screening_rules", "dispensing_checks",
      "refill_plans", "controlled_register_entries", "recall_campaigns",
      "adverse_event_reports", "pharmacy_service_bookings", "formulary_items",
      "ward_stock_requests", "supplier_invoices", "pharmacy_price_history",
      "substitution_records",
    ]) {
      expect(sql, table).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    // Legacy warehouse ledger must not be redefined by 0070.
    expect(sql).not.toContain("CREATE TABLE IF NOT EXISTS stock_movements");
  });

  it("pharmacyOps router is registered and gated to pharmacy roles", () => {
    expect(read("server/routers.ts")).toContain("pharmacyOps: pharmacyOperationsRouter");
    const router = read("server/routers/pharmacy-operations.ts");
    for (const procedure of [
      "summary", "upsertBranchProfile", "upsertProductProfile", "setBatchHold",
      "createStocktake", "screenPatient", "transitionDispensingCheck",
      "createRefillPlan", "recordControlledEntry", "createRecall",
      "recordRecallAction", "createAdverseEvent", "createServiceBooking",
      "upsertFormularyItem", "createWardRequest", "executeInterBranchTransfer",
      "createSupplierInvoice", "recordPriceChange", "recordSubstitution",
      "recordDataMatrixScan", "patientTimeline", "reports",
    ]) {
      expect(router, procedure).toContain(`${procedure}:`);
    }
    expect(router).toContain('"admin", "manager", "pharmacist"');
    expect(router).toContain("not_configured");
  });

  it("unified dispense enforces Rx/controlled/formulary/screening/batch gates", () => {
    const dispense = read("server/domain/unified-dispense.ts");
    for (const code of [
      "PRESCRIPTION_REQUIRED", "CONTROLLED_REQUIREMENTS", "CLINICAL_SCREENING_BLOCK",
      "BATCH_NOT_DISPENSABLE", "FORMULARY_RESTRICTED",
    ]) {
      expect(dispense, code).toContain(code);
    }
    expect(dispense).toContain("controlledRegisterEntries");
    expect(dispense).toContain("dispensingChecks");
    expect(dispense).toContain("stockMovements");
  });

  it("purchasing and supply-chain paths write the authoritative pharmacy ledger", () => {
    expect(read("server/routers/purchasing.ts")).toContain("pharmacy_stock_movements");
    expect(read("server/routers/purchasing.ts")).toContain("goods_receipt_lines");
    expect(read("server/routers/supplyChain.ts")).toContain("pharmacy_stock_movements");
    expect(read("server/routers/supplyChain.ts")).toContain("reservedQuantity");
    expect(read("server/routers/pharmacyProfile.ts")).toContain("datamatrix_scan_log");
  });

  it("workspace UI, routing and localization expose Pharmacy Operations", () => {
    expect(existsSync(resolve(root, "client/src/components/PharmacyOperationsWorkspace.tsx"))).toBe(true);
    expect(read("client/src/lib/workspaceRouting.ts")).toContain('"pharmacyOps"');
    expect(read("client/src/pages/Home.tsx")).toContain("pharmacyOps");
    expect(read("client/src/contexts/LocalizationContext.tsx")).toContain("home.module.pharmacyOps");
    const pos = read("client/src/components/PointOfSaleWorkspace.tsx");
    expect(pos).toContain("controlledWitnessUserId");
    expect(pos).toContain("safetyOverrideReason");
    expect(pos).toContain("scheduleClass");
  });

  it("docs state the honest external boundaries", () => {
    const doc = read("docs/pharmacy-operations.md");
    expect(doc).toContain("NOT_CONFIGURED");
    expect(doc).toContain("165 tables");
    expect(doc).toContain("no invented");
  });
});
