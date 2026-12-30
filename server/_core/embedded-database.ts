/**
 * Zero-setup database runtime for MEDORA.
 *
 * MEDORA requires a MySQL-compatible database. This module removes that
 * external prerequisite: when `DATABASE_URL` is not configured, it boots an
 * embedded MySQL server managed entirely inside the workspace:
 *
 *  1. Resolve a `mysqld` binary: explicit `MEDORA_MYSQLD_BIN` override, the
 *     project runtime cache (`.medora-runtime/mysql/`), the shared
 *     `mysql-memory-server` download cache, or a one-time download via the
 *     `mysql-memory-server` package (cached for every later boot).
 *  2. On Linux, make the vendored `libaio` / `libnuma` libraries visible to
 *     `mysqld` through `LD_LIBRARY_PATH` (no system packages required).
 *  3. Initialize a persistent data directory (`.medora-data/mysql/`) once.
 *  4. Start or reuse the server, then point `DATABASE_URL` at it.
 *  5. Apply Drizzle migrations (idempotent) and seed the administrative
 *     account, RBAC permissions, delivery zones, and the CC0 Egyptian drug
 *     catalog on first boot.
 *
 * Nothing outside the workspace is touched: no services, no accounts, no
 * global packages. Setting `DATABASE_URL` explicitly always bypasses this
 * module entirely (production/managed database mode).
 */

import { spawn, spawnSync } from "node:child_process";
import { verifyInternalPassword } from "../domain/internal-auth";
import { applyPasswordResets, parsePasswordResetsJson, parseRoleAccountsJson, provisionRoleAccounts } from "./role-accounts-provisioning";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createConnection } from "mysql2/promise";

const sleep = promisify(setTimeout);

const RUNTIME_DIR_NAME = ".medora-data";
const MYSQL_CACHE_DIR_NAME = ".medora-runtime";
const BOOTSTRAP_MARKER = "bootstrapped-v1";

function projectRoot(): string {
  // `pnpm dev`, `pnpm setup`, and `pnpm start` all run with the package root
  // as the working directory. Fall back to walking up from this file for
  // direct `node dist/index.js` invocations from other directories.
  if (fs.existsSync(path.join(process.cwd(), "package.json"))) return process.cwd();
  let dir = import.meta.dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    dir = path.resolve(dir, "..");
  }
  return process.cwd();
}

const ROOT = process.env.MEDORA_APP_ROOT || projectRoot();
const DATA_DIR = process.env.MEDORA_DATA_DIR || path.join(ROOT, RUNTIME_DIR_NAME);
const MYSQL_DATA_DIR = path.join(DATA_DIR, "mysql");
const MYSQL_CACHE_DIR = process.env.MEDORA_MYSQL_CACHE_DIR || path.join(path.dirname(DATA_DIR), MYSQL_CACHE_DIR_NAME, "mysql");
const VENDOR_LIB_DIR = path.join(ROOT, "vendor", "libaio");

export type EmbeddedDatabaseInfo = {
  mode: "embedded" | "external";
  port: number | null;
  dataDir: string | null;
};

let runningHandle: { port: number; proc: ReturnType<typeof spawn> | null } | null = null;

function log(message: string) {
  console.log(`[medora-db] ${message}`);
}

function warn(message: string) {
  console.warn(`[medora-db] ${message}`);
}

// ---------------------------------------------------------------------------
// Runtime secret
// ---------------------------------------------------------------------------

function ensurePersistedSecret(envName: string, fileName: string): void {
  if (process.env[envName] && process.env[envName]!.length >= 32) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const secretPath = path.join(DATA_DIR, fileName);
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) {
      process.env[envName] = existing;
      return;
    }
  }
  const secret = randomBytes(48).toString("hex");
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  process.env[envName] = secret;
  log(`generated a stable local ${envName} (persisted to ${RUNTIME_DIR_NAME}/${fileName})`);
}

function ensureJwtSecret(): void {
  ensurePersistedSecret("JWT_SECRET", "runtime-secret");
  // Authentication audit records are signed with AUDIT_SIGNING_KEY and login
  // fails closed without it, so zero-setup/desktop mode must provision a
  // stable local key just like the JWT secret. Managed deployments that set
  // AUDIT_SIGNING_KEY explicitly are untouched.
  ensurePersistedSecret("AUDIT_SIGNING_KEY", "audit-signing-key");
}

// ---------------------------------------------------------------------------
// mysqld binary resolution
// ---------------------------------------------------------------------------

