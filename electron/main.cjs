/**
 * MEDORA desktop (Electron) — local-first standalone shell.
 *
 * Responsibilities of this shell ONLY:
 *  - single instance, splash screen, first-run Local/Remote picker
 *  - start the bundled MariaDB (loopback, dynamic port) in local mode
 *  - start the MEDORA server in-process (loopback, dynamic port)
 *  - health-check a configured remote server and fall back to local
 *  - keep local secrets encrypted with safeStorage (DPAPI on Windows)
 *  - graceful shutdown of the server and MariaDB
 *
 * Schema migrations, seeding, RBAC and account provisioning are owned
 * exclusively by the server bootstrap (server/_core/embedded-database.ts),
 * exactly as on the hosted deployment. This shell never migrates, never
 * seeds, and never creates a default admin/admin account: a fresh local
 * install gets a generated initial admin password shown once (and kept in
 * the encrypted secret store).
 *
 * Data layout:
 *  - Installed (NSIS): %APPDATA%/MEDORA (Electron userData)
 *  - Portable:         <portable exe folder>/MedoraData
 * Both hold runtime/ (MariaDB data), .medora-data/ (server state),
 * backups/ (local encrypted backups) and server.json (mode settings).
 */
const { app, BrowserWindow, dialog, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const DB_NAME = "medora_local";
const DB_USER = "medora_local";
const DEFAULT_SERVER_URL = "https://medora-health-care-eco-system.onrender.com";

let dbProcess = null;
let dbPort = null;
let dbPasswordValue = null;
let mainWindow = null;
let splashWindow = null;
let quitting = false;
let remoteFallbackUsed = false;

// Portable builds keep ALL data beside the executable so the folder can be
// moved/copied as one unit; installed builds use the per-user app data dir.
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || "";
if (portableDir) {
  try { app.setPath("userData", path.join(portableDir, "MedoraData")); } catch { /* keep default */ }
}

function dataRoot() { return app.getPath("userData"); }
function runtimeRoot() { return path.join(dataRoot(), "runtime"); }
function dbData() { return path.join(runtimeRoot(), "mariadb", "data"); }
function serverDataDir() { return path.join(runtimeRoot(), ".medora-data"); }
function settingsPath() { return path.join(dataRoot(), "server.json"); }
function secretsPath() { return path.join(runtimeRoot(), "secrets.json"); }

function bundledMariaDbRoot() { return path.join(process.resourcesPath || "", "mariadb"); }
function executable(name) { return path.join(bundledMariaDbRoot(), "bin", name); }
function bundledMariaDbAvailable() {
  return fs.existsSync(executable("mariadbd.exe")) && fs.existsSync(executable("mariadb-install-db.exe"));
}

/* ---------------- encrypted local secret store (safeStorage/DPAPI) ------- */

function readSecrets() {
  try { return JSON.parse(fs.readFileSync(secretsPath(), "utf8")); } catch { return {}; }
}
function writeSecrets(secrets) {
  fs.mkdirSync(runtimeRoot(), { recursive: true });
  fs.writeFileSync(secretsPath(), JSON.stringify(secrets, null, 2), { mode: 0o600 });
}
function secretGet(name) {
  const entry = readSecrets()[name];
  if (!entry) return null;
  if (entry.encrypted && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(entry.value, "base64")); } catch { return null; }
  }
  return entry.value || null; // legacy/plaintext fallback (file is 0600)
}
function secretSet(name, value) {
  const secrets = readSecrets();
  if (safeStorage.isEncryptionAvailable()) {
    secrets[name] = { encrypted: true, value: safeStorage.encryptString(value).toString("base64") };
  } else {
    console.warn("[medora] safeStorage unavailable; secret stored in 0600 file only");
    secrets[name] = { encrypted: false, value };
  }
  writeSecrets(secrets);
}
function secretGetOrCreate(name, bytes = 32) {
  let value = secretGet(name);
  if (!value) {
    value = crypto.randomBytes(bytes).toString("base64url");
    secretSet(name, value);
  }
  return value;
}
function dbPassword() {
  if (dbPasswordValue) return dbPasswordValue;
  let value = secretGet("databasePassword");
  if (!value) {
    // Migrate the legacy plaintext database.json if present.
    try {
      const legacy = JSON.parse(fs.readFileSync(path.join(runtimeRoot(), "database.json"), "utf8"));
      if (legacy.password) value = legacy.password;
    } catch { /* fresh install */ }
  }
  if (!value) value = crypto.randomBytes(24).toString("base64url");
  secretSet("databasePassword", value);
  try { fs.rmSync(path.join(runtimeRoot(), "database.json"), { force: true }); } catch { /* ignore */ }
  dbPasswordValue = value;
  return value;
}

