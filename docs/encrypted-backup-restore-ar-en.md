# MEDORA | Encrypted Scheduled Backup & Restore Drill
## النسخ الاحتياطي المجدول المشفّر وتجربة الاستعادة

Implemented 2026-12-28 (format `MEDORA-BACKUP-V2`). This replaces the old
plaintext, silently-truncated JSON export and the Manus-Forge-only schedule
that never ran on Render.

تم التنفيذ في 2026-12-28 (صيغة `MEDORA-BACKUP-V2`) بديلًا عن التصدير النصي
القديم المقتطع بصمت وعن جدولة Manus Forge التي لم تعمل على Render أصلًا.

## How it works | كيف يعمل

- **Encryption | التشفير:** AES-256-GCM envelope (gzip inside), random IV per
  run, scope bound as additional authenticated data. A sidecar
  `*.manifest.json` holds only counts, per-table SHA-256 checksums, total
  records and size — never row data. Patient data exists only inside the
  encrypted envelope; never in git or logs.
- **Export | التصدير:** all critical tables — 122 since the P0a expansion
  (was 17): organization, branches, users (profile/role only), memberships,
  branch users, NDA acceptances, RBAC permissions/roles/grants, products,
  catalog, inventory, sales + sale items + returns, held invoices, tax
  invoices/templates, promotions, suppliers, purchase orders + lines, goods
  receipts + lines, procurement, customers/CRM/loyalty, patients, encounters,
  appointments, referrals, facilities, beds, admissions, clinical orders,
  e-prescriptions + lines, prescription intakes, insurance members/requests/
  claims + lines/payer contracts/preauthorizations/remittances/appeals,
  hospital billing, GAHAR, employees/attendance/leave, HR contracts/shifts/
  reviews, ledger accounts/entries, fiscal periods, cost centers, expenses,
  inter-branch transfers, cashier shifts/closures, call centre, customer
  care, delivery zones/drivers/orders/tracking, WhatsApp opt-ins/messages,
  notifications, reports, compliance/jurisdiction reference, GP-MAX, backup
  policies/runs and audit/decision/authentication logs. Child tables without
  an organization column (sale items, e-prescription lines, claim lines, PO
  lines, ...) are scoped through their parent row; a branch-scoped backup
  includes org-wide rows (`branchId IS NULL`) but never other branches.
  Read in primary-key chunks — TiDB-safe single-table SELECTs, no triggers,
  no multi-statement. No silent truncation: exceeding
  `MEDORA_BACKUP_MAX_BYTES` fails the run loudly (`backup-too-large`)
  instead of producing a partial backup.
  Never exported: internal credentials (password hashes), sessions,
  password-reset tokens, ICD-11 reference (re-seeded), AI-review scaffold
  tables (no migration creates them) and device sync state. `users.openId`
  and any password/secret/token/session/signature/task-uid/file-url column
  is excluded at SELECT time. Lookup/integrity hashes (phoneHash,
  nationalIdHash, recordHash) are kept for restore dedupe/audit continuity.
  Known gaps: `delivery_drivers.user_id/created_at` and attendance
  geo/biometric columns are not in the Drizzle schema, so they are not
  exported; accounts must be re-provisioned after a restore (no password
  hashes in backups, by design).
  | **التصدير:** كل الجداول الحرجة — 122 جدولًا منذ توسعة P0a (كانت 17) —
  شاملة المستخدمين (بدون بيانات دخول) والصلاحيات وبنود المبيعات وأوامر
  الشراء والوصفات والسريري والضريبي والتأمين والموارد البشرية وموافقات
  ورسائل واتساب. لا تُصدَّر أبدًا كلمات السر أو الجلسات أو رموز الاستعادة.