function findHighestVersionDir(baseDir: string): string | null {
  if (!fs.existsSync(baseDir)) return null;
  const versions = fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .filter((name) => /^\d+\.\d+\.\d+/.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const version of versions) {
    const candidate = path.join(baseDir, version, "mysql", "bin", process.platform === "win32" ? "mysqld.exe" : "mysqld");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function makeExecutable(baseDir: string): void {
  const binDir = path.join(baseDir, "bin");
  if (!fs.existsSync(binDir)) return;
  for (const entry of fs.readdirSync(binDir)) {
    const p = path.join(binDir, entry);
    try {
      fs.chmodSync(p, 0o755);
    } catch {
      /* best effort */
    }
  }
}

async function downloadMysqlBinary(): Promise<string | null> {
  try {
    const { createDB } = (await import("mysql-memory-server")) as {
      createDB: (options?: Record<string, unknown>) => Promise<{ stop: () => Promise<void> }>;
    };
    log("downloading an embedded MySQL server (one-time, cached for all future boots)…");
    const db = await createDB({ dbName: `medora-bootstrap-${Date.now()}`, logLevel: "WARN" });
    await db.stop();
    const downloaded = findHighestVersionDir(path.join(os.tmpdir(), "mysqlmsn", "binaries"));
    if (!downloaded) return null;
    const versionDir = path.basename(path.resolve(path.dirname(path.dirname(path.dirname(downloaded)))));
    const destination = path.join(MYSQL_CACHE_DIR, versionDir);
    fs.mkdirSync(MYSQL_CACHE_DIR, { recursive: true });
    try {
      fs.symlinkSync(path.dirname(path.dirname(path.dirname(downloaded))), destination, "dir");
    } catch {
      fs.cpSync(path.dirname(path.dirname(path.dirname(downloaded))), destination, { recursive: true });
      makeExecutable(destination);
    }
    return findHighestVersionDir(MYSQL_CACHE_DIR);
  } catch (error) {
    warn(`could not download the embedded MySQL binary: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Packaged desktop / standalone installs must never silently download a
 * database engine at runtime (offline-first + supply-chain). Downloads are
 * only for developer zero-setup runs that explicitly allow them.
 */
export function shouldAllowMysqlDownload(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MEDORA_NO_MYSQL_DOWNLOAD === "1") return false;
  if (env.MEDORA_DESKTOP_MODE === "1") return false;
  if (env.NODE_ENV === "production" && process.platform === "win32") return false;
  return true;
}

function resolveMysqldPath(): Promise<string | null> {
  const explicit = process.env.MEDORA_MYSQLD_BIN;
  if (explicit) {
    if (fs.existsSync(explicit)) return Promise.resolve(explicit);
    warn(`MEDORA_MYSQLD_BIN is set but the file does not exist: ${explicit}`);
  }
  const local = findHighestVersionDir(MYSQL_CACHE_DIR);
  if (local) return Promise.resolve(local);
  const sharedCache = findHighestVersionDir(path.join(os.tmpdir(), "mysqlmsn", "binaries"));
  if (sharedCache) {
    const versionDir = path.basename(path.resolve(path.dirname(path.dirname(path.dirname(sharedCache)))));
    const destination = path.join(MYSQL_CACHE_DIR, versionDir);
    fs.mkdirSync(MYSQL_CACHE_DIR, { recursive: true });
    try {
      fs.symlinkSync(path.dirname(path.dirname(path.dirname(sharedCache))), destination, "dir");
    } catch {
      /* already linked or copy not critical */
    }
    return Promise.resolve(sharedCache);
  }
  if (!shouldAllowMysqlDownload()) {
    warn("no bundled MySQL/MariaDB binary found and runtime download is disabled (standalone mode)");
    return Promise.resolve(null);
  }
  return downloadMysqlBinary();
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

function tcpProbe(port: number, timeoutMs = 750): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function selectProbe(port: number): Promise<boolean> {
  try {
    const conn = await createConnection({ host: "127.0.0.1", port, user: "root", password: "", connectTimeout: 1500 });
    await conn.query("SELECT 1");
    await conn.end();
    return true;
  } catch {
    return false;
  }
}

function prepareLinuxLibraries(): void {
  if (process.platform !== "linux") return;
  if (!fs.existsSync(VENDOR_LIB_DIR)) return;
  const current = process.env.LD_LIBRARY_PATH ?? "";
  if (!current.split(":").includes(VENDOR_LIB_DIR)) {
    process.env.LD_LIBRARY_PATH = current ? `${VENDOR_LIB_DIR}:${current}` : VENDOR_LIB_DIR;
  }
}

function mysqldArguments(mysqldPath: string, port: number): string[] {
  const basedir = path.resolve(path.dirname(path.dirname(mysqldPath)));
  const args = [
    "--no-defaults",
    `--basedir=${basedir}`,
    `--datadir=${MYSQL_DATA_DIR}`,
    `--lc-messages-dir=${path.join(basedir, "share")}`,
    `--tmpdir=${path.join(DATA_DIR, "tmp")}`,
    `--port=${port}`,
    "--bind-address=127.0.0.1",
    "--mysqlx=OFF",
    "--skip-name-resolve",
    `--pid-file=${path.join(DATA_DIR, "mysqld.pid")}`,
  ];
  if (process.platform === "win32") {
    args.push("--console");
  } else {
    args.push(`--socket=${path.join(DATA_DIR, "mysql.sock")}`);
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      args.push("--user=root");
    }
  }
  return args;
}

async function initializeDataDirectory(mysqldPath: string): Promise<void> {
  if (fs.existsSync(path.join(MYSQL_DATA_DIR, "mysql"))) return; // already initialized
  fs.mkdirSync(MYSQL_DATA_DIR, { recursive: true });
  // mysqld requires tmpdir to exist before initialization.
  fs.mkdirSync(path.join(DATA_DIR, "tmp"), { recursive: true });
  const basedir = path.resolve(path.dirname(path.dirname(mysqldPath)));
  const args = [
    "--no-defaults",
    `--basedir=${basedir}`,
    `--datadir=${MYSQL_DATA_DIR}`,
    `--lc-messages-dir=${path.join(basedir, "share")}`,
    `--tmpdir=${path.join(DATA_DIR, "tmp")}`,
    "--initialize-insecure",
  ];
  if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() === 0) {
    args.push("--user=root");
  }
  log("initializing the embedded database data directory (first boot only)…");

  // `--initialize-insecure` creates only `root@localhost`. Later we start the
  // server with `--skip-name-resolve`, under which TCP clients connecting from
  // 127.0.0.1 do NOT match the `localhost` host — so provide an explicit
  // `root@127.0.0.1` account via the server init file.
  const initFile = path.join(DATA_DIR, "init.sql");
  fs.writeFileSync(
    initFile,
    "CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '';\n"
      + "GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;\n"
      + "FLUSH PRIVILEGES;\n",
    "utf8"
  );
  args.push(`--init-file=${initFile}`);

  const result = spawnSync(mysqldPath, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  if (result.status !== 0) {
    const output = `${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`;
    throw new Error(`mysqld --initialize-insecure failed: ${output.slice(-2000)}`);
  }
  log("data directory initialized");
}

async function pickPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startEmbeddedMysql(): Promise<number> {
  // The vendored libaio/libnuma must be visible before mysql-memory-server
  // test-launches a freshly downloaded mysqld, otherwise first boot fails
  // on Linux systems without system libaio1 installed.
  prepareLinuxLibraries();
  const mysqldPath = await resolveMysqldPath();
  if (!mysqldPath) {
    throw new Error(
      "No embedded MySQL/MariaDB binary is available and standalone mode does not download one at runtime. Install a complete MEDORA package with bundled MariaDB, or set DATABASE_URL to an existing MySQL server."
    );
  }

  // Reuse a previously started embedded server when its port is still live.
  const portFile = path.join(DATA_DIR, "mysql.port");
  if (fs.existsSync(portFile)) {
    const previousPort = Number(fs.readFileSync(portFile, "utf8").trim());
    if (Number.isFinite(previousPort) && previousPort > 0 && (await selectProbe(previousPort))) {
      log(`reusing the embedded MySQL server already listening on port ${previousPort}`);
      return previousPort;
    }
  }

  await initializeDataDirectory(mysqldPath);
  fs.mkdirSync(path.join(DATA_DIR, "tmp"), { recursive: true });

  const port = await pickPort();
  const logFile = path.join(DATA_DIR, "mysqld.out.log");
  const out = fs.openSync(logFile, "a");
  log(`starting embedded MySQL on port ${port} (logs: ${RUNTIME_DIR_NAME}/mysqld.out.log)…`);
  const proc = spawn(mysqldPath, mysqldArguments(mysqldPath, port), {
    stdio: ["ignore", out, out],
    env: process.env,
  });
  runningHandle = { port, proc };
  proc.once("exit", (code) => {
    if (runningHandle?.proc === proc) runningHandle = null;
    if (code && code !== 0) warn(`embedded MySQL exited with code ${code}; see ${logFile}`);
  });

  // Wait for readiness.
  const deadline = Date.now() + 90_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break;
    if (await selectProbe(port)) {
      ready = true;
      break;
    }
    await sleep(500);
  }
  fs.closeSync(out);
  if (!ready) {
    throw new Error(`embedded MySQL did not become ready; check ${logFile}`);
  }

  fs.writeFileSync(portFile, String(port), "utf8");
  const conn = await createConnection({ host: "127.0.0.1", port, user: "root", password: "" });
  await conn.query("CREATE DATABASE IF NOT EXISTS `medora` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
  await conn.end();
  return port;
}

export async function stopEmbeddedDatabase(): Promise<void> {
  const handle = runningHandle;
  runningHandle = null;
  if (!handle) return;
  const { port, proc } = handle;
  if (proc && proc.exitCode === null) {
    log("stopping the embedded MySQL server…");
    const mysqladmin = path.resolve(path.dirname(proc.spawnfile), "mysqladmin");
    if (fs.existsSync(mysqladmin)) {
      spawnSync(mysqladmin, ["--no-defaults", `--port=${port}`, "--host=127.0.0.1", "--user=root", "shutdown"], {
        stdio: "ignore",
        env: process.env,
        timeout: 15_000,
      });
    } else {
      proc.kill("SIGTERM");
    }
    await Promise.race([
      new Promise<void>((resolve) => proc.once("exit", () => resolve())),
      sleep(15_000).then(() => proc.kill("SIGKILL")),
    ]);
    log("embedded MySQL stopped");
  }
}

// ---------------------------------------------------------------------------
// Schema bootstrap and first-run seeding
// ---------------------------------------------------------------------------

async function applyJurisdictionRepair(): Promise<void> {
  // Mirrors scripts/run-test-database-migrations.ts: a known historical drift
  // where three tables are missing the jurisdictionId column after
  // migrations. Fail-closed repair, safe to re-run.
  const url = process.env.DATABASE_URL as string;
  const conn = await createConnection({ uri: url, multipleStatements: false });
  try {
    const tables = ["branches", "customer_profiles", "call_tickets"] as const;
    const hasColumn = async (table: string) => {
      const [rows] = await conn.query(
        `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'jurisdictionId'`,
        [table]
      );
      return Number((rows as Array<{ count: number }>)[0]?.count ?? 0) === 1;
    };
    for (const table of tables) {
      if (!(await hasColumn(table))) {
        await conn.query(`ALTER TABLE \`${table}\` ADD \`jurisdictionId\` int`);
        log(`applied jurisdiction repair: ${table}.jurisdictionId`);
      }
    }
    // Attendance-mobile columns lived only in scripts/attendance-mobile.sql;
    // fresh installs lack them and mobile check-in fails. Add if missing.
    const attendanceColumns: Record<string, string> = {
      checkInLat: "DECIMAL(9,6) NULL",
      checkInLng: "DECIMAL(9,6) NULL",
      checkOutLat: "DECIMAL(9,6) NULL",
      checkOutLng: "DECIMAL(9,6) NULL",
      deviceId: "VARCHAR(128) NULL",
      deviceModel: "VARCHAR(80) NULL",
      biometricMethod: "VARCHAR(40) NULL",
      biometricVerifiedAt: "TIMESTAMP NULL",
      geofenceStatus: "VARCHAR(20) NULL",
      distanceMeters: "INT NULL",
      serverReceivedAt: "TIMESTAMP NULL",
      riskFlags: "VARCHAR(255) NULL",
    };
    for (const [column, definition] of Object.entries(attendanceColumns)) {
      const [rows] = await conn.query(
        `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_attendance' AND COLUMN_NAME = ?`,
        [column],
      );
      if (Number((rows as Array<{ count: number }>)[0]?.count ?? 0) !== 1) {
        await conn.query(
          `ALTER TABLE \`employee_attendance\` ADD \`${column}\` ${definition}`,
        );
        log(`applied attendance repair: employee_attendance.${column}`);
      }
    }
    // delivery_drivers from migration 0060 lacks user_id/created_at that
    // the delivery router selects/inserts.
    const driverColumns: Record<string, string> = {
      user_id: "INT NULL",
      created_at: "DATETIME NULL DEFAULT CURRENT_TIMESTAMP",
    };
    for (const [column, definition] of Object.entries(driverColumns)) {
      const [rows] = await conn.query(
        `SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delivery_drivers' AND COLUMN_NAME = ?`,
        [column],
      );
      if (Number((rows as Array<{ count: number }>)[0]?.count ?? 0) !== 1) {
        await conn.query(`ALTER TABLE \`delivery_drivers\` ADD \`${column}\` ${definition}`);
        log(`applied delivery repair: delivery_drivers.${column}`);
      }
    }
  } finally {
    await conn.end();
  }
}

function runSeedScript(script: string, args: string[] = []): boolean {
  const scriptPath = path.join(ROOT, "scripts", script);
  if (!fs.existsSync(scriptPath)) {
    warn(`seed script not found, skipping: scripts/${script}`);
    return false;
  }
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10 * 60_000,
  });
  const output = `${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`.trim();
  if (output) log(output.split("\n").slice(-6).join("\n"));
  if (result.status !== 0) {
    warn(`seed script failed (exit ${result.status}): scripts/${script}`);
    return false;
  }
  return true;
}