/* ---------------- settings: Local / Remote picker ------------------------ */

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), "utf8")); } catch { return null; }
}
function writeSettings(settings) {
  fs.mkdirSync(dataRoot(), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), { mode: 0o600 });
}
/** Returns {mode, serverUrl, configured}. Env always wins. */
function configuredMode() {
  if (process.env.MEDORA_SERVER_URL !== undefined) {
    const value = process.env.MEDORA_SERVER_URL.trim();
    return value === "" || value === "local"
      ? { mode: "local", serverUrl: "", configured: true }
      : { mode: "remote", serverUrl: value.replace(/\/+$/, ""), configured: true };
  }
  if (process.env.MEDORA_MODE === "local" || process.env.MEDORA_MODE === "remote") {
    return { mode: process.env.MEDORA_MODE, serverUrl: DEFAULT_SERVER_URL, configured: true };
  }
  const settings = readSettings();
  if (settings) {
    if (settings.mode === "local") return { mode: "local", serverUrl: "", configured: true };
    if (settings.mode === "remote") {
      return { mode: "remote", serverUrl: String(settings.serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, ""), configured: true };
    }
    if ("serverUrl" in settings) { // legacy format
      const value = String(settings.serverUrl ?? "").trim();
      return value === "" || value === "local"
        ? { mode: "local", serverUrl: "", configured: true }
        : { mode: "remote", serverUrl: value.replace(/\/+$/, ""), configured: true };
    }
  }
  return { mode: "local", serverUrl: "", configured: false };
}

async function pickModeFirstRun() {
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "MEDORA",
    message: "How should MEDORA run on this computer? / كيف يعمل ميدورا على هذا الجهاز؟",
    detail:
      "Local (recommended): everything runs on this PC with its own database and backups; works offline. " +
      "Remote: connect to the central MEDORA server (needs internet; falls back to local if unreachable). " +
      "You can change this later in server.json in the MEDORA data folder.",
    buttons: ["Local / محلي", "Remote / خادم مركزي"],
    defaultId: 0,
    cancelId: 0,
  });
  const settings = response === 1
    ? { mode: "remote", serverUrl: DEFAULT_SERVER_URL }
    : { mode: "local", serverUrl: "" };
  writeSettings(settings);
  return { ...settings, configured: true };
}

/* ---------------- networking helpers ------------------------------------- */

function pickPort(preferred) {
  return new Promise((resolve) => {
    const tryPort = (port) => {
      const server = net.createServer();
      server.once("error", () => (port === 0 ? resolve(0) : tryPort(0)));
      server.listen(port, "127.0.0.1", () => {
        const actual = server.address().port;
        server.close(() => resolve(actual));
      });
    };
    tryPort(preferred);
  });
}

function waitForPort(port, timeoutMs = 60000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      const socket = net.createConnection({ port, host: "127.0.0.1" });
      socket.once("connect", () => { socket.destroy(); resolve(); });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) reject(new Error(`Timed out waiting for 127.0.0.1:${port}`));
        else setTimeout(probe, 250);
      });
    };
    probe();
  });
}