- **Storage | التخزين:** S3-compatible object storage when the `S3_*`
  variables are set; otherwise a private local directory
  (`MEDORA_BACKUP_LOCAL_DIR`, mode 0700/0600) for desktop/self-hosted.
  ⚠️ Render Free disk is ephemeral — local fallback there is **not** a
  durable backup. On Render, configure S3-compatible storage (any provider
  with an S3 API and a private bucket).
- **Retention | الاحتفاظ:** after each successful run, verified backups of
  the same policy older than `retentionDays` are deleted (envelope +
  sidecar) and marked `retention-expired`. The newest verified backup is
  never pruned, even past retention.
- **Access | الصلاحية:** platform admin or organization owner/org_admin
  only. Policy creation, manual runs, failures, offline-export URL issue
  and restore drills are written to the audit log (codes/counts only).

## Environment variables | متغيرات البيئة (names only — never commit values)

| Variable | Required | Meaning |
|---|---|---|
| `MEDORA_BACKUP_ENCRYPTION_KEY` | **Yes** | 32-byte key, base64 or hex. Generate: `openssl rand -base64 32` |
| `S3_ENDPOINT` / `S3_BUCKET_NAME` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | On Render | Private S3-compatible bucket |
| `S3_REGION` | No | Defaults to `auto` |
| `MEDORA_BACKUP_LOCAL_DIR` | Desktop/self-hosted alternative | Private local backup directory |
| `MEDORA_BACKUP_SCHEDULER` | No | `off` disables the in-process scheduler |
| `MEDORA_BACKUP_SCHEDULER_INTERVAL_MINUTES` | No | Tick interval, 5–60, default 15 |
| `MEDORA_BACKUP_CHUNK_ROWS` | No | Export chunk size, 100–5000, default 1000 |
| `MEDORA_BACKUP_MAX_BYTES` | No | Payload cap, default 256 MB (fits 512 MB Render) |

> 🔑 **Key warning | تحذير المفتاح:** without `MEDORA_BACKUP_ENCRYPTION_KEY`
> backups **fail closed** — nothing is stored in plaintext and the admin UI
> says so honestly. If the key is lost, existing backups are unrecoverable
> by design. Store a copy outside the server (password manager / sealed
> envelope). Rotating the key means old backups still need the old key —
> keep retired keys until their backups expire.
>
> بدون المفتاح تفشل النسخ بأمان ولا يُحفظ شيء بنص واضح. فقدان المفتاح يعني
> استحالة استعادة النسخ الحالية بالتصميم. احفظ نسخة من المفتاح خارج الخادم،
> وعند تدويره احتفظ بالمفتاح القديم حتى تنتهي صلاحية نسخه.

## Scheduling honesty (Render Free) | صدق الجدولة على Render المجاني

The scheduler runs **inside** the web process (tick every 15 minutes,
30 s after boot). Render Free sleeps when idle, so:

- If the service is awake at the policy's cron minute, the backup runs then.
- If it was asleep, the first wake **more than 24 h after the last attempt**
  runs one catch-up backup automatically (idempotent per 6 h bucket).
- If nobody opens the app and no external ping wakes it for days, no backup
  runs during that sleep — that is a platform limit, not a silent success.
  An uptime monitor (e.g. Better Stack) pinging `/healthz` every few
  minutes keeps it awake enough for the daily window; a paid always-on
  instance removes the caveat entirely.

المجدول يعمل داخل عملية الويب. Render المجاني ينام عند الخمول: إن كان
مستيقظًا في دقيقة الجدولة نُفذت النسخة، وإن نام نُفذت نسخة تعويضية عند أول
استيقاظ بعد أكثر من 24 ساعة من آخر محاولة. إن لم يستيقظ أيامًا فلن تعمل نسخة
أثناء النوم — هذا حدّ المنصة وليس نجاحًا صامتًا. مراقبة خارجية تنادي
`/healthz` دوريًا تُبقيه مستيقظًا بما يكفي.

## Restore drill (dry-run) | تجربة الاستعادة

