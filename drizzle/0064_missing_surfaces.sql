-- 0064: surfaces whose tables lived only in orphan/script SQL (finance, attendance-mobile, KPI, ICD-11); fresh installs 500ed without them.
CREATE TABLE IF NOT EXISTS chart_of_accounts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  code VARCHAR(20) NOT NULL,
  nameAr VARCHAR(120) NOT NULL,
  type ENUM('asset','liability','equity','revenue','expense') NOT NULL,
  parentId INT NULL,
  active TINYINT NOT NULL DEFAULT 1,
  UNIQUE KEY coa_org_code (organizationId, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS journal_entries (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  entryDate DATE NOT NULL,
  memo VARCHAR(255) NULL,
  status ENUM('draft','posted','void') NOT NULL DEFAULT 'draft',
  createdByUserId INT NOT NULL DEFAULT 0,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX je_org_date (organizationId, entryDate, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS journal_lines (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  journalEntryId BIGINT NOT NULL,
  accountId INT NOT NULL,
  debit DECIMAL(14,2) NOT NULL DEFAULT 0,
  credit DECIMAL(14,2) NOT NULL DEFAULT 0,
  INDEX jl_entry (journalEntryId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  direction ENUM('in','out') NOT NULL,
  method ENUM('cash','card','transfer','wallet') NOT NULL DEFAULT 'cash',
  amount DECIMAL(14,2) NOT NULL,
  refType VARCHAR(40) NULL,
  refId BIGINT NULL,
  paidAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  createdByUserId INT NOT NULL DEFAULT 0,
  INDEX pay_org (organizationId, direction, paidAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS warehouses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  type ENUM('main','branch','ward','quarantine') NOT NULL DEFAULT 'branch',
  active TINYINT NOT NULL DEFAULT 1,
  UNIQUE KEY wh_unique (organizationId, branchId, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS stock_movements (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  warehouseId INT NOT NULL,
  itemCode VARCHAR(64) NOT NULL,
  batchNo VARCHAR(40) NULL,
  expiryDate DATE NULL,
  qty INT NOT NULL,
  direction ENUM('in','out','transfer_in','transfer_out','adjust') NOT NULL,
  reason VARCHAR(120) NULL,
  refType VARCHAR(40) NULL,
  refId BIGINT NULL,
  movedByUserId INT NOT NULL DEFAULT 0,
  movedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX sm_wh_item (organizationId, warehouseId, itemCode),
  INDEX sm_expiry (expiryDate)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS goods_receipts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  purchaseOrderId BIGINT NOT NULL,
  receivedByUserId INT NOT NULL DEFAULT 0,
  note VARCHAR(255) NULL,
  receivedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX gr_po (purchaseOrderId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS attendance_geofences (
  id INT AUTO_INCREMENT PRIMARY KEY, organizationId INT NOT NULL DEFAULT 1, branchId INT NOT NULL DEFAULT 1,
  name VARCHAR(120) NOT NULL, lat DECIMAL(9,6) NOT NULL, lng DECIMAL(9,6) NOT NULL,
  radiusMeters INT NOT NULL DEFAULT 300, active TINYINT NOT NULL DEFAULT 1,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS attendance_events (
  id INT AUTO_INCREMENT PRIMARY KEY, organizationId INT NOT NULL DEFAULT 1, branchId INT NOT NULL DEFAULT 1,
  employeeProfileId INT NOT NULL, eventType ENUM('check_in','check_out') NOT NULL,
  outcome ENUM('accepted','rejected') NOT NULL, reason VARCHAR(60) NULL,
  punchHash VARCHAR(64) NULL, lat DECIMAL(9,6) NULL, lng DECIMAL(9,6) NULL,
  deviceId VARCHAR(128) NULL, biometricMethod VARCHAR(40) NULL,
  mockLocationAttested TINYINT NOT NULL DEFAULT 0, emulatorAttested TINYINT NOT NULL DEFAULT 0,
  clockSkewSeconds INT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ev_punch (punchHash), KEY idx_ev_date (createdAt)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS kpi_definitions (
  id INT AUTO_INCREMENT PRIMARY KEY, organizationId INT NOT NULL DEFAULT 1, branchId INT NOT NULL DEFAULT 1,
  jurisdictionId INT NOT NULL DEFAULT 0, code VARCHAR(64) NOT NULL,
  nameAr VARCHAR(160), nameEn VARCHAR(160), unit VARCHAR(32), target DECIMAL(12,2), direction ENUM('higher_better','lower_better') DEFAULT 'higher_better',
  active TINYINT NOT NULL DEFAULT 1, createdByUserId INT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kpi_def (organizationId, branchId, code)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS kpi_entries (
  id INT AUTO_INCREMENT PRIMARY KEY, kpiDefinitionId INT NOT NULL, periodFrom DATE NOT NULL, periodTo DATE NOT NULL,
  actualValue DECIMAL(14,4), targetValue DECIMAL(14,4), achievedPct DECIMAL(8,2), status VARCHAR(24),
  snapshotJson TEXT, createdByUserId INT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kpi_ent (kpiDefinitionId, periodFrom, periodTo)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS icd11_codes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(16) NOT NULL UNIQUE,
  title_en VARCHAR(512) NOT NULL,
  title_ar VARCHAR(512),
  chapter VARCHAR(32),
  parent_code VARCHAR(16),
  version VARCHAR(128) NOT NULL DEFAULT 'starter',
  release_date DATE,
  source VARCHAR(128),
  uri VARCHAR(512),
  is_starter TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_icd11_title (title_en(64)),
  INDEX idx_icd11_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS delivery_zones (id INT AUTO_INCREMENT PRIMARY KEY, organization_id INT NOT NULL, name_ar VARCHAR(120) NOT NULL, name_en VARCHAR(120) NOT NULL, fee_egp DECIMAL(10,2) NOT NULL DEFAULT '0', min_order_egp DECIMAL(10,2) NOT NULL DEFAULT '0', delivery_time_min INT NOT NULL DEFAULT 45, active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, KEY delivery_zones_org_idx (organization_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS delivery_drivers (id INT AUTO_INCREMENT PRIMARY KEY, organization_id INT NOT NULL, user_id INT, name_ar VARCHAR(120) NOT NULL, phone VARCHAR(20) NOT NULL, vehicle_type VARCHAR(32) NOT NULL DEFAULT 'motorcycle', status VARCHAR(16) NOT NULL DEFAULT 'offline', active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, KEY delivery_drivers_org_idx (organization_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS delivery_orders (id INT AUTO_INCREMENT PRIMARY KEY, organization_id INT NOT NULL, order_id INT, customer_name VARCHAR(120) NOT NULL, customer_phone VARCHAR(20) NOT NULL, address_text VARCHAR(255) NOT NULL, zone_id INT, fee_egp DECIMAL(10,2) NOT NULL DEFAULT '0', status VARCHAR(20) NOT NULL DEFAULT 'created', driver_id INT, scheduled_at DATETIME, completed_at DATETIME, notes VARCHAR(255), created_at DATETIME DEFAULT CURRENT_TIMESTAMP, KEY delivery_orders_org_status_idx (organization_id, status), KEY delivery_orders_org_driver_idx (organization_id, driver_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS delivery_tracking_events (id INT AUTO_INCREMENT PRIMARY KEY, delivery_id INT NOT NULL, event_type VARCHAR(20) NOT NULL, note_ar VARCHAR(255), lat DECIMAL(10,6), lng DECIMAL(10,6), created_at DATETIME DEFAULT CURRENT_TIMESTAMP, KEY delivery_tracking_delivery_idx (delivery_id)) ENGINE=InnoDB;
 CREATE TABLE IF NOT EXISTS gp_max_layers (id INT AUTO_INCREMENT PRIMARY KEY, layerCode VARCHAR(8) NOT NULL UNIQUE, layerNameAr VARCHAR(255) NOT NULL, layerNameEn VARCHAR(255) NOT NULL, description TEXT, sortOrder INT NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS gp_max_checkpoints (id INT AUTO_INCREMENT PRIMARY KEY, layerId INT NOT NULL, code VARCHAR(32) NOT NULL UNIQUE, titleAr VARCHAR(255) NOT NULL, titleEn VARCHAR(255) NOT NULL, category VARCHAR(64), weight INT NOT NULL DEFAULT 1, passingCriteria TEXT, active TINYINT NOT NULL DEFAULT 1, INDEX gp_max_ckpt_layer_idx (layerId));
 CREATE TABLE IF NOT EXISTS gp_max_assessments (id INT AUTO_INCREMENT PRIMARY KEY, organizationId INT NOT NULL, layerCode VARCHAR(8), status VARCHAR(16) NOT NULL DEFAULT 'draft', score INT, summary TEXT, createdAt DATETIME NOT NULL, completedAt DATETIME, INDEX gp_max_assmt_org_idx (organizationId));
 CREATE TABLE IF NOT EXISTS gp_max_recommendations (id INT AUTO_INCREMENT PRIMARY KEY, assessmentId INT NOT NULL, checkpointId INT, priority VARCHAR(4) NOT NULL DEFAULT 'P2', recommendationAr TEXT, recommendationEn TEXT, resolved TINYINT NOT NULL DEFAULT 0, INDEX gp_max_rec_assmt_idx (assessmentId));
