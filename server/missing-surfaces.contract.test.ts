import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Fresh-install QA (2026-12-28) found KPI/finance/attendance/ICD-11/
// delivery/GP-MAX pages 500ing because their tables lived only in orphan
// or script SQL that migrations never applied.
describe("missing surfaces migration", () => {
  const journal = JSON.parse(
    readFileSync(resolve("drizzle/meta/_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  const sql = readFileSync(resolve("drizzle/0064_missing_surfaces.sql"), "utf8");

  it("is registered in the migration journal", () => {
    expect(journal.entries.map((e) => e.tag)).toContain("0064_missing_surfaces");
  });

  it("creates every previously-missing table idempotently", () => {
    for (const table of [
      "chart_of_accounts",
      "journal_entries",
      "journal_lines",
      "payments",
      "warehouses",
      "stock_movements",
      "goods_receipts",
      "attendance_geofences",
      "attendance_events",
      "kpi_definitions",
      "kpi_entries",
      "icd11_codes",
      "delivery_orders",
      "delivery_tracking_events",
      "gp_max_layers",
      "gp_max_checkpoints",
      "gp_max_assessments",
      "gp_max_recommendations",
    ]) {
      expect(sql, table).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });

  it("kpi dashboard counts whatsapp_messages, not the removed channel_messages", () => {
    const kpi = readFileSync(resolve("server/routers/kpi.ts"), "utf8");
    expect(kpi).not.toContain("channel_messages");
    expect(kpi).toContain("whatsapp_messages");
  });
});
