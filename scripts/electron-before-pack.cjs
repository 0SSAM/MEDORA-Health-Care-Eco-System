/**
 * electron-builder beforePack gate: a Windows package without bundled
 * MariaDB is incomplete standalone software and must fail packaging,
 * never ship and silently download MySQL on the user's PC.
 * Set MEDORA_ALLOW_NO_MARIADB=1 only for explicit remote-only dev builds.
 */
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function beforePack(context) {
  const platform = context.electronPlatformName;
  if (platform !== "win32") return;
  if (process.env.MEDORA_ALLOW_NO_MARIADB === "1") {
    console.warn("[medora-pack] MEDORA_ALLOW_NO_MARIADB=1: building remote-only package without MariaDB");
    return;
  }
  const root = path.join(context.appDir || process.cwd(), "packaging", "mariadb", "bin");
  for (const exe of ["mariadbd.exe", "mariadb-install-db.exe", "mariadb.exe"]) {
    if (!fs.existsSync(path.join(root, exe))) {
      throw new Error(
        `Packaging aborted: packaging/mariadb/bin/${exe} is missing. ` +
        "Download the pinned MariaDB (packaging/mariadb-pin.json), verify its SHA-256, " +
        "extract it into packaging/mariadb, then rebuild. Standalone MEDORA never downloads a database at runtime."
      );
    }
  }
};