/** GET <serverUrl>/api/health; resolves true only on 200 + {status:"ok"}. */
function healthCheck(serverUrl, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let url;
    try { url = new URL(`${serverUrl}/api/health`); } catch { resolve(false); return; }
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.get(url, { timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; if (body.length > 65536) req.destroy(); });
      res.on("end", () => {
        try { resolve(res.statusCode === 200 && JSON.parse(body).status === "ok"); }
        catch { resolve(false); }
      });
    });
    req.once("timeout", () => { req.destroy(); resolve(false); });
    req.once("error", () => resolve(false));
  });
}

function run(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (c) => { stdout += c.toString(); });
    child.stderr.on("data", (c) => { stderr += c.toString(); });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(command)} exited with code ${code}\n${stderr || stdout}`));
    });
  });
}

/* ---------------- splash -------------------------------------------------- */

function showSplash(status) {
  if (!splashWindow || splashWindow.isDestroyed()) {
    splashWindow = new BrowserWindow({
      width: 460, height: 300, frame: false, resizable: false, show: true,
      backgroundColor: "#0d1b2a", autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;font-family:Segoe UI,Tahoma,sans-serif;background:#0d1b2a;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;gap:12px">
      <div style="font-size:34px;font-weight:700;letter-spacing:2px">MEDORA</div>
      <div id="status" style="font-size:14px;opacity:.85;text-align:center;padding:0 24px"></div></body></html>`;
    splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }
  splashWindow.webContents.executeJavaScript(
    `document.getElementById('status').textContent = ${JSON.stringify(status)}`
  ).catch(() => undefined);
}
function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  splashWindow = null;
}

/* ---------------- local runtime ------------------------------------------- */

function configureEmbeddedRuntime() {
  process.env.MEDORA_APP_ROOT = app.getAppPath();
  process.env.MEDORA_DATA_DIR = serverDataDir();
  process.env.MEDORA_DESKTOP_MODE = "1";
  // Packaged desktop must never silently download a database engine.
  process.env.MEDORA_NO_MYSQL_DOWNLOAD = "1";
  // Local encrypted backups by default (no S3 needed standalone).
  if (!process.env.MEDORA_BACKUP_LOCAL_DIR && !process.env.S3_BUCKET) {
    process.env.MEDORA_BACKUP_LOCAL_DIR = path.join(dataRoot(), "backups");
  }
  fs.mkdirSync(process.env.MEDORA_BACKUP_LOCAL_DIR || path.join(dataRoot(), "backups"), { recursive: true });
  // Secrets live in the safeStorage-encrypted store, passed via env only.
  process.env.JWT_SECRET = process.env.JWT_SECRET || secretGetOrCreate("jwtSecret", 48);
  process.env.AUDIT_SIGNING_KEY = process.env.AUDIT_SIGNING_KEY || secretGetOrCreate("auditSigningKey", 48);
  if (!process.env.MEDORA_BACKUP_ENCRYPTION_KEY) {
    let key = secretGet("backupEncryptionKey");
    if (!key) { key = crypto.randomBytes(32).toString("hex"); secretSet("backupEncryptionKey", key); }
    process.env.MEDORA_BACKUP_ENCRYPTION_KEY = key;
  }
  const accountsCandidates = [
    process.env.MEDORA_ROLE_ACCOUNTS_FILE,
    portableDir && path.join(portableDir, "medora-role-accounts.json"),
    path.join(path.dirname(process.execPath), "medora-role-accounts.json"),
    path.join(dataRoot(), "medora-role-accounts.json"),
  ].filter(Boolean);
  const accountsFile = accountsCandidates.find((candidate) => fs.existsSync(candidate));
  if (accountsFile) process.env.MEDORA_ROLE_ACCOUNTS_FILE = accountsFile;
}