async function applyPasswordResetsIfConfigured(): Promise<void> {
  // One-time admin/superadmin password reset (see role-accounts-provisioning).
  // Fail-soft and never logs passwords; operator deletes the env var after.
  const raw = process.env.MEDORA_PASSWORD_RESET_JSON;
  if (!raw || !raw.trim()) return;
  const { resets, errors } = parsePasswordResetsJson(raw);
  for (const error of errors) warn(error);
  if (!resets.length) return;
  try {
    const conn = await createConnection({ uri: process.env.DATABASE_URL as string });
    try {
      await applyPasswordResets(
        resets,
        async (sql, params = []) => (await conn.query(sql, params as never[]))[0],
        log,
        warn,
      );
    } finally {
      await conn.end();
    }
  } catch {
    warn("password reset from MEDORA_PASSWORD_RESET_JSON failed to connect; continuing boot");
  }
}

async function provisionRoleAccountsIfConfigured(): Promise<boolean> {
  // Creates only missing accounts; existing passwords are never reset, so
  // this is safe to run on every boot. Two configuration routes:
  //  - MEDORA_ROLE_ACCOUNTS_JSON: inline JSON (managed hosts like Render,
  //    where no accounts file can be placed) — provisioned in-process.
  //  - MEDORA_ROLE_ACCOUNTS_FILE: path to a medora-role-accounts.json file,
  //    provisioned via scripts/provision-role-accounts.mjs.
  // Fail-soft: bad JSON/config logs a warning and boot continues.
  let ok = true;
  const rawJson = process.env.MEDORA_ROLE_ACCOUNTS_JSON;
  if (rawJson && rawJson.trim()) {
    const { accounts, errors } = parseRoleAccountsJson(rawJson);
    for (const error of errors) warn(error);
    if (accounts.length) {
      try {
        const conn = await createConnection({ uri: process.env.DATABASE_URL as string });
        try {
          const result = await provisionRoleAccounts(
            accounts,
            async (sql, params = []) => (await conn.query(sql, params as never[]))[0],
            log,
            warn,
          );
          if (result.failed.length) ok = false;
        } finally {
          await conn.end();
        }
      } catch {
        warn("role-account provisioning from MEDORA_ROLE_ACCOUNTS_JSON failed to connect; continuing boot");
        ok = false;
      }
    } else if (errors.length) {
      ok = false;
    }
  }
  const accountsFile = process.env.MEDORA_ROLE_ACCOUNTS_FILE;
  if (accountsFile && fs.existsSync(accountsFile)) {
    ok = runSeedScript("provision-role-accounts.mjs", ["--file", accountsFile]) && ok;
  }
  return ok;
}


