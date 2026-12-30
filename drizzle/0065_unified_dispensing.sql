-- 0065: unified dispensing ledger (P0b). Replaces the orphan
-- prescription_dispenses table that only existed via
-- scripts/seed-dispensing.mjs, so migration-only deploys no longer 500.
-- Single TiDB-compatible statement, no triggers.
CREATE TABLE IF NOT EXISTS dispense_records (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  jurisdictionId INT NOT NULL,
  source ENUM('pos','erx','intake','manual') NOT NULL,
  status ENUM('dispensed','returned') NOT NULL DEFAULT 'dispensed',
  saleId INT NOT NULL,
  claimId INT NULL,
  journalEntryGroupId VARCHAR(80) NULL,
  patientId INT NULL,
  prescriptionId INT NULL,
  prescriptionLineId INT NULL,
  intakeId INT NULL,
  paymentMethod ENUM('cash','meeza','instapay','insurance') NOT NULL,
  totalAmount DECIMAL(14,2) NOT NULL,
  allocationsJson TEXT NOT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  requestHash VARCHAR(64) NOT NULL,
  dispensedByUserId INT NOT NULL,
  returnedByUserId INT NULL,
  returnedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY dispense_records_idempotency_idx (idempotencyKey),
  INDEX dispense_records_scope_idx (organizationId, branchId, status, createdAt),
  INDEX dispense_records_sale_idx (saleId),
  INDEX dispense_records_prescription_idx (prescriptionId, prescriptionLineId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
