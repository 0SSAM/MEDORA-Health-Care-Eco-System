const { app, BrowserWindow, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { provisionDesktopAdmin } = require("./provision-admin.cjs");

const DB_PORT = 33306;
const APP_PORT = 3000;
const DB_NAME = "medora_local";
const DB_USER = "medora_local";
let dbProcess = null;

function runtimeRoot() {
  return path.join(app.getPath("userData"), "runtime");
}

function dbRoot() {
  return path.join(runtimeRoot(), "mariadb");
}

function dbData() {
  return path.join(dbRoot(), "data");
}

function dbPasswordFile() {
  return path.join(runtimeRoot(), "database.json");
}

function dbPassword() {
  const file = dbPasswordFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8")).password;
  const password = crypto.randomBytes(24).toString("base64url");
  fs.writeFileSync(file, JSON.stringify({ password }, null, 2), { mode: 0o600 });
  return password;
}

function bundledMariaDbRoot() {
  return path.join(process.resourcesPath, "mariadb");
}

function executable(name) {
  return path.join(bundledMariaDbRoot(), "bin", name);
}

function waitForPort(port, host = "127.0.0.1", timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      const socket = net.createConnection({ port, host });
      socket.once("connect", () => { socket.destroy(); resolve(); });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) reject(new Error(`Timed out waiting for ${host}:${port}`));
        else setTimeout(probe, 250);
      });
    };
    probe();
  });
}

