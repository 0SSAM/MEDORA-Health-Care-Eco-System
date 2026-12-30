-- 0067: compounding preparations (sterile tracking + BOM stock deduction
-- allocations) and the legacy-ledger -> GL migration marker table.
-- TiDB-compatible, no triggers. erp_boms/erp_bom_lines (0047) stay the BOM
-- system of record; preparations reference them by id.
CREATE TABLE IF NOT EXISTS compounding_preparations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  bomId INT NOT NULL,
  productId INT NOT NULL,
  batchLot VARCHAR(80) NOT NULL,
  sterile TINYINT NOT NULL DEFAULT 0,
  status ENUM('planned','in_preparation','pending_check','released','rejected','dispensed','expired','cancelled') NOT NULL DEFAULT 'planned',
  batchCount DECIMAL(14,3) NOT NULL DEFAULT 1,
  yieldQuantity DECIMAL(14,3) NOT NULL DEFAULT 0,
  preparedByUserId INT NULL,
  checkedByUserId INT NULL,
  preparedAt TIMESTAMP NULL,
  beyondUseDate TIMESTAMP NOT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  stockDeductedAt TIMESTAMP NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY compounding_preparations_idempotency_idx (idempotencyKey),
  UNIQUE KEY compounding_preparations_lot_idx (organizationId, branchId, batchLot),
  INDEX compounding_preparations_scope_status_idx (organizationId, branchId, status),
  INDEX compounding_preparations_bud_idx (organizationId, branchId, beyondUseDate)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS compounding_preparation_components (
  id INT AUTO_INCREMENT PRIMARY KEY,
  preparationId INT NOT NULL,
  componentProductId INT NOT NULL,
  inventoryBatchId INT NOT NULL,
  batchNumber VARCHAR(80) NOT NULL,
  expiryDate TIMESTAMP NOT NULL,
  requiredQuantity DECIMAL(14,3) NOT NULL,
  deductedQuantity DECIMAL(14,3) NOT NULL DEFAULT 0,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX compounding_components_preparation_idx (preparationId),
  INDEX compounding_components_batch_idx (inventoryBatchId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- One row per migrated legacy source record; the unique key is the
-- idempotency guard so re-running the migration never double-posts.
CREATE TABLE IF NOT EXISTS legacy_ledger_migrations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  sourceType VARCHAR(40) NOT NULL,
  sourceId VARCHAR(80) NOT NULL,
  entryGroupId VARCHAR(80) NOT NULL,
  debitTotal DECIMAL(14,2) NOT NULL DEFAULT 0,
  creditTotal DECIMAL(14,2) NOT NULL DEFAULT 0,
  migratedByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY legacy_ledger_migrations_source_idx (organizationId, sourceType, sourceId),
  INDEX legacy_ledger_migrations_scope_idx (organizationId, branchId, sourceType)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
