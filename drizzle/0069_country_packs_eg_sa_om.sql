-- 0069: country packs for Egypt / Saudi Arabia / Oman — per-branch tax
-- settings, product tax treatments, e-invoice drafts (manual submission
-- recording only; credential gate NOT_CONFIGURED, Medora never submits
-- to ETA/ZATCA/OTA) and configurable insurance payer records (no
-- eligibility/claim submission to UHIA/CHI/NPHIES or any payer).
-- Money columns use DECIMAL(14,3) so OMR baisa (3dp) is exact.
-- TiDB-compatible, no triggers.
CREATE TABLE IF NOT EXISTS country_tax_settings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  jurisdictionId INT NULL,
  countryCode VARCHAR(2) NOT NULL,
  currencyCode VARCHAR(3) NOT NULL,
  currencyDecimals INT NOT NULL,
  vatRatePercent DECIMAL(5,2) NOT NULL,
  pricesIncludeTax TINYINT NOT NULL DEFAULT 0,
  sellerName VARCHAR(240) NULL,
  sellerTaxNumber VARCHAR(40) NULL,
  eInvoiceProfile ENUM('eta','zatca','ota') NOT NULL,
  verifiedLocally TINYINT NOT NULL DEFAULT 0,
  active TINYINT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY country_tax_settings_scope_country_idx (organizationId, branchId, countryCode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS product_tax_treatments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NULL,
  countryCode VARCHAR(2) NOT NULL,
  productId INT NOT NULL,
  categoryCode VARCHAR(80) NOT NULL,
  treatment ENUM('standard','exempt','zero_rated','out_of_scope') NOT NULL DEFAULT 'standard',
  vatRatePercent DECIMAL(5,2) NULL,
  active TINYINT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY product_tax_treatments_scope_product_idx (organizationId, countryCode, productId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS e_invoice_drafts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  jurisdictionId INT NULL,
  countryCode VARCHAR(2) NOT NULL,
  profile ENUM('eta','zatca','ota') NOT NULL,
  taxInvoiceId INT NULL,
  saleId INT NULL,
  invoiceNumber VARCHAR(80) NOT NULL,
  status ENUM('draft','ready','submitted_externally','accepted','rejected','cancelled') NOT NULL DEFAULT 'draft',
  credentialGate ENUM('not_configured','test_ready','production_ready') NOT NULL DEFAULT 'not_configured',
  currencyCode VARCHAR(3) NOT NULL,
  subtotalNet DECIMAL(14,3) NOT NULL,
  taxAmount DECIMAL(14,3) NOT NULL,
  totalGross DECIMAL(14,3) NOT NULL,
  sellerName VARCHAR(240) NOT NULL,
  sellerTaxNumber VARCHAR(40) NOT NULL,
  buyerName VARCHAR(240) NULL,
  buyerIdMasked VARCHAR(40) NULL,
  buyerIdHash VARCHAR(128) NULL,
  payloadJson TEXT NOT NULL,
  payloadXml TEXT NULL,
  qrPayload TEXT NULL,
  manualExternalReference VARCHAR(240) NULL,
  manualStatusNote TEXT NULL,
  issuedAt TIMESTAMP NOT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY e_invoice_drafts_idempotency_idx (idempotencyKey),
  INDEX e_invoice_drafts_scope_status_idx (organizationId, branchId, countryCode, status),
  INDEX e_invoice_drafts_number_idx (organizationId, invoiceNumber)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS country_payer_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NULL,
  countryCode VARCHAR(2) NOT NULL,
  payerCode VARCHAR(80) NOT NULL,
  payerNameAr VARCHAR(240) NOT NULL,
  payerNameEn VARCHAR(240) NULL,
  payerType ENUM('government','private','tpa') NOT NULL,
  schemeCode VARCHAR(40) NOT NULL,
  memberIdHintAr VARCHAR(240) NULL,
  externalGate ENUM('not_configured','test_ready','production_ready') NOT NULL DEFAULT 'not_configured',
  active TINYINT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY country_payer_profiles_scope_payer_idx (organizationId, countryCode, payerCode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
