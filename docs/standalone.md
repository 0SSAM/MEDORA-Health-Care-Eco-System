# MEDORA Standalone (local-first) — ميدورا المحلي المستقل

## Modes / الأوضاع
- **Local (default, recommended):** Electron starts the bundled MariaDB
  (loopback `127.0.0.1`, dynamic port) and the MEDORA server in-process
  (loopback, dynamic port). Migrations, seeding, RBAC and accounts are
  owned by the server bootstrap — identical to the hosted deployment.
  Works fully offline. / يعمل بالكامل دون إنترنت على الجهاز.
- **Remote:** connects to the central server after a `/api/health` check;
  if unreachable at start or the page fails to load, it falls back to the
  local standalone server for that launch.
- First run shows a Local/Remote picker; the choice is saved in
  `server.json` in the data folder (`{"mode":"local"}` or
  `{"mode":"remote","serverUrl":"https://…"}`). `MEDORA_MODE` /
  `MEDORA_SERVER_URL` env vars override it.

## First login / أول تسجيل دخول
There is **no admin/admin default**. A fresh local install generates a
strong initial `admin` password, shows it once, and keeps it in the
safeStorage-encrypted (DPAPI on Windows) secret store. Change it after
first login. / لا توجد كلمة مرور افتراضية؛ تُولّد كلمة مرور قوية وتُعرض مرة واحدة.

## Data layout / أماكن البيانات
- Installed (NSIS): `%APPDATA%\MEDORA\` — `runtime\` (MariaDB data +
  encrypted secrets), `backups\` (local encrypted backups), `server.json`.
- Portable: `MedoraData\` beside the portable EXE (move the folder as one).
- Secrets (DB password, JWT, audit key, backup key) are encrypted with
  Electron safeStorage/DPAPI where available; never committed or logged.

## Packaging guarantee / ضمان الحزمة
Windows packaging **fails** if bundled MariaDB is absent
(`scripts/electron-before-pack.cjs`); the pinned MariaDB 11.8.6 zip is
SHA-256 verified (`packaging/mariadb-pin.json`,
`scripts/verify-packaging.mjs`). Standalone MEDORA never downloads a
database engine on the user's PC.

## Backups & restore / النسخ والاستعادة
- Local encrypted backups are on by default standalone (no S3 needed);
  offline export downloads the AES-256-GCM envelope directly.
- Restore drill = dry-run. **Real restore** is standalone-only: set
  `MEDORA_ALLOW_REAL_RESTORE=1`, type `RESTORE` in the backup screen.
  It scratch-loads, snapshots the previous generation
  (`__medora_prev_*` tables), then swaps in one transaction with rollback
  on failure. Multi-organization databases are refused.

## Offline / دون اتصال
PWA precaches the hashed release assets; session/catalog/price/stock
snapshots and the POS basket persist on-device (expiring, no patient or
credential data). **Offline checkout is not enabled**: completing sales
offline — especially prescription/controlled/insurance — needs an
explicit legal/operational decision (pharmacy law, e-invoicing,
controlled registers) by the owner. Until then the basket is held and
completed when connectivity returns. / إتمام البيع دون اتصال غير مفعّل
بانتظار قرار قانوني/تشغيلي صريح.

## Known limits / حدود معروفة
- Windows installer is not code-signed (SmartScreen warning expected)
  until a signing certificate is available.
- Real-Windows verification runs in CI smoke (local boot + health +
  shutdown); a manual test on a clean Windows PC is still recommended
  before clinic rollout.
- Android APK is HTTPS-only (no cleartext LAN servers); camera
  permission is requested only for barcode scanning.