/**
 * TiDB Cloud (MySQL-compatible) does not support CREATE TRIGGER, which
 * migration 0059 uses for insurance-claim audit rows. In TiDB mode we apply
 * the same migration files statement-by-statement, skipping trigger
 * creation; the app works, only those DB-level audit rows are not generated.
 * Applied migrations are tracked in `medora_migrations` so restarts and
 * Render redeploys (ephemeral filesystem) stay idempotent.
 */
export function isTiDbDatabaseUrl(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MEDORA_DB_TIDB === "1") return true;
  try {
    return new URL(url).hostname.endsWith(".tidbcloud.com");
  } catch {
    return false;
  }
}


/**
 * Split a migration file into individual SQL statements.
 *
 * TiDB Cloud rejects multi-statement queries server-side (errno 8130,
 * "multi-statement query is disabled") regardless of the client's
 * multipleStatements flag, and several hand-written migrations contain
 * multiple statements inside one `-->` statement-breakpoint block
 * (0047, 0061, ...). The TiDB path must therefore execute statements
 * one by one. This scanner is quote/comment aware: semicolons inside
 * quoted strings/identifiers, line comments and block comments
 * do not split, and backslash / doubled-quote escapes are
 * honoured inside string literals.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  const push = () => {
    // Strip Drizzle breakpoint markers: `--> statement-breakpoint` is not
    // valid SQL (TiDB errno 1064) and must never reach the server.
    const trimmed = current
      .replace(/^[ \t]*-->[ \t]*statement-breakpoint[ \t]*\r?$/gm, "")
      .trim();
    // Drop chunks that are only comments/whitespace.
    const withoutComments = trimmed
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*(--|#).*$/gm, "")
      .trim();
    if (withoutComments) statements.push(trimmed);
    current = "";
  };
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1] ?? "";
    // Drizzle breakpoint marker: a separator, never SQL. Skip the whole
    // marker (quote handling below keeps marker-like string content safe).
    if (sql.startsWith("--> statement-breakpoint", i)) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (ch === "-" && next === "-" && /\s/.test(sql[i + 2] ?? " ")) {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === "#") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      current += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "\\" && ch !== "`") { j += 2; continue; }
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) { j += 2; continue; }
          j += 1;
          break;
        }
        j += 1;
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }
    if (ch === ";") {
      current += ch;
      push();
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  push();
  return statements;
}

function isCreateTriggerStatement(statement: string): boolean {
  const withoutLeadingComments = statement
    .replace(/^(\s*(--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)\s*)+/, "")
    .trimStart();
  return /^CREATE\s+TRIGGER/i.test(withoutLeadingComments);
}

/**
 * Crash-resume tolerance: if power/process dies mid-migration, the tag is
 * not recorded and the file re-runs on next boot. Statements that already
 * landed must not brick the install: duplicate table/column/index and
 * dropping an already-dropped column/key are treated as applied. Every
 * other error still fails closed.
 */
