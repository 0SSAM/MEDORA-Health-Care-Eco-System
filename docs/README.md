# MEDORA documentation index — فهرس التوثيق

This index separates **current** documents (kept up to date with the
code) from **historical** dated audits/reports. When they disagree,
the code, `CHANGELOG.md`, `HANDOVER.md` and the current documents win.

## Current

| Document | Covers |
| --- | --- |
| [`../README.md`](../README.md) | Product overview, downloads (v1.7.0), quick start |
| [`../CHANGELOG.md`](../CHANGELOG.md) | Release/phase history, newest first (P1, P0b, P0a, …) |
| [`../HANDOVER.md`](../HANDOVER.md) | Current state, systems of record, open items |
| [`architecture.md`](architecture.md) | System architecture |
| [`deployment-render-tidb.md`](deployment-render-tidb.md) | Live deployment (Render + TiDB), migrations at boot |
| [`roadmap-integration-audit-2026-12-27.md`](roadmap-integration-audit-2026-12-27.md) | Phased integration roadmap (P0/P1 derived from it) |
| [`whatsapp-setup-ar.md`](whatsapp-setup-ar.md) | WhatsApp Business API setup (Arabic) |
| [`encrypted-backup-restore-ar-en.md`](encrypted-backup-restore-ar-en.md) | Encrypted backup/restore (165 tables) |
| [`backup-restore-runbook-ar-en.md`](backup-restore-runbook-ar-en.md) | Backup runbook |
| [`password-recovery-email-ar-en.md`](password-recovery-email-ar-en.md) | Email password recovery (needs SMTP) |
| [`offline-sync-design.md`](offline-sync-design.md) | Offline-first outbox/sync design |
| [`operations.md`](operations.md) | Operations notes |
| [`MEDORA-user-manuals-ar-en.md`](MEDORA-user-manuals-ar-en.md) | User manuals (Arabic/English) |
| [`MEDORA-it-admin-owner-guide-ar-en.md`](MEDORA-it-admin-owner-guide-ar-en.md) | IT/admin owner guide |
| [`regulatory-boundaries.md`](regulatory-boundaries.md) | Regulatory boundaries / fail-closed gates |
| [`hospital-operations.md`](hospital-operations.md) | Emergency triage, vitals/MAR, facility ops (0068) |
| [`regional-eg-sa-om.md`](regional-eg-sa-om.md) | EG/SA/OM country packs: tax, identity, e-invoice drafts (0069) |
| [`pharmacy-operations.md`](pharmacy-operations.md) | Pharmacy operations all types EG/SA/OM: safety gates, controlled, recalls, refills (0070) |

## Historical (dated snapshots — do not treat as current state)

Everything else in this folder with a date or audit/report name is a
point-in-time record, kept for provenance: the `2026-08-*` and
`2026-09-*` audits, delivery indexes, capability inventories, GP-MAX /
ICD-11 / sync execution reports, `MASTER-AUDIT-*`,
`CANONICAL_REDEVELOPMENT_AUDIT-*`, `ENTERPRISE-ERP-*`, phase reports,
and research notes. They describe the system as it was on that date;
several gaps they list were closed in P0a/P0b/P1 (see CHANGELOG).

## Conventions

- New current-state documentation goes in the table above.
- New audits/reports get a dated filename and are historical on arrival.
- Secrets never go in docs; credential locations are named, not values.