function run(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(command)} exited with code ${code}\n${stderr || stdout}`));
    });
  });
}

function bundledMariaDbAvailable() {
  return fs.existsSync(executable("mariadbd.exe"));
}

// Central server the packaged desktop connects to by default. Override with
// MEDORA_SERVER_URL or userData/server.json {"serverUrl": "..."}; set either
// to "local" (or "" in server.json) to run the embedded offline server.
const DEFAULT_SERVER_URL = "https://medora-health-care-eco-system.onrender.com";

function configuredServerUrl() {
  if (process.env.MEDORA_SERVER_URL !== undefined) {
    const value = process.env.MEDORA_SERVER_URL.trim();
    return value === "" || value === "local" ? "" : value.replace(/\/+$/, "");
  }
  try {
    const configPath = path.join(app.getPath("userData"), "server.json");
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if ("serverUrl" in parsed) {
        const value = String(parsed.serverUrl ?? "").trim();
        return value === "" || value === "local" ? "" : value.replace(/\/+$/, "");
      }
    }
  } catch {
    // Ignore malformed local config and fall back to the default server.
  }
  return DEFAULT_SERVER_URL;
}

function configureEmbeddedRuntime() {
  // Packaged app files may live in a read-only install directory, so all
  // writable runtime state (embedded MySQL data, secrets, downloads) goes
  // under the per-user application data directory.
  process.env.MEDORA_APP_ROOT = app.getAppPath();
  process.env.MEDORA_DATA_DIR = path.join(runtimeRoot(), ".medora-data");
  const accountsCandidates = [
    process.env.MEDORA_ROLE_ACCOUNTS_FILE,
    process.env.PORTABLE_EXECUTABLE_DIR && path.join(process.env.PORTABLE_EXECUTABLE_DIR, "medora-role-accounts.json"),
    path.join(path.dirname(process.execPath), "medora-role-accounts.json"),
    path.join(app.getPath("userData"), "medora-role-accounts.json"),
  ].filter(Boolean);
  const accountsFile = accountsCandidates.find(candidate => fs.existsSync(candidate));
  if (accountsFile) process.env.MEDORA_ROLE_ACCOUNTS_FILE = accountsFile;
}

async function initializeDatabase() {
  fs.mkdirSync(runtimeRoot(), { recursive: true });

  const password = dbPassword();
  if (!fs.existsSync(path.join(dbData(), "mysql"))) {
    fs.mkdirSync(dbData(), { recursive: true });
    await run(executable("mariadb-install-db.exe"), [
      `--datadir=${dbData()}`,
      `--port=${DB_PORT}`,
      `--password=${password}`,
      "--silent",
    ]);
  }

  dbProcess = spawn(executable("mariadbd.exe"), [
    `--datadir=${dbData()}`,
    `--port=${DB_PORT}`,
    "--bind-address=127.0.0.1",
    "--skip-name-resolve",
    "--max_connections=80",
    "--console",
  ], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  dbProcess.stdout.on("data", chunk => console.log(`[MariaDB] ${chunk}`));
  dbProcess.stderr.on("data", chunk => console.log(`[MariaDB] ${chunk}`));
  dbProcess.once("exit", code => console.log(`[MariaDB] exited: ${code}`));

  await waitForPort(DB_PORT);

  const sql = [
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    `CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${password.replace(/'/g, "''")}';`,
    `ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${password.replace(/'/g, "''")}';`,
    `GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';`,
    "FLUSH PRIVILEGES;",
  ].join(" ");

  await run(executable("mariadb.exe"), [
    "--protocol=tcp",
    "-h127.0.0.1",
    `-P${DB_PORT}`,
    "-uroot",
    "-e",
    sql,
  ], { MYSQL_PWD: password });

  process.env.DATABASE_URL = `mysql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(password)}@127.0.0.1:${DB_PORT}/${DB_NAME}`;
}

async function migrateDatabase() {
  const { createPool } = require("mysql2/promise");
  const { drizzle } = require("drizzle-orm/mysql2");
  const { migrate } = require("drizzle-orm/mysql2/migrator");
  const pool = createPool(process.env.DATABASE_URL);
  const db = drizzle(pool);
  const migrationsFolder = path.join(app.getAppPath(), "drizzle");
  await migrate(db, { migrationsFolder });
  await pool.end();
}

async function startMedoraServer() {
  process.env.NODE_ENV = "production";
  process.env.PORT = String(APP_PORT);
  // JWT/audit secrets are generated once and persisted by the server
  // bootstrap under MEDORA_DATA_DIR; never rotate them per launch.
  process.env.MEDORA_DESKTOP_MODE = "1";
  await import(path.join(app.getAppPath(), "dist", "index.js"));
  await waitForPort(APP_PORT, "127.0.0.1", 30000);
}

async function createWindow(serverUrl = "") {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0d1b2a",
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  await win.loadURL(serverUrl ? `${serverUrl}/` : `http://127.0.0.1:${APP_PORT}/`);
}

async function boot() {
  try {
    const serverUrl = configuredServerUrl();
    if (serverUrl) {
      // Remote-server mode: the desktop copy is a client of the deployed
      // MEDORA server, exactly like the Android APK. If the central server
      // is unreachable (offline), fall back to the embedded local server so
      // the desktop keeps working; local data stays separate until sync.
      try {
        await createWindow(serverUrl);
        return;
      } catch (remoteError) {
        console.error("Central server unreachable, starting embedded local server:", remoteError);
      }
    }
    configureEmbeddedRuntime();
    if (bundledMariaDbAvailable()) {
      await initializeDatabase();
      await migrateDatabase();
      // Fresh desktop databases receive the real system-manager account once.
      // Existing installations are never reset: changing the password remains a normal account action.
      await provisionDesktopAdmin(process.env.DATABASE_URL);
    }
    // Without a bundled MariaDB the server bootstraps its embedded MySQL
    // (downloaded once, cached under the user data directory), applies
    // migrations, and seeds the admin/RBAC/role accounts itself.
    await startMedoraServer();
    await createWindow();
  } catch (error) {
    console.error(error);
    await dialog.showMessageBox({
      type: "error",
      title: "MEDORA",
      message: "MEDORA could not start.",
      detail: String(error?.stack || error),
    });
    app.quit();
  }
}

app.whenReady().then(boot);
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (dbProcess && !dbProcess.killed) dbProcess.kill();
});