Admin UI → Backups → **Restore drill (dry-run)** on any verified V2 run, or
the `backup.restoreDrill` API with `{ runId, mode: "dry-run" }`. It fetches
the envelope, checks the stored SHA-256, decrypts with the env key,
verifies manifest counts/checksums and scope, and scratch-validates every
row's organization/branch scope **in memory**. It never writes to the live
database (`liveDatabaseTouched: false`) and the drill is audit-logged.
Run it after activation and monthly; record date/result/operator.

من واجهة الإدارة ← النسخ ← «تجربة استعادة (dry-run)»: تجلب النسخة، تتحقق من
البصمة، تفك التشفير، تتحقق من الأعداد وبصمات الجداول والنطاق في الذاكرة
فقط، ولا تكتب أبدًا في قاعدة البيانات الحية. نفّذها بعد التفعيل وشهريًا.

## Real restore | الاستعادة الحقيقية

There is deliberately **no API that overwrites live data**. A real restore
is a supervised runbook operation requiring a separate explicit confirmation
flag/approval from the owner, in this order:

1. Restore-drill the chosen backup first (above) and record the result.
2. Decrypt into an isolated scratch database (never production first),
   apply migrations, run tenant-boundary + totals checks
   (`docs/backup-restore-runbook-ar-en.md` acceptance table).
3. Only with the owner's explicit written go-ahead, promote the scratch
   database or replay rows into production during a maintenance window,
   keeping the pre-restore database snapshot until sign-off.
4. Rotate any credentials that existed in the restored era; audit-log the
   restore with operator, backup run id and checksum.

لا توجد واجهة برمجية تستبدل البيانات الحية عمدًا. الاستعادة الحقيقية عملية
خاضعة للإشراف بموافقة صريحة منفصلة من المالك: تجربة أولًا، ثم قاعدة معزولة
وفحوص قبول، ثم الترقية في نافذة صيانة فقط.

## Activation checklist | قائمة التفعيل

1. Generate the key (`openssl rand -base64 32`), save it outside the server.
2. Set `MEDORA_BACKUP_ENCRYPTION_KEY` + the four `S3_*` variables on Render
   (dashboard only — never in git).
3. Redeploy, open Backups as owner/admin: activation card must show
   encryption ✓ and storage S3.
4. Create the daily Online policy, press **Run now**, confirm a verified
   run with size + record count.
5. Run the restore drill on it and record the result.

## Default policy + admin password reset (2026-12-28 fix)

- If encryption + storage are configured but **zero active policies** exist,
  the scheduler now creates the recommended daily Online policy automatically
  for the first organization/branch (opt out: `MEDORA_BACKUP_DEFAULT_POLICY=off`).
  It then appears in the Backups UI for **Run now** / restore drill, and the
  catch-up run fires after ~10 minutes awake if never attempted. Policy
  creation from the UI is idempotent and now surfaces a safe driver error
  code (`backup-policy-create-failed:<code>`) instead of a generic message.
- Lost `admin`/`superadmin` passwords: set
  `MEDORA_PASSWORD_RESET_JSON='{"resets":[{"username":"admin","password":"<new>"},{"username":"superadmin","password":"<new>"}]}'`
  on the server, restart once (hash replaced, lockout cleared, sessions
  revoked; only these two usernames are allowed, missing accounts are not
  created), verify login, then **delete the env var**.

إذا كان التشفير والتخزين مضبوطين ولا توجد أي سياسة نشطة، ينشئ المجدول سياسة
Online اليومية تلقائيًا (للإيقاف: `MEDORA_BACKUP_DEFAULT_POLICY=off`)، وتظهر في
واجهة النسخ للتشغيل الفوري وتجربة الاستعادة. ولإعادة تعيين كلمتي سر
`admin`/`superadmin` فقط: اضبط `MEDORA_PASSWORD_RESET_JSON` على الخادم، أعد
التشغيل مرة، تحقق من الدخول، ثم احذف المتغير.
