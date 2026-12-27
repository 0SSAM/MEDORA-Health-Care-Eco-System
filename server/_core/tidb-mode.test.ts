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
