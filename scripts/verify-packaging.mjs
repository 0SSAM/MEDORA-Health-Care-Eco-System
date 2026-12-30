/** Verify pinned MariaDB zip SHA-256 and/or extracted packaging tree. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const pin = JSON.parse(fs.readFileSync("packaging/mariadb-pin.json", "utf8"));
const zip = process.argv[2] || process.env.MARIADB_ZIP;
if (zip) {
  const hash = createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
  if (hash !== pin.sha256) { console.error(`MariaDB SHA-256 mismatch: ${hash} != pinned ${pin.sha256}`); process.exit(1); }
  console.log(`MariaDB ${pin.version} zip SHA-256 verified`);
}
for (const exe of ["mariadbd.exe", "mariadb-install-db.exe", "mariadb.exe"]) {
  const p = path.join("packaging", "mariadb", "bin", exe);
  if (!fs.existsSync(p)) { console.error(`Missing ${p} — packaging would be incomplete standalone`); process.exit(1); }
}
console.log("Bundled MariaDB present for packaging");
