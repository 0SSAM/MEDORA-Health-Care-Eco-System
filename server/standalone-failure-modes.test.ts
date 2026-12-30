import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { applyDesktopBackupDefaults, shouldAllowMysqlDownload } from "./_core/embedded-database";
import { runRealRestore } from "./backup/restore";

const requireCjs = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "..");

describe("standalone failure modes (fail closed, never silent)", () => {
  it("real restore refused when not enabled / not desktop / branch-scoped", async () => {
    const run = { id: 1, organizationId: 1, branchId: null, manifestKey: "x.medora-backup", manifestSha256: "0".repeat(64) };
    const connect = async () => { throw new Error("must not connect"); };
    await expect(runRealRestore({}, run, 1, connect, {})).rejects.toThrow("backup-real-restore-not-enabled");
    await expect(runRealRestore({}, run, 1, connect, { MEDORA_ALLOW_REAL_RESTORE: "1" }))
      .rejects.toThrow("backup-real-restore-not-enabled");
    await expect(runRealRestore({}, { ...run, branchId: 2 }, 1, connect,
      { MEDORA_DESKTOP_MODE: "1", MEDORA_ALLOW_REAL_RESTORE: "1" }))
      .rejects.toThrow("backup-real-restore-requires-org-wide-backup");
  });

  it("packaging gate throws for win32 without MariaDB, passes with override", async () => {
    const beforePack = requireCjs("../scripts/electron-before-pack.cjs").default;
    const prev = process.env.MEDORA_ALLOW_NO_MARIADB;
    delete process.env.MEDORA_ALLOW_NO_MARIADB;
    await expect(beforePack({ electronPlatformName: "win32", appDir: tmpdir() }))
      .rejects.toThrow(/Packaging aborted/);
    await expect(beforePack({ electronPlatformName: "linux", appDir: root })).resolves.toBeUndefined();
    process.env.MEDORA_ALLOW_NO_MARIADB = "1";
    await expect(beforePack({ electronPlatformName: "win32", appDir: tmpdir() })).resolves.toBeUndefined();
    if (prev === undefined) delete process.env.MEDORA_ALLOW_NO_MARIADB; else process.env.MEDORA_ALLOW_NO_MARIADB = prev;
  });

  it("MariaDB pin is versioned with a SHA-256 and workflows verify it", () => {
    const pin = JSON.parse(readFileSync(join(root, "packaging/mariadb-pin.json"), "utf8"));
    expect(pin.version).toBe("11.8.6");
    expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/);
    for (const wf of ["windows-medora-packages.yml", "windows-cmd-package.yml", "windows-portable-medora.yml"]) {
      const text = readFileSync(join(root, ".github/workflows", wf), "utf8");
      expect(text).toContain("MariaDB SHA-256 mismatch");
      expect(text).not.toContain("provision-admin");
    }
    const main = readFileSync(join(root, ".github/workflows/windows-medora-packages.yml"), "utf8");
    expect(main).toContain("Smoke test standalone local boot");
    expect(main).toContain("MEDORA_SMOKE_FILE");
  });

  it("Electron local boot: file-URL server import + patient first-boot health wait", () => {
    const electron = readFileSync(join(root, "electron/main.cjs"), "utf8");
    // Windows absolute paths are invalid ESM specifiers.
    expect(electron).toContain("pathToFileURL(path.join(app.getAppPath()");
    expect(electron).not.toContain('await import(path.join(app.getAppPath()');
    // Fresh-install migrations/seeding take minutes before /api/health.
    expect(electron).toContain("8 * 60 * 1000");
    expect(electron).toContain("did not become healthy within 8 minutes");
  });

  it("desktop backup defaults: local dir + generated key, hosted untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "medora-desktop-"));
    try {
      const env: NodeJS.ProcessEnv = { MEDORA_DESKTOP_MODE: "1" };
      applyDesktopBackupDefaults(env, join(dir, ".medora-data"));
      expect(env.MEDORA_BACKUP_LOCAL_DIR).toContain("backups");
      expect(env.MEDORA_BACKUP_ENCRYPTION_KEY).toMatch(/^[a-f0-9]{64}$/);
      const key1 = env.MEDORA_BACKUP_ENCRYPTION_KEY;
      const env2: NodeJS.ProcessEnv = { MEDORA_DESKTOP_MODE: "1" };
      applyDesktopBackupDefaults(env2, join(dir, ".medora-data"));
      expect(env2.MEDORA_BACKUP_ENCRYPTION_KEY).toBe(key1); // stable across boots
      const hosted: NodeJS.ProcessEnv = {};
      applyDesktopBackupDefaults(hosted, join(dir, ".medora-data"));
      expect(hosted.MEDORA_BACKUP_LOCAL_DIR).toBeUndefined();
      expect(hosted.MEDORA_BACKUP_ENCRYPTION_KEY).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("no runtime MySQL download in desktop or production Windows", () => {
    expect(shouldAllowMysqlDownload({ MEDORA_DESKTOP_MODE: "1", NODE_ENV: "development" })).toBe(false);
    expect(shouldAllowMysqlDownload({ MEDORA_NO_MYSQL_DOWNLOAD: "1" })).toBe(false);
  });

  it("Android: camera/network permissions, no backup, no cleartext", () => {
    const manifest = readFileSync(join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    expect(manifest).toContain("android.permission.CAMERA");
    expect(manifest).toContain("android.permission.ACCESS_NETWORK_STATE");
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    const net = readFileSync(join(root, "android/app/src/main/res/xml/network_security_config.xml"), "utf8");
    expect(net).toContain('cleartextTrafficPermitted="false"');
    const cap = readFileSync(join(root, "capacitor.config.ts"), "utf8");
    expect(cap).toContain("cleartext: false");
    expect(cap).toContain("allowMixedContent: false");
  });
});

import { isIdempotentMigrationError } from "./_core/embedded-database";
describe("migration crash-resume", () => {
  it("tolerates already-applied DDL, rejects everything else", () => {
    expect(isIdempotentMigrationError("ALTER TABLE `t` ADD `c` int;", "ER_DUP_FIELDNAME")).toBe(true);
    expect(isIdempotentMigrationError("CREATE TABLE `t` (id int);", "ER_TABLE_EXISTS_ERROR")).toBe(true);
    expect(isIdempotentMigrationError("CREATE INDEX i ON t (c);", "ER_DUP_KEYNAME")).toBe(true);
    expect(isIdempotentMigrationError("ALTER TABLE `t` DROP `c`;", "ER_CANT_DROP_FIELD_OR_KEY")).toBe(true);
    expect(isIdempotentMigrationError("ALTER TABLE `t` ADD `c` int;", "ER_PARSE_ERROR")).toBe(false);
    expect(isIdempotentMigrationError("INSERT INTO t VALUES (1);", "ER_DUP_ENTRY")).toBe(false);
    expect(isIdempotentMigrationError("DELETE FROM t;", "ER_TABLE_EXISTS_ERROR")).toBe(false);
  });
});
