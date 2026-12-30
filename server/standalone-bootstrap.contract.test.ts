import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shouldAllowMysqlDownload } from "./_core/embedded-database";

const root = resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("standalone bootstrap unification", () => {
  it("Electron shell does not migrate, seed, or provision admin/admin", () => {
    const main = read("electron/main.cjs");
    expect(main).not.toContain("provision-admin");
    expect(main).not.toContain("drizzle-orm/mysql2/migrator");
    expect(main).not.toContain('hashBootstrapPassword("admin")');
    expect(existsSync(resolve(root, "electron/provision-admin.cjs"))).toBe(false);
    expect(main).toContain("server bootstrap owns migrations/seeding/RBAC/accounts");
  });
  it("Electron is local-first with picker, splash, single instance, dynamic loopback ports", () => {
    const main = read("electron/main.cjs");
    for (const needle of ["requestSingleInstanceLock", "pickModeFirstRun", "showSplash",
      "pickPort(33306)", "pickPort(3000)", '"--bind-address=127.0.0.1"', 'process.env.HOST = "127.0.0.1"',
      "healthCheck", "did-fail-load", "safeStorage", "PORTABLE_EXECUTABLE_DIR", "MedoraData",
      "mariadb-admin.exe", "__medoraShutdown", "MEDORA_NO_MYSQL_DOWNLOAD"]) {
      expect(main).toContain(needle);
    }
    expect(main).not.toContain("const DB_PORT = 33306");
    expect(main).not.toContain("const APP_PORT = 3000");
  });
  it("packaged desktop fails loudly when MariaDB is absent instead of downloading", () => {
    expect(read("electron/main.cjs")).toContain("Bundled MariaDB is missing");
    expect(shouldAllowMysqlDownload({ MEDORA_DESKTOP_MODE: "1" })).toBe(false);
    expect(shouldAllowMysqlDownload({ MEDORA_NO_MYSQL_DOWNLOAD: "1" })).toBe(false);
    expect(shouldAllowMysqlDownload({ NODE_ENV: "development" })).toBe(true);
  });
  it("CMD launcher has no hardcoded JWT secret and no separate bootstrap", () => {
    const cmd = read("MEDORA-START-WINDOWS10.cmd");
    expect(cmd).not.toMatch(/set "JWT_SECRET=/);
    expect(cmd).not.toContain("bootstrap-desktop");
    expect(cmd).toContain("MEDORA_NO_MYSQL_DOWNLOAD=1");
    expect(cmd).toContain('set "HOST=127.0.0.1"');
  });
});
