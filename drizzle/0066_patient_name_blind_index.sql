-- 0066: patient name blind index (P1). Keyed HMAC 1/2/3-gram tokens of the
-- folded patient name so name search works beyond the latest-1000 decrypt
-- scan without storing any plaintext name fragment. Existing patients are
-- backfilled lazily by the patients search (decrypt server-side, insert
-- tokens) and new registrations write tokens in the same transaction.
-- Single TiDB-compatible statement, no triggers.
CREATE TABLE IF NOT EXISTS healthcare_patient_name_tokens (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patientId INT NOT NULL,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  tokenHash VARCHAR(64) NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY healthcare_patient_name_tokens_patient_token_idx (patientId, tokenHash),
  INDEX healthcare_patient_name_tokens_scope_token_idx (organizationId, branchId, tokenHash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