export function isIdempotentMigrationError(statement: string, code: string | undefined): boolean {
  const sql = statement.replace(/^(\s*(--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)\s*)+/, "").trimStart();
  if (code === "ER_TABLE_EXISTS_ERROR" && /^CREATE\s+TABLE/i.test(sql)) return true;
  if (code === "ER_DUP_FIELDNAME" && /^ALTER\s+TABLE/i.test(sql) && /\bADD\b/i.test(sql)) return true;
  if (code === "ER_DUP_KEYNAME" && (/^CREATE\s+(UNIQUE\s+)?INDEX/i.test(sql) || (/^ALTER\s+TABLE/i.test(sql) && /\bADD\b/i.test(sql)))) return true;
  if (code === "ER_CANT_DROP_FIELD_OR_KEY" && /^ALTER\s+TABLE/i.test(sql) && /\bDROP\b/i.test(sql)) return true;
  if (code === "ER_BAD_TABLE_ERROR" && /^DROP\s+TABLE/i.test(sql)) return true;
  return false;
}

async function applyMigrationsSplit(
  url: string,
  options: { skipTriggers: boolean },
): Promise<void> {
  const journal = JSON.parse(
    fs.readFileSync(path.join(ROOT, "drizzle", "meta", "_journal.json"), "utf8"),
  ) as { entries: Array<{ tag: string }> };
  const conn = await createConnection({ uri: url, multipleStatements: false });
  try {
    await conn.query(
      "CREATE TABLE IF NOT EXISTS `medora_migrations` (`tag` varchar(255) PRIMARY KEY, `appliedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    );
    const [rows] = await conn.query("SELECT `tag` FROM `medora_migrations`");
    const applied = new Set((rows as Array<{ tag: string }>).map((r) => r.tag));
    if (applied.size === 0) {
      // Existing installs migrated by Drizzle's own migrator only have
      // `__drizzle_migrations` (one row per applied journal entry, in
      // order). Backfill so already-applied migrations never re-run.
      const [tables] = await conn.query(
        "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__drizzle_migrations'",
      );
      if (Number((tables as Array<{ count: number }>)[0]?.count ?? 0) === 1) {
        const [countRows] = await conn.query(
          "SELECT COUNT(*) AS count FROM `__drizzle_migrations`",
        );
        const appliedCount = Number(
          (countRows as Array<{ count: number }>)[0]?.count ?? 0,
        );
        for (const entry of journal.entries.slice(0, appliedCount)) {
          await conn.query("INSERT IGNORE INTO `medora_migrations` (`tag`) VALUES (?)", [
            entry.tag,
          ]);
          applied.add(entry.tag);
        }
        if (appliedCount > 0) {
          log(`backfilled ${appliedCount} applied migrations from __drizzle_migrations`);
        }
      }
    }
    for (const entry of journal.entries) {
      if (applied.has(entry.tag)) continue;
      const sql = fs.readFileSync(path.join(ROOT, "drizzle", `${entry.tag}.sql`), "utf8");
      // TiDB rejects multi-statement queries (errno 8130) and mysql2
      // without multipleStatements rejects them on plain MySQL too
      // (errno 1064, seen on a fresh embedded install at 0061): execute
      // one statement at a time even when a breakpoint block holds several.
      for (const statement of splitSqlStatements(sql)) {
        if (options.skipTriggers && isCreateTriggerStatement(statement)) {
          warn(`TiDB: skipping unsupported CREATE TRIGGER in ${entry.tag}`);
          continue;
        }
        try {
          await conn.query(statement);
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (!isIdempotentMigrationError(statement, code)) throw error;
          warn(`migration ${entry.tag}: already applied (${code}), resuming`);
        }
      }
      await conn.query("INSERT IGNORE INTO `medora_migrations` (`tag`) VALUES (?)", [entry.tag]);
      log(`migration applied: ${entry.tag}`);
    }
  } finally {
    await conn.end();
  }
}


/**
 * Demo/test account removal (user instruction: no demo account at all).
 * Deactivates any credential that is a known demo login — username
 * demo/test, or the legacy default admin/admin — and revokes its sessions.
 * Safety guard: never deactivate the last remaining active credential, so a
 * sole-admin install is not locked out; it logs a warning instead. The real
 * admin (generated/changed password) and role accounts are untouched.
 */
export async function deactivateDemoCredentials(url: string): Promise<number> {
  const conn = await createConnection({ uri: url });
  try {
    const [tables] = await conn.query(
      "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'internal_credentials'",
    );
    if (Number((tables as Array<{ count: number }>)[0]?.count ?? 0) !== 1) return 0;
    const [rows] = await conn.query(
      "SELECT id, userId, username, passwordHash FROM `internal_credentials` WHERE active = 1",
    );
    const creds = rows as Array<{ id: number; userId: number; username: string; passwordHash: string }>;
    const isDemo = (c: { username: string; passwordHash: string }) =>
      ["demo", "test", "demo-admin", "test-admin"].includes(c.username.toLowerCase()) ||
      (c.username.toLowerCase() === "admin" && verifyInternalPassword("admin", c.passwordHash));
    const demos = creds.filter(isDemo);
    if (!demos.length) return 0;
    if (creds.length - demos.length < 1) {
      warn("demo credential present but it is the only active login; refusing to lock out the install — set MEDORA_ADMIN_PASSWORD and re-provision");
      return 0;
    }
    for (const demo of demos) {
      await conn.query("UPDATE `internal_credentials` SET active = 0 WHERE id = ?", [demo.id]);
      await conn.query(
        "UPDATE `internal_sessions` SET revokedAt = NOW() WHERE userId = ? AND revokedAt IS NULL",
        [demo.userId],
      ).catch(() => undefined);
      log(`deactivated demo/test credential: ${demo.username}`);
    }
    return demos.length;
  } finally {
    await conn.end();
  }
}

/**
 * Demo delivery-driver removal: older first-boot seeding inserted a demo
 * driver (exact name + phone 01000000000, status available) that could be
 * auto-assigned real orders. Seeding no longer creates it; on every boot
 * deactivate that exact row if present. Safety: exact name AND phone AND
 * active only — a real driver (different name, even same phone) is never
 * touched, nothing is deleted (order history keeps its driver reference),
 * and any failure is fail-soft so boot is never blocked by this cleanup.
 * Idempotent: later boots match zero rows.
 */
export async function deactivateDemoDeliveryDriver(url: string): Promise<number> {
  let conn: Awaited<ReturnType<typeof createConnection>> | null = null;
  try {
    conn = await createConnection({ uri: url });
    const [tables] = await conn.query(
      "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delivery_drivers'",
    );
    if (Number((tables as Array<{ count: number }>)[0]?.count ?? 0) !== 1) return 0;
    const [result] = await conn.query(
      "UPDATE `delivery_drivers` SET active = 0, status = 'offline' WHERE phone = '01000000000' AND name_ar = 'سائق التوصيل التجريبي' AND active = 1",
    );
    const affected = Number((result as { affectedRows?: number }).affectedRows ?? 0);
    if (affected > 0) log(`deactivated seeded demo delivery driver (${affected} row${affected === 1 ? "" : "s"})`);
    return affected;
  } catch (error) {
    warn(`demo delivery driver deactivation skipped: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
    return 0;
  } finally {
    await conn?.end().catch(() => undefined);
  }
}

async function databaseAlreadyProvisioned(url: string): Promise<boolean> {
  const conn = await createConnection({ uri: url });
  try {
    const [rows] = await conn.query(
      "SELECT COUNT(*) AS count FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'internal_credentials'",
    );
    if (Number((rows as Array<{ count: number }>)[0]?.count ?? 0) !== 1) return false;
    const [creds] = await conn.query("SELECT COUNT(*) AS count FROM `internal_credentials`");
    return Number((creds as Array<{ count: number }>)[0]?.count ?? 0) > 0;
  } finally {
    await conn.end();
  }
}

async function bootstrapSchemaAndSeedData(): Promise<void> {
  const url = process.env.DATABASE_URL as string;
  log("applying database migrations…");
  // Always use the split-statement migrator: Drizzle's migrator sends each
  // breakpoint block as one query, and blocks holding several statements
  // (0059, 0061, ...) fail on a fresh MySQL install (errno 1064).
  await applyMigrationsSplit(url, { skipTriggers: isTiDbDatabaseUrl(url) });
  await applyJurisdictionRepair();
  await deactivateDemoCredentials(url);
  await deactivateDemoDeliveryDriver(url);

  const markerPath = path.join(DATA_DIR, BOOTSTRAP_MARKER);
  // The marker lives on local disk, which is ephemeral on hosts like Render.
  // If the database already has credentials, it was provisioned before:
  // never re-run first-boot seeding (it would reset the admin password).
  if (fs.existsSync(markerPath) || (await databaseAlreadyProvisioned(url))) {
    await provisionRoleAccountsIfConfigured();
    await applyPasswordResetsIfConfigured();
    return;
  }

  log("first boot: provisioning the administrative account and reference data…");
  process.env.MEDORA_ADMIN_USERNAME = process.env.MEDORA_ADMIN_USERNAME || "admin";
  if (!process.env.MEDORA_ADMIN_PASSWORD) {
    // No demo/default password: generate a strong initial password and store
    // it in the private data directory (never logged, never committed).
    const generated = randomBytes(18).toString("base64url");
    process.env.MEDORA_ADMIN_PASSWORD = generated;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const secretPath = path.join(DATA_DIR, "initial-admin-password.txt");
      fs.writeFileSync(secretPath, `username: ${process.env.MEDORA_ADMIN_USERNAME}
password: ${generated}
`, { mode: 0o600 });
      log(`initial admin password generated and stored privately at ${secretPath} — change it after first login`);
    } catch {
      warn("could not store the generated initial admin password; set MEDORA_ADMIN_PASSWORD explicitly");
    }
  }

  const provisioned = runSeedScript("provision-medora.mjs", process.env.MEDORA_SEED_DRUGS === "0" ? [] : ["--drugs", path.join(ROOT, "data", "egyptian-drugs.csv")]);
  const rbacSeeded = runSeedScript("seed-rbac-and-roles.mjs");
  const deliverySeeded = runSeedScript("seed-delivery-zones.mjs");
  const accountsProvisioned = await provisionRoleAccountsIfConfigured();
  await applyPasswordResetsIfConfigured();

  if (!(provisioned && rbacSeeded && deliverySeeded && accountsProvisioned)) {
    // Do not mark bootstrap complete: the next boot must retry the failed
    // seed steps instead of leaving a half-provisioned database behind.
    warn("first-boot provisioning incomplete; will retry on next boot");
    return;
  }
  fs.writeFileSync(markerPath, new Date().toISOString(), "utf8");
  log("first-boot provisioning complete");
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Prepare the runtime environment before any server code touches the
 * database. With `DATABASE_URL` configured it applies migrations and
 * first-run seeding against that external database (idempotent; set
 * MEDORA_SKIP_BOOTSTRAP=1 to manage schema/seeding externally). Otherwise it
 * boots (or reuses) the embedded MySQL server, migrates the schema, and
 * seeds first-run data.
 */
/**
 * Standalone/desktop defaults: local encrypted backups without S3.
 * Only in desktop mode and only when the operator configured neither S3
 * nor a local backup directory; hosted deployments stay fail-closed.
 * The backup key is generated once into the private data dir (0600);
 * Electron passes its safeStorage-encrypted key via env instead.
 */
export function applyDesktopBackupDefaults(env: NodeJS.ProcessEnv = process.env, dataDir: string = DATA_DIR): void {
  if (env.MEDORA_DESKTOP_MODE !== "1") return;
  if (!env.MEDORA_BACKUP_LOCAL_DIR && !env.S3_BUCKET) {
    env.MEDORA_BACKUP_LOCAL_DIR = path.join(path.dirname(dataDir), "backups");
  }
  if (env.MEDORA_BACKUP_LOCAL_DIR) fs.mkdirSync(env.MEDORA_BACKUP_LOCAL_DIR, { recursive: true });
  if (!env.MEDORA_BACKUP_ENCRYPTION_KEY) {
    fs.mkdirSync(dataDir, { recursive: true });
    const keyPath = path.join(dataDir, "backup-encryption-key");
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf8").trim();
      if (/^[a-fA-F0-9]{64}$/.test(existing)) env.MEDORA_BACKUP_ENCRYPTION_KEY = existing;
    }
    if (!env.MEDORA_BACKUP_ENCRYPTION_KEY) {
      const key = randomBytes(32).toString("hex");
      fs.writeFileSync(keyPath, key, { mode: 0o600 });
      env.MEDORA_BACKUP_ENCRYPTION_KEY = key;
      log("generated a stable local backup encryption key (private data directory)");
    }
  }
}

export async function prepareRuntimeEnvironment(): Promise<EmbeddedDatabaseInfo> {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  ensureJwtSecret();
  applyDesktopBackupDefaults();
  if (process.env.DATABASE_URL) {
    if (process.env.MEDORA_SKIP_BOOTSTRAP !== "1") {
      await bootstrapSchemaAndSeedData();
    }
    return { mode: "external", port: null, dataDir: null };
  }
  const port = await startEmbeddedMysql();
  process.env.DATABASE_URL = `mysql://root@127.0.0.1:${port}/medora`;
  await bootstrapSchemaAndSeedData();
  return { mode: "embedded", port, dataDir: MYSQL_DATA_DIR };
}