async function initializeDatabase() {
  fs.mkdirSync(runtimeRoot(), { recursive: true });
  const password = dbPassword();
  dbPort = await pickPort(33306);
  const freshDatabase = !fs.existsSync(path.join(dbData(), "mysql"));
  if (freshDatabase) {
    fs.mkdirSync(dbData(), { recursive: true });
    await run(executable("mariadb-install-db.exe"), [
      `--datadir=${dbData()}`, `--port=${dbPort}`, `--password=${password}`, "--silent",
    ]);
  }
  dbProcess = spawn(executable("mariadbd.exe"), [
    `--datadir=${dbData()}`,
    `--port=${dbPort}`,
    "--bind-address=127.0.0.1",
    "--skip-name-resolve",
    "--max_connections=80",
    "--console",
  ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  dbProcess.stdout.on("data", (c) => console.log(`[MariaDB] ${c}`));
  dbProcess.stderr.on("data", (c) => console.log(`[MariaDB] ${c}`));
  dbProcess.once("exit", (code) => console.log(`[MariaDB] exited: ${code}`));
  await waitForPort(dbPort);

  const escaped = password.replace(/'/g, "''");
  const sql = [
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    `CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${escaped}';`,
    `ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${escaped}';`,
    `GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';`,
    "FLUSH PRIVILEGES;",
  ].join(" ");
  await run(executable("mariadb.exe"), [
    "--protocol=tcp", "-h127.0.0.1", `-P${dbPort}`, "-uroot", "-e", sql,
  ], { MYSQL_PWD: password });

  process.env.DATABASE_URL =
    `mysql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(password)}@127.0.0.1:${dbPort}/${DB_NAME}`;
  return { freshDatabase };
}

async function startLocalServer() {
  configureEmbeddedRuntime();
  let freshDatabase = false;
  if (bundledMariaDbAvailable()) {
    showSplash("Starting local database… / جارٍ تشغيل قاعدة البيانات المحلية…");
    ({ freshDatabase } = await initializeDatabase());
  } else if (app.isPackaged) {
    // Fail loudly instead of downloading MySQL at runtime (supply-chain and
    // offline-first requirement). Packaging must bundle MariaDB.
    throw new Error(
      "Bundled MariaDB is missing from this MEDORA package (resources/mariadb). " +
      "Reinstall a complete MEDORA Windows package; MEDORA will not download a database engine at runtime."
    );
  }
  // Fresh local install: generated initial admin password (never admin/admin),
  // kept in the encrypted store and shown once after startup.
  const bootstrapped = fs.existsSync(path.join(serverDataDir(), "bootstrapped-v1"));
  let initialAdminPassword = null;
  if (freshDatabase && !bootstrapped && !process.env.MEDORA_ADMIN_PASSWORD) {
    initialAdminPassword = secretGetOrCreate("initialAdminPassword", 18);
    process.env.MEDORA_ADMIN_USERNAME = process.env.MEDORA_ADMIN_USERNAME || "admin";
    process.env.MEDORA_ADMIN_PASSWORD = initialAdminPassword;
  }
  showSplash("Starting MEDORA… / جارٍ تشغيل ميدورا…");
  const appPort = await pickPort(3000);
  process.env.NODE_ENV = "production";
  process.env.PORT = String(appPort);
  process.env.HOST = "127.0.0.1"; // loopback only; never LAN-exposed by default
  // The server bootstrap owns migrations/seeding/RBAC/accounts from here.
  // Windows absolute paths are not valid ESM specifiers: use a file URL.
  await import(pathToFileURL(path.join(app.getAppPath(), "dist", "index.js")).href);
  // First boot runs all migrations + seeding + drug catalog import before
  // listening, which takes minutes on a fresh install. Poll /api/health
  // patiently instead of giving up after a few seconds.
  const deadline = Date.now() + 8 * 60 * 1000;
  for (;;) {
    if (await healthCheck(`http://127.0.0.1:${appPort}`, 3000).catch(() => false)) break;
    if (Date.now() > deadline) {
      throw new Error("Local MEDORA server did not become healthy within 8 minutes");
    }
    showSplash("Starting MEDORA (first run prepares the database)… / جارٍ تشغيل ميدورا (أول تشغيل يجهّز قاعدة البيانات)…");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return { url: `http://127.0.0.1:${appPort}/`, initialAdminPassword };
}

async function createWindow(url, { remote = false } = {}) {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1100, minHeight: 720,
    show: false, autoHideMenuBar: true, backgroundColor: "#0d1b2a",
    icon: path.join(__dirname, "icon.png"),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.once("ready-to-show", () => { closeSplash(); mainWindow.show(); });
  mainWindow.on("closed", () => { mainWindow = null; });
  if (remote) {
    // HTTP/API failure after load: fall back to the local standalone server.
    mainWindow.webContents.once("did-fail-load", async (_event, errorCode, _desc, validatedURL) => {
      if (quitting || remoteFallbackUsed || errorCode === -3) return; // -3 = aborted
      if (!validatedURL || validatedURL.startsWith("http://127.0.0.1")) return;
      remoteFallbackUsed = true;
      console.error(`Remote load failed (${errorCode}); falling back to local server`);
      try {
        showSplash("Central server unreachable — starting local MEDORA… / الخادم المركزي غير متاح — جارٍ التشغيل المحلي…");
        const local = await startLocalServer();
        await mainWindow.loadURL(local.url);
      } catch (error) {
        console.error(error);
      }
    });
  }
  await mainWindow.loadURL(url);
}

async function boot() {
  showSplash("Starting MEDORA… / جارٍ تشغيل ميدورا…");
  try {
    let config = configuredMode();
    if (!config.configured) config = await pickModeFirstRun();
    if (config.mode === "remote" && config.serverUrl) {
      showSplash("Checking central server… / جارٍ التحقق من الخادم المركزي…");
      if (await healthCheck(config.serverUrl)) {
        await createWindow(`${config.serverUrl}/`, { remote: true });
        return;
      }
      console.error("Central server health check failed; starting embedded local server");
      showSplash("Central server unreachable — starting local MEDORA… / الخادم المركزي غير متاح — جارٍ التشغيل المحلي…");
    }
    const local = await startLocalServer();
    await createWindow(local.url);
    if (process.env.MEDORA_SMOKE_FILE) {
      // CI smoke: report the local URL, stay up briefly for /api/health
      // probing, then quit gracefully (exercises shutdown path too).
      fs.writeFileSync(process.env.MEDORA_SMOKE_FILE,
        JSON.stringify({ ok: true, mode: "local", url: local.url }), "utf8");
      setTimeout(() => app.quit(), 20000);
    }
    if (local.initialAdminPassword && !process.env.MEDORA_SMOKE_FILE) {
      await dialog.showMessageBox({
        type: "info",
        title: "MEDORA — first run / التشغيل الأول",
        message: "Your local administrator account was created.",
        detail:
          `Username: admin\nInitial password: ${local.initialAdminPassword}\n\n` +
          "Save it now and change it after first login. It is also kept encrypted " +
          "in the MEDORA data folder secret store on this computer only.",
      });
    }
  } catch (error) {
    console.error(error);
    closeSplash();
    if (process.env.MEDORA_SMOKE_FILE) { app.exit(1); return; }
    await dialog.showMessageBox({
      type: "error",
      title: "MEDORA",
      message: "MEDORA could not start.",
      detail: String((error && error.stack) || error),
    });
    app.quit();
  }
}

/* ---------------- lifecycle: single instance + graceful shutdown ---------- */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(boot);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    (async () => {
      try {
        if (typeof globalThis.__medoraShutdown === "function") {
          await Promise.race([
            globalThis.__medoraShutdown("electron-quit"),
            new Promise((resolve) => setTimeout(resolve, 10000)),
          ]);
        }
      } catch { /* continue shutdown */ }
      try {
        if (dbProcess && !dbProcess.killed && dbPort) {
          const admin = executable("mariadb-admin.exe");
          if (fs.existsSync(admin)) {
            await Promise.race([
              run(admin, ["--protocol=tcp", "-h127.0.0.1", `-P${dbPort}`, "-uroot", "shutdown"],
                { MYSQL_PWD: dbPasswordValue || "" }).catch(() => undefined),
              new Promise((resolve) => setTimeout(resolve, 10000)),
            ]);
          }
          if (!dbProcess.killed) dbProcess.kill();
        }
      } catch { /* continue shutdown */ }
      app.exit(0);
    })();
  });
}
