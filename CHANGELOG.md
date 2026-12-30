# Changelog — سجل التغييرات

All notable changes to MEDORA. Format based on [Keep a Changelog](https://keepachangelog.com/).
Single-branch workflow: all work lands on `main` (no side branches).

## 1.6.0 — 2026-12-30
- Standalone completion: Electron local-first (single-instance, splash,
  Local/Remote picker, dynamic loopback ports, remote health-check fallback,
  safeStorage/DPAPI secrets, portable/installed data layout, graceful
  shutdown); server owns migrations/seeding/RBAC/accounts (Electron migrator
  and admin/admin provisioning removed; generated initial admin password);
  packaging fails without bundled MariaDB (pinned 11.8.6, SHA-256 verified),
  no runtime MySQL download; local encrypted backups by default, local
  offline export without S3, real restore (scratch + prev-generation +
  transactional swap/rollback, standalone-gated); PWA precache manifest of
  hashed assets + update prompt; offline restricted-mode session/catalog/
  basket snapshots (offline checkout blocked pending legal decision);
  Android camera/network permissions, backup/cleartext off, HTTPS-only;
  Windows CI SHA verify + local-boot smoke; migration crash-resume.
- Release 1.6.0 (Android versionCode 7 / 1.6, iOS 1.6 build 7): signed
  `MEDORA-Android-1.6.apk`, single-file `MEDORA-Windows-1.6.0-Setup.exe`
  (bundled MariaDB), `MEDORA-iOS-Source-1.6.zip`. 1087 tests pass, tsc
  clean, prod build OK, local first-boot smoke OK (generated admin login,
  admin/admin rejected). Windows installer not code-signed.
- SHA-256: Android `aeff74414638835d382267eab14ab2f7618e9568b233b1191bf9cebaf3ac2d84`, Windows `3f6781cad0c6ddd72329539521e6c3225c891331ac3bf2b41068c34a7975010b`, iOS source `9f4fde7d917286164611d05d56befef71e1b22e558cda247d7818343e50bf5ae`.

## 1.5.0 — 2026-12-30
- Release 1.5.0 (Android versionCode 6 / versionName 1.5, iOS 1.5 build 6):
  signed `MEDORA-Android-1.5.apk` (same signing key, installs over 1.4),
  single-file `MEDORA-Windows-1.5.0-Setup.exe` (NSIS, no split parts), and
  `MEDORA-iOS-Source-1.5.zip` (source only; iPhone installs the live PWA
  from Safari). Only the newest binaries are kept on releases.
- Since 1.4: unified dispensing (one transactional path for POS/eRx/intake/
  manual), encrypted backup coverage expanded to 127 tables, compounding
  (BOMs, preparation batches with FEFO component deduction and sterile
  tracking), insurance members/appeals/coverage rules and claims
  consolidation, legacy ledger → GL migration with reconciliation, patient
  name blind-index search across the whole branch, and routing/URL sync
  deep-links. Details in the dated entries below.

## 2026-12-30 — Compounding full, insurance CRUD/appeals/coverage, legacy ledger migration
- Compounding: BOM creation from the UI into `erp_boms`/`erp_bom_lines`
  (draft → approved → obsolete), preparation batches (migration `0067`)
  with FEFO stock deduction of every component on start (conditional
  decrement, whole deduction rolls back on shortage), sterile tracking
  (batch/lot unique per branch, preparer/checker four-eyes release,
  beyond-use date enforced, planned → in_preparation → pending_check →
  released → dispensed/expired workflow), admin/manager/pharmacist gate,
  branch scope and hash-chained audit. Rejected batches do not silently
  restock; allocation rows are the audit trail.
- Insurance: members CRUD UI + backend (member reference stored only as
  a keyed HMAC hash; deactivate keeps the row for claims), appeals UI +
  backend (only rejected/partially_approved/approved claims; creating an
  appeal moves the claim to `appealed`, accepting returns it to
  `under_review`), coverage rules UI + update/deactivate backend — all
  wired to `insurance_claims` as system of record. External submission
  and eligibility remain NOT_CONFIGURED; nothing is sent to payers.
- Legacy ledger → GL migration: admin/manager-triggered
  `finance.migrateLegacyLedger` (dry-run preview in Finance Hub),
  idempotent via `legacy_ledger_migrations` markers written in the same
  transaction as the GL rows (re-run posts nothing twice). Posted legacy
  journal entries keep their account codes; unbalanced entries are
  skipped and reported. Historical payments migrate only before an
  admin-confirmed cutoff (payments recorded through the finance router
  already post GL + marker and are always excluded), posting cash 1010
  vs clearing 1990; the 1990 balance stays unallocated until finance
  allocates it with a manual journal. Reconciliation now shows migrated
  totals and the 1990 clearing balance.
- Patient name blind-index backfill can now be triggered explicitly
  (`egyptHealthcare.backfillPatientNameIndex`, registrar-gated).
- Encrypted backup: 124→127 tables (compounding preparations/components
  + legacy ledger migration markers).

## 2026-12-30 — P1: navigation, patient search, insurance & ledger consolidation
- Routing/URL sync: `/pos`, `/operations`, `/finance`, `/sales` and
  `/workspace/<module>` deep-link to their module (not Overview); in-app
  navigation pushes the URL and browser back/forward restores the module.
  `aiInsights` is reachable again (admin/manager, matching the backend
  management-role gate). Compounding is a real workspace (enterprise-ERP
  BOM list/approve/obsolete + cost calculator; BOM stock deduction and
  sterile tracking remain unimplemented and are labelled as such).
  Standalone pages (`/delivery`, `/attendance`, `/kpi`, `/finance-hub`,
  `/supply`, `/quality`, `/compliance`, `/icd11`, `/gp-max`, `/whatsapp`,
  `/admin`) are linked role-filtered from the workspace sidebar.
- People/HR: the employee directory is embedded in the People workspace;
  organization managers (operations_manager) and audit roles can view
  their own organization's directory read-only, while editing roles,
  account creation, password resets and CSV export still require
  member-management privilege. `/admin` stays platform-admin only.
- Patient name search: HMAC 1/2/3-gram blind index
  (`healthcare_patient_name_tokens`, migration `0066`) over the encrypted
  name — no plaintext fragments stored. Legacy patients are backfilled
  lazily on first name search; new registrations write tokens in the
  same transaction; candidates are decrypt-verified and the response
  carries a `truncated` flag. Search now covers the whole branch, not
  the latest 1000 patients. Encrypted backup: 123→124 tables.
- Insurance consolidation: `insurance_claims` + `insurance_claim_lines`
  are the system of record (POS draft claims and their lines are visible
  and transitionable draft→ready→cancelled under a lifecycle state
  machine; payer-side states stay NOT_CONFIGURED-gated). Members,
  pre-authorizations, remittances, payer contracts and connector
  readiness (without credential references) have UI. No external
  submission was invented.
- Ledger consolidation: the finance router reads/writes the ERP general
  ledger (same GL as POS and erp.accounting) for chart of accounts,
  journals, trial balance and cash position (GL 1010); payments post a
  balanced GL journal against clearing account 1990. A reconciliation
  endpoint/UI compares GL vs the legacy journal tables, payments cash
  book and supplier/customer balance subledger.
- Docs: this changelog reordered (newest first), HANDOVER refreshed,
  `docs/README.md` index separating current from historical documents.
- Dependencies: `installers/electron` electron 44.0.0 → 44.9.1
  (same change as dependabot PR #150, applied on main).

## 2026-12-30 — P0b: unified dispensing (توحيد الصرف)
- One transactional dispense path (`server/domain/unified-dispense.ts`) for POS
  `commitSale`, eRx `dispenseLine`, prescription-intake `dispense`, and manual
  `dispensing.recordDispense`: FEFO batch decrement with conditional update
  (POS oversell race fixed), sale + sale_items, draft insurance claim + claim
  lines for insurance payment (external submission stays NOT_CONFIGURED),
  balanced journal in the ERP general ledger (accounts 1010/1020/1130/4010/
  4020 find-or-created per org+branch; no COGS until batch cost exists),
  dispense ledger + audit log, idempotency-key replay/conflict handling.
- Retired the orphan `prescription_dispenses` table and
  `scripts/seed-dispensing.mjs`; new `dispense_records` table via migration
  `0065_unified_dispensing` (also added to encrypted backup: 122→123 tables).
  Dispensing endpoints now require pharmacist/manager/admin; returns reverse
  stock/sale/claim/journal exactly once.
- POS insurance sales require a patient (claim draft); eRx lines must link a
  catalog item/product before dispensing (fail-closed instead of status-only).

## 2026-12-30 — P0a: backup coverage and demo-driver removal
- Encrypted backup expanded 17→122 tables (users/RBAC, lines, clinical,
  tax, insurance, HR, WhatsApp; no credentials/sessions/password hashes),
  child tables scoped via parent, restore dry-run per-table counts.
- Demo driver seeding stopped and the exact demo driver deactivated on
  boot; `seed-delivery` requires `DATABASE_URL` (no hardcoded fallback).

## 2026-08-28 — 4 suggestions executed
- (1) Sync: اختبار عقد محرك المزامنة shared/sync-engine.test.ts (LWW + outbox) — أخضر.
- (2) Seeding حي متحقق: أدوية 25094، صلاحيات 73، مناطق 8، ICD 7512، جداول sync جاهزة.
- (3) GP MAX: مكتبة النقاط 96→144 (18/طبقة) + إعادة زراعة حية.
- (4) Installers: PWA (جارٍ) + سقالة Electron installers/electron (البناء محليًا؛ لا ثنائيات هنا).

## 2026-08-28 — ICD-11 integrated reference data (NLM clinicaltables v3)
- استيعاب فعلي لرموز ICD-11 من واجهة NLM العامة في icd11_codes (is_starter=0)، سكربت scripts/icd11-import-nlm.mjs، تصدير CSV.
- ربط: .env.example (ICD11_SOURCE/ICD11_BASE_URL/ICD_API_*), README, docs/ICD11-DATA-INTEGRATION-2026-08-28.md.

## 2026-08-28 — PWA installable + ICD-11 dataset import path
- PWA: manifest.webmanifest + sw.js + أيقونات 192/512 + ربط index.html/main.tsx (تثبيت كتطبيق + عمل دون اتصال).
- توثيق التركيب: docs/PWA-INSTALL-2026-08-28.md.
- استيراد موسّع لبيانات ICD-11 عند توفر مصدر كامل (HL7 terminology) مع إبقاء المجموعة الابتدائية.

## 2026-08-28 — ICD-11 module + sync execution + full live verification
- إضافة وحدة ICD-11: مخطط drizzle، زراعة (started + full ingest عبر --data)، موجه tRPC (stats/search/getByCode/listChapters)، صفحة /icd11 عربية RTL، ربط e_prescriptions (icd11_code/icd11_version).
- تنفيذ المزامنة: shared/sync-engine.ts (Outbox + LWW)، drizzle/sync-schema.ts، server/routers/sync.ts (pull/push/stats)، scripts/seed-sync.mjs.
- اختبار تحقق بصري حي كامل للمسارات (تسجيل دخول + كل القطاعات + ICD-11 + GP MAX) ولقطات شاشة موثقة.

## [1.1.0] — 2026-08-28

### Added
- **GP MAX growth-audit module (proposals 1–4)**
  - Expanded checkpoint library: 96 checkpoints across layers L0–L7 (`scripts/seed-gp-max.mjs`).
  - KPI calculator: per-layer + overall weighted 0–100 scores (`shared/gp-max-kpi.ts`).
  - tRPC router `gpMax`: `listLayers`, `listCheckpoints`, `runAssessment`, `listAssessments`, `latestAssessment`, `generate30DayPlan`, `resolveRecommendation` (`server/routers/gp-max.ts`).
  - Arabic RTL page `/gp-max` with interactive audit, results, recommendations, and 30-day plan generator (`client/src/pages/GpMax.tsx`).
  - Schema tables `gp_max_*` (DDL in `scripts/seed-gp-max.mjs`).
- **Prescription dispense workflow (closes audit P0 gap, contract-dispensing stage 6)**
  - `dispensing` tRPC router: `recordDispense`, `listDispenses`, `recordReturn`.
  - `prescription_dispenses` table via `scripts/seed-dispensing.mjs`.
- **Docs** — `docs/GP-MAX-EXECUTION-2026-08-28.md`, `docs/DISPENSING-IMPLEMENTATION-2026-08-28.md`, `docs/SYNC-DESIGN-2026-08-28.md` (design only).

### Fixed
- `server/routers/ai-review.ts`: `getDbOrThrow` called itself recursively (infinite recursion at runtime) — now calls `getDb()` from `../db` and checks null.

### Notes
- The original GP MAX sheet (140+ checkpoints) was never provided in this session; the 96-point library is a standard framework replacement and will be superseded when the sheet is ingested.
- Offline-first sync is design-only at this stage.
- Desktop/mobile installers (exe/apk/ipa) still blocked by environment (no Electron / Android SDK / Xcode).

## [1.0.0] — 2026-08-28

### Added
- **Delivery module** — `delivery_zones`, `delivery_drivers`, `delivery_orders`, `delivery_tracking_events`; tRPC router `delivery` (14 procedures) with auto-assignment and full state machine; Arabic RTL UI at `/delivery`; seed for 8 Egyptian zones.
- **Admin account management** — `adminAccount` router: change username/password **admin-only**, uniqueness check, scrypt hashing, session revocation on change.
- **RBAC** — `rbac` router (9 procedures), 73 permissions × 10 roles, `seed-rbac-and-roles.mjs`.
- **AI daily review** — `aiReview` router (5 procedures), 11 reference tables, scores 0–100, Arabic reports, P0–P3 recommendations, daily schedule.
- **Egyptian drug database** — `data/egyptian-drugs.csv` (25,094 records, CC0-1.0) + `scripts/provision-medora.mjs`.
- **Open-source release (MIT)** — `LICENSE`, `docs/OPEN-SOURCE-COMMITMENT-2026-08-28.md`, `package.json` license=MIT, `private` removed.
- **Community & docs** — bilingual `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue/PR templates, audit reports, architecture doc, changelog.
- **CI/CD & installers** — `ci.yml`, `release.yml`, `install.sh` (Linux/macOS), `install.bat` (Windows), `Dockerfile`, `docker-compose.yml`, complete `.env.example`, `engines.node >=22`.

### Changed
- `client/src/pages/ComponentShowcase.tsx`: demo menu item `Subscription` → `Settings`.
- Repository metadata: bilingual description, topics, Issues/Wiki/Projects/Discussions enabled.

## 2026-08-28 — Communication channels (WhatsApp Cloud API + Twilio Programmable Voice)
- feat: WhatsApp channel (webhook verify + inbound messages/statuses, send text/template) — Meta-doc-verified payload shapes.
- feat: Twilio Programmable Voice (dial out via Calls.json, status callbacks, Arabic TwiML dialog, signature verification).
- feat: channel_accounts / channel_messages / channel_calls tables (live-applied) + tRPC config & outbound router.
- feat: inbound WhatsApp auto-creates call tickets linked to matched customer profiles.
- docs: COMMS-INTEGRATION-2026-08-28.md, UI-UX-PRO-MAX-ADOPTION-2026-08-28.md; .env.example keys.

## 2026-08-28 — Mobile attendance (GPS+biometric, server-side anti-tamper) & full KPI modules
- feat: server-authoritative punch policy (geofence/mock/emulator/clock-skew/biometric/duplicate/no-check-in guards) — attendance-tamper-policy.ts
- feat: attendanceMobile tRPC (checkIn/checkOut/today/geofences) + attendance_geofences/attendance_events tables + verified_device source
- feat: KPI full modules — dashboard (9 live KPIs), definitions, entries + kpi_definitions/kpi_entries tables + /kpi UI
- feat: /attendance mobile UI (GPS + biometric toggle, live record); routes wired in App.tsx; policy unit tests (8)
