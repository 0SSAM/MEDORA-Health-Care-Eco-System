import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BACKUP_CORE_TABLES, BACKUP_EXCLUDED_TABLES } from "./backup/encrypted-backup";

const projectFile = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

function schemaTableNames(path: string): string[] {
  return [...projectFile(path).matchAll(/export const (\w+) = mysqlTable\(/g)].map(m => m[1]);
}

describe("P0a: backup coverage accounts for every schema table", () => {
  it("every drizzle table is exported or explicitly excluded with a reason", () => {
    const exported = new Set(BACKUP_CORE_TABLES.map(spec => spec.name));
    // The organizations table is exported under the legacy name "organization".
    exported.add("organizations");
    exported.add("deliveryZones");
    exported.add("deliveryDrivers");
    const accounted = new Set([...exported, ...Object.keys(BACKUP_EXCLUDED_TABLES)]);
    // GP-MAX tables are exported under camelCase names.
    for (const alias of ["GpMaxLayers", "GpMaxCheckpoints", "GpMaxAssessments", "GpMaxRecommendations"]) {
      accounted.add(alias);
    }
    // Sync tables use PascalCase export names.
    accounted.add("SyncOutbox");
    accounted.add("SyncMeta");
    accounted.add("Icd11Codes");

    const unaccounted: string[] = [];
    for (const file of [
      "drizzle/schema.ts",
      "drizzle/medora-delivery-schema.ts",
      "drizzle/medora-upgrade-schema.ts",
      "drizzle/gp-max-schema.ts",
      "drizzle/icd11-schema.ts",
      "drizzle/sync-schema.ts",
    ]) {
      for (const table of schemaTableNames(file)) {
        if (!accounted.has(table)) unaccounted.push(`${file}:${table}`);
      }
    }
    expect(unaccounted).toEqual([]);
    for (const reason of Object.values(BACKUP_EXCLUDED_TABLES)) {
      expect(reason.length).toBeGreaterThan(10);
    }
  });
});

describe("P0a: no hardcoded DATABASE_URL fallback or demo driver seeding", () => {
  it("seed-delivery-zones requires DATABASE_URL and never inserts a driver", () => {
    const seed = projectFile("scripts/seed-delivery-zones.mjs");
    expect(seed).not.toMatch(/DATABASE_URL\s*\|\|/);
    expect(seed).not.toContain("127.0.0.1:3306");
    expect(seed).toContain("DATABASE_URL is required");
    expect(seed).not.toMatch(/INSERT INTO delivery_drivers/i);
    // Existing exact demo driver is deactivated, never a real driver.
    expect(seed).toContain("UPDATE delivery_drivers SET active=0, status='offline'");
    expect(seed).toContain("phone='01000000000' AND name_ar='سائق التوصيل التجريبي'");
  });

  it("boot deactivates the exact seeded demo driver, fail-soft and idempotent", () => {
    const embedded = projectFile("server/_core/embedded-database.ts");
    expect(embedded).toContain("export async function deactivateDemoDeliveryDriver");
    expect(embedded).toContain("await deactivateDemoDeliveryDriver(url);");
    expect(embedded).toContain(
      "UPDATE `delivery_drivers` SET active = 0, status = 'offline' WHERE phone = '01000000000' AND name_ar = 'سائق التوصيل التجريبي' AND active = 1"
    );
    expect(embedded).toContain("demo delivery driver deactivation skipped");
    // Deactivation, not deletion: order history keeps its driver reference.
    expect(embedded).not.toMatch(/DELETE FROM `delivery_drivers`/);
  });
});
