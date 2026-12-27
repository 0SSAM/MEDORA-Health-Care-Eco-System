import { describe, expect, it } from "vitest";
import { isTiDbDatabaseUrl } from "./embedded-database";

describe("TiDB mode detection", () => {
  it("detects TiDB Cloud hosts (trigger-less migration path)", () => {
    expect(
      isTiDbDatabaseUrl(
        "mysql://abc.root:pw@gateway01.eu-central-1.prod.aws.tidbcloud.com:4000/medora",
        {},
      ),
    ).toBe(true);
  });

  it("does not treat local/MySQL hosts as TiDB", () => {
    expect(isTiDbDatabaseUrl("mysql://root@127.0.0.1:3306/medora", {})).toBe(false);
    expect(isTiDbDatabaseUrl("not a url", {})).toBe(false);
  });

  it("honours the explicit MEDORA_DB_TIDB override", () => {
    expect(
      isTiDbDatabaseUrl("mysql://root@127.0.0.1:3306/medora", { MEDORA_DB_TIDB: "1" }),
    ).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { splitSqlStatements } from "./embedded-database";

describe("splitSqlStatements (TiDB errno 8130 regression)", () => {
  it("splits multi-statement blocks into single statements", () => {
    const sql = "CREATE TABLE a (id INT); CREATE TABLE b (id INT);\nCREATE TABLE c (id INT)";
    expect(splitSqlStatements(sql)).toHaveLength(3);
  });

  it("does not split on semicolons in strings, identifiers or comments", () => {
    const sql = [
      "INSERT INTO t VALUES ('a;b', 'it''s;ok', 'esc\\';aped');",
      "-- comment; with semicolon",
      "/* block; comment */ CREATE TABLE `we;rd` (id INT);",
      "# hash; comment",
      "SELECT 1",
    ].join("\n");
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain("'a;b'");
  });

  it("every journal migration splits into single statements only", () => {
    const root = resolve(__dirname, "../..");
    const journal = JSON.parse(
      readFileSync(resolve(root, "drizzle/meta/_journal.json"), "utf8"),
    ) as { entries: Array<{ tag: string }> };
    for (const entry of journal.entries) {
      const sql = readFileSync(resolve(root, "drizzle", `${entry.tag}.sql`), "utf8");
      const statements = splitSqlStatements(sql);
      expect(statements.length, entry.tag).toBeGreaterThan(0);
      for (const statement of statements) {
        // Re-splitting a single statement must yield exactly itself:
        // proof it carries no second statement TiDB would reject.
        expect(splitSqlStatements(statement), `${entry.tag}: ${statement.slice(0, 60)}`).toHaveLength(1);
      }
    }
  });

  it("quality migration yields its three CREATE TABLE statements", () => {
    const root = resolve(__dirname, "../..");
    const sql = readFileSync(resolve(root, "drizzle/0061_quality_management.sql"), "utf8");
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(3);
    expect(statements.every((s) => /^CREATE TABLE IF NOT EXISTS quality_/.test(s))).toBe(true);
  });
});
