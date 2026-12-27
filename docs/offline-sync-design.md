# Offline-first sync — design and prioritization

Status: Phase 1 implemented (service drafts). Phase 2 foundation in place
(generic sync stream hardened). Broader coverage is future work, scoped below.

## Prioritization rationale (chosen 2026-12-27, user delegated scope)

Ranked by clinic value ÷ risk. A module goes offline only if its record can be
created safely without server state, replayed idempotently, and fully
re-validated server-side (permissions, branch scope, schema) at upload time.

1. **Customer care — new customer registration draft** ✅ implemented.
   Front-desk intake is the most common offline need; a profile draft needs
   no server state to capture and duplicates are prevented by idempotency key.
2. **Call centre — call / request ticket draft** ✅ implemented.
   Appointment *requests*, delivery follow-ups, and callbacks are captured as
   tickets. Actual appointment booking stays online: it needs a patient
   record, facility/clinician, and slot validation against live state.
3. **Reference data viewing** — partial. The confirmed branch is cached
   on-device so draft entry works after an offline reload. Catalog/price
   viewing offline is next (read-only snapshot with staleness label).
4. **Attendance / task notes** — candidate, same draft pattern.
5. **Regulated flows stay online-only**: POS/sales, prescriptions, billing/
   invoices, inventory mutation, clinical encounters. These require live
   validation (stock, jurisdiction/compliance pack, pricing, patient record)
   per `server/domain/offline-policy.ts`. Not weakened without explicit
   product/legal decision.

## How Phase 1 works

- Entry UI: `OfflineDraftComposer` on the customerCare / callCentre pages.
  Saving always writes to the on-device outbox first (online or offline).
- Outbox: IndexedDB (`client/src/lib/offlineQueue.ts`), payload AES-GCM
  encrypted at rest with a non-extractable device key. Clinical/secret keys
  (patient, diagnosis, prescription, token, …) are rejected before queueing;
  contact fields are allowed because of encryption at rest.
- Each draft carries a client-generated idempotency key. The server
  (`erp.offlineDrafts.enqueue`) deduplicates on it, so retries never create
  duplicate records.
- Connectivity: `online`/`offline` events + sync on load. On reconnect the
  Home sync loop uploads each queued draft and, when the device is attested,
  replays it into the real record (`erp.offlineDrafts.replay`) automatically.
  Failed drafts retry up to 5 attempts; conflicts stop for manual review.
- Device trust: replay requires the device-trust context. Encryption at rest
  and app version are properties of the build, session scope is verified by
  the authenticated procedure, and screen lock is explicitly attested by the
  user in the composer. Without attestation, drafts still upload but stay
  queued on the server for manual review — they are never silently applied.
- Status UI: `OfflineStatusIndicator` shows online/offline, local pending,
  blocked/conflict, and server-pending counts, with retry for blocked drafts.
- Server re-validation on replay: payload schema, branch access, organization
  scope, customer/ticket scope. A draft that fails validation is marked
  failed, not applied.

## Phase 2 foundation (generic sync stream)

`server/routers/sync.ts` (push/pull/stats, organization-scoped, LWW) existed
but accepted any entity type. It is now hardened:

- Entity allowlist (`ALLOWED_SYNC_ENTITIES` in
  `server/domain/offline-sync-policy.ts`): `customerCareDraft`,
  `callCentreDraft`, `catalogNote`, `branchAnnouncement`. Regulated entities
  can never travel generic sync.
- Optional per-change `idempotencyKey` with a unique
  `(organization_id, idempotency_key)` index; duplicate pushes are no-ops.
- Pull cursor: `since` timestamp + per-device `last_pulled_at` metadata.

### Remaining for broader offline coverage

1. Client outbox on top of the generic stream (change-log with cursors,
   per-entity conflict rules beyond LWW: server-wins for reference data,
   manual review for service records) — the draft path above covers the
   current modules; the stream is for future multi-device reference sync.
2. Read-only reference snapshots (catalog, prices, branches) with version +
   staleness UI, refreshed on reconnect.
3. Attendance/task-note drafts via the same composer pattern.
4. Device management: registered-device list, revocation, key rotation
   (losing the device key currently drops undecryptable drafts by design).
5. Background sync (service worker / Capacitor background tasks) so upload
   does not depend on the app being open.
6. Offline appointment *booking* and any regulated flow: requires a separate
   product/legal decision plus server-side slot/stock reservation semantics;
   estimated weeks per module, not a configuration change.

Effort estimate: items 1–3 are days-to-a-few-weeks of focused work; item 6 is
a multi-week project per regulated module with compliance review.
