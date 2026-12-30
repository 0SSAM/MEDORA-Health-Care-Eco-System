import { describe, expect, it } from "vitest";
import { executeRealRestore, prevTableName, scratchTableName } from "./restore";
import type { BackupPayload } from "./encrypted-backup";

const payload: BackupPayload = {
  format: "MEDORA-BACKUP-V2",
  generatedAt: new Date().toISOString(),
  scope: { organizationId: 1, branchId: null },
  tables: { organization: [{ id: 1, organizationId: 1 }] },
};

function fakeQuery(failOn?: string) {
  const calls: string[] = [];
  const counts = new Map<string, number>();
  const query = async (sql: string) => {
    calls.push(sql);
    if (failOn && sql.includes(failOn)) throw new Error("injected-failure");
    if (sql.startsWith("SHOW COLUMNS")) return [{ Field: "id" }, { Field: "organizationId" }];
    if (sql.startsWith("SELECT COUNT")) {
      const table = sql.match(/FROM `([^`]+)`/)?.[1] ?? "";
      return [{ count: counts.get(table) ?? (table.includes("scratch") || table === "organizations" ? 1 : 0) }];
    }
    if (sql.startsWith("DELETE FROM")) counts.set(sql.match(/DELETE FROM `([^`]+)`/)?.[1] ?? "", 0);
    if (sql.startsWith("INSERT INTO `organizations`")) counts.set("organizations", 1);
    return [];
  };
  return { calls, query };
}

describe("real restore executor", () => {
  it("scratch-loads, snapshots prev generation, swaps in a transaction", async () => {
    const { calls, query } = fakeQuery();
    const result = await executeRealRestore(query, payload);
    expect(result).toMatchObject({ tables: 1, totalRecords: 1, prevGenerationRetained: true });
    const joined = calls.join("\n");
    expect(joined).toContain(scratchTableName("organizations"));
    expect(joined).toContain(prevTableName("organizations"));
    expect(joined.indexOf("START TRANSACTION")).toBeLessThan(joined.indexOf("DELETE FROM `organizations`"));
    expect(joined).toContain("COMMIT");
    expect(joined).not.toContain("ROLLBACK");
  });
  it("rolls back the swap on failure and drops scratch", async () => {
    const { calls, query } = fakeQuery("DELETE FROM `organizations`");
    await expect(executeRealRestore(query, payload)).rejects.toThrow("injected-failure");
    const joined = calls.join("\n");
    expect(joined).toContain("ROLLBACK");
    expect(joined).toContain(`DROP TABLE IF EXISTS \`${scratchTableName("organizations")}\``);
  });
});
