# Phase 3 — Patient registration UI (report, uncommitted)

Base: `b087f05` in `repo-patient`. Not pushed, not committed.

## Audit findings (before)
- `healthcarePatients.fullNameEncrypted`/`dateOfBirthEncrypted` were written
  AES-256-GCM but **never decrypted anywhere**; the UI showed only the MRN
  dropdown ("does not display a name"). No registration form existed
  (roadmap audit item 1).
- `createPatient`/`patients` required only org+branch membership
  (`assertEgyptScope`) — any member incl. auditor could register/list.
- No audit log for patient creation or listing.
- Weak validation: any DOB string, any national ID/phone, untrimmed name/MRN,
  no duplicate checks (MRN unique index would throw a raw DB error).
- `nationalIdHash`/`phoneHash` were bare SHA-256 — dictionary-attackable
  for 14-digit IDs / 11-digit phones.

## Implemented
- **Shared validation** `shared/patient-registration.ts` (client + server,
  identical): Arabic/Latin full name (≥2 names), MRN pattern + uppercase,
  real ISO DOB (not future, ≥1900), Egyptian national ID (14 digits,
  century 2/3, embedded birthdate valid and matching DOB), Egyptian mobile
  normalization (+20/0020/0, 010/011/012/015), Arabic-Indic digit
  normalization, consent pending/granted. Error codes localized ar/en
  (`PATIENT_REGISTRATION_MESSAGES`).
- **Server crypto** `server/domain/patient-registration.ts`: AES-256-GCM
  encrypt/decrypt (fail-closed `null` per tampered row, ciphertext never
  returned), keyed HMAC-SHA256 lookup hashes for national ID/phone with
  legacy bare-SHA256 fallback on search/duplicate checks.
- **RBAC** `assertPatientRegistrar`: Egypt scope + branch membership +
  org role in {owner, org_admin, clinical_lead, operations_manager, staff};
  compliance_officer/auditor excluded from patient names. Global admin
  keeps the pre-existing bypass.
- **`patients`**: optional `search` (MRN, folded Arabic/Latin name,
  exact national ID/mobile via hash) + `limit`; returns decrypted
  `fullName` server-side only; audit `healthcare_patients_listed`
  (count only, never the search term).
- **`createPatient`**: shared validation, duplicate MRN (branch) and
  duplicate national ID (organization) → `CONFLICT` with stable codes,
  insert + audit `healthcare_patient_registered` in one transaction,
  `ER_DUP_ENTRY` mapped to the same conflict.
- **UI** (`EgyptHealthcareWorkspace`, ar/en + RTL): registration form with
  localized validation and duplicate errors, patient list + search
  (name, MRN, sex, consent, registration date), name shown in
  appointment/billing/foundation selectors.

## Verification
- `tsc --noEmit`: clean.
- Targeted: `server/patient-registration.test.ts` (10),
  egypt-healthcare router contract (12), workspace contract (21) — pass.
- Full vitest suite: 944 passed, 8 skipped (270 files passed, 1 skipped).
- No live DB/browser verification (no MySQL in this clone); contract +
  unit tests only. `node_modules` was symlinked from the sibling clone
  for tooling and removed afterwards.

## Known limits / follow-ups
- Name search decrypts at most the 1000 most recently updated scoped rows;
  older patients are still findable by MRN / national ID / mobile.
- Encryption key still derived from `JWT_SECRET` (`jwt-derived-v1`) for
  backward compatibility; dedicated `CLINICAL_ENCRYPTION_KEY` needs a
  re-encryption migration. Legacy lookup hashes need a re-hash migration
  to drop the bare-SHA256 fallback.
- Audit hash-chain read-then-insert can race under concurrent writers
  (pre-existing pattern, also used by appointment audits).
- DOB is stored encrypted but intentionally not displayed in the list.
- Duplicate-national-ID check is organization-wide, so a registrar learns
  that the ID exists somewhere in the org (not which branch).
