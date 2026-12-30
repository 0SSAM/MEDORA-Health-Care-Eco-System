# MEDORA handover — تسليم المشروع

Last refreshed: 2026-12-30 (P1 phase). This file describes the current
state; dated audit/report files under `docs/` are historical snapshots
(see `docs/README.md`).

## What MEDORA is

Bilingual (Arabic RTL / English) healthcare operations platform for
pharmacies, clinics and hospitals: POS + FEFO inventory, prescriptions
and unified dispensing, insurance claims, finance/GL, HR/people,
customer care + call centre, WhatsApp patient communication, quality
and compliance. ERP + CRM + POS in one codebase (React 19 + tRPC +
Drizzle/MySQL-compatible TiDB).

## Current deployment

- Live: https://medora-health-care-eco-system.onrender.com
  (Render Free, Frankfurt; TiDB Cloud Starter, Frankfurt).
  Demo/pilot grade: the free tier sleeps when idle. Real patient data
  requires a paid, compliant host (PDPL) — not yet done.
- Repository: `0SSAM/MEDORA-Health-Care-Eco-System`, single branch
  `main`; fixes land directly on `main` (no side branches, no
  force-push). Migrations run at boot (`medora_migrations` tracking,
  TiDB-safe statement splitting, triggers skipped on TiDB).
- Release v1.4.0: Android APK, single-file Windows Setup, iOS source
  (iPhone install via the live PWA). Only newest binaries are kept.

## Systems of record (consolidated in P0b/P1)

- Dispensing: one transactional path (`server/domain/unified-dispense.ts`)
  for POS, eRx, intake and manual dispensing — FEFO conditional stock
  decrement, sale + items, draft insurance claim + lines, balanced GL
  journal, `dispense_records` ledger (migration 0065), idempotency.
- Insurance claims: `insurance_claims` + `insurance_claim_lines`
  (egyptHealthcare router). `insurance_requests` = eligibility/preauth
  drafts; `insuranceExecution` = payer-connector readiness only.
  External submission is NOT_CONFIGURED until an accredited connector
  and production credentials exist — nothing is sent to payers.
- Ledger: ERP general ledger (`general_ledger_accounts/entries`) for
  POS, erp.accounting and the finance hub. Legacy
  chart_of_accounts/journal_* tables, the payments cash book and the
  supplier/customer balance subledger are read-only reconciliation
  comparisons (`finance.reconciliation`, `/finance-hub`).
- Patient names: AES-256-GCM encrypted; name search uses an HMAC
  n-gram blind index (`healthcare_patient_name_tokens`, migration
  0066, lazy backfill). National ID / mobile use keyed HMAC lookup.
- Backup: scheduled AES-256-GCM encrypted backup, 124 tables
  (no credentials/sessions/password hashes), restore dry-run verified.
  The encryption key exists only in Render — copy it to a password
  manager (open item).

## Navigation

Workspace modules deep-link at `/pos`, `/operations`, `/finance`,
`/sales` and `/workspace/<module>`; standalone pages (`/delivery`,
`/attendance`, `/kpi`, `/finance-hub`, `/supply`, `/quality`,
`/compliance`, `/icd11`, `/gp-max`, `/whatsapp`, `/admin`) are linked
role-filtered from the sidebar. `/admin` is platform-admin only;
organization managers get a read-only employee directory in People.

## Verification

```bash
pnpm install --frozen-lockfile
pnpm check          # tsc --noEmit
pnpm test           # Vitest (see README badge for current count)
pnpm build          # production build
curl https://medora-health-care-eco-system.onrender.com/healthz
```

## Open items / external blockers (not code-complete)

- WhatsApp production: Meta business verification outcome, publish the
  Meta app, payment method, a new SIM/number dedicated to Medora
  (never the personal number), template approvals, permanent
  system-user token. Test connection already works end-to-end.
- SMTP credentials to activate email password recovery.
- Better Stack uptime monitoring magic link.
- Rotate admin password (was pasted in chat) and other initial
  role-account passwords; copy backup encryption key to a password
  manager.
- Confirm GitHub Actions green; install APK 1.4 over 1.3 and test
  Windows Setup on a real PC.
- Future scoped work: broader offline coverage, compounding BOM stock
  deduction + sterile tracking, external insurance submission
  (connector NOT_CONFIGURED), paid/compliant hosting before real
  patient data.

## Working agreements

- The owner (Hossam) uses only the program screens; server/hosting is
  handled for him. He prefers Egyptian Arabic.
- No usable payment card: hosting/services must have no-card options.
- Never commit secrets; role-account passwords live only in the
  private accounts file, never in GitHub.
