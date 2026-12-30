-- 0070: pharmacy completeness for all pharmacy types in EG/SA/OM.
-- Integrated stock ledger/stocktake, patient medication profile + locally
-- verified screening rules, interventions, dispensing queue/final check/
-- counselling/label/will-call, refills/adherence, controlled register,
-- recalls/quarantine, pharmacovigilance, clinical services, formulary,
-- ward/unit-dose requests, supplier invoices (3-way match), price history
-- and substitution records. External authority/payer submission remains
-- NOT_CONFIGURED/manual only. TiDB-compatible, no triggers.

ALTER TABLE products ADD COLUMN genericName VARCHAR(240) NULL;
ALTER TABLE products ADD COLUMN strength VARCHAR(120) NULL;
ALTER TABLE products ADD COLUMN dosageForm VARCHAR(120) NULL;
ALTER TABLE products ADD COLUMN packSize VARCHAR(120) NULL;
ALTER TABLE products ADD COLUMN baseUnit VARCHAR(40) NOT NULL DEFAULT 'unit';
ALTER TABLE products ADD COLUMN dispenseUnit VARCHAR(40) NULL;
ALTER TABLE products ADD COLUMN unitsPerPack DECIMAL(14,3) NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN manufacturer VARCHAR(220) NULL;
ALTER TABLE products ADD COLUMN registrationNumber VARCHAR(120) NULL;
ALTER TABLE products ADD COLUMN countryCode VARCHAR(2) NULL;
ALTER TABLE products ADD COLUMN scheduleClass ENUM('otc','rx','controlled','narcotic','restricted') NOT NULL DEFAULT 'otc';
ALTER TABLE products ADD COLUMN controlledSchedule VARCHAR(80) NULL;
ALTER TABLE products ADD COLUMN storageCondition ENUM('room_temperature','refrigerated','frozen','controlled_room','protect_from_light','other') NOT NULL DEFAULT 'room_temperature';
ALTER TABLE products ADD COLUMN substitutionGroup VARCHAR(160) NULL;
ALTER TABLE products ADD COLUMN therapeuticGroup VARCHAR(160) NULL;
ALTER TABLE products ADD COLUMN ingredientCodesJson TEXT NULL;
ALTER TABLE products ADD COLUMN atcCode VARCHAR(40) NULL;
ALTER TABLE products ADD COLUMN minStock DECIMAL(14,3) NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN maxStock DECIMAL(14,3) NULL;
ALTER TABLE products ADD COLUMN preferredSupplierId INT NULL;
ALTER TABLE products ADD COLUMN costPrice DECIMAL(14,3) NULL;
ALTER TABLE inventory_batches ADD COLUMN status ENUM('available','quarantined','recalled','expired','damaged','returned_to_supplier','disposed') NOT NULL DEFAULT 'available';
ALTER TABLE inventory_batches ADD COLUMN locationCode VARCHAR(80) NULL;
ALTER TABLE inventory_batches ADD COLUMN supplierId INT NULL;
ALTER TABLE inventory_batches ADD COLUMN unitCost DECIMAL(14,3) NULL;
ALTER TABLE inventory_batches ADD COLUMN reservedQuantity DECIMAL(14,3) NOT NULL DEFAULT 0;
ALTER TABLE inventory_batches ADD COLUMN serialTracking INT NOT NULL DEFAULT 0;
ALTER TABLE inventory_batches ADD COLUMN receivedAt TIMESTAMP NULL;
ALTER TABLE prescription_intakes ADD COLUMN patientId INT NULL;
ALTER TABLE prescription_intakes ADD COLUMN prescriberNameEncrypted TEXT NULL;
ALTER TABLE prescription_intakes ADD COLUMN prescriberReferenceHash VARCHAR(128) NULL;
ALTER TABLE prescription_intakes ADD COLUMN prescriptionDate TIMESTAMP NULL;
ALTER TABLE prescription_intakes ADD COLUMN prescriptionSerialHash VARCHAR(128) NULL;
ALTER TABLE e_prescription_lines ADD COLUMN daysSupply INT NULL;
ALTER TABLE e_prescription_lines ADD COLUMN refillsAuthorized INT NOT NULL DEFAULT 0;
ALTER TABLE e_prescription_lines ADD COLUMN refillsUsed INT NOT NULL DEFAULT 0;
ALTER TABLE e_prescription_lines ADD COLUMN substitutionAllowed INT NOT NULL DEFAULT 1;
ALTER TABLE dispense_records ADD COLUMN safetyOverrideReason VARCHAR(1000) NULL;
ALTER TABLE dispense_records ADD COLUMN controlledWitnessUserId INT NULL;
ALTER TABLE dispense_records ADD COLUMN screeningSummaryJson TEXT NULL;
ALTER TABLE compounding_preparations ADD COLUMN patientId INT NULL;
ALTER TABLE compounding_preparations ADD COLUMN prescriptionId INT NULL;
ALTER TABLE compounding_preparations ADD COLUMN labelPayloadJson TEXT NULL;
ALTER TABLE products MODIFY COLUMN officialPrice DECIMAL(12,3) NOT NULL;
ALTER TABLE sales MODIFY COLUMN paymentMethod ENUM('cash','meeza','instapay','insurance','card','bank_transfer','wallet','cod','credit') NOT NULL;
ALTER TABLE held_invoices MODIFY COLUMN paymentMethod ENUM('cash','meeza','instapay','insurance','card','bank_transfer','wallet','cod','credit') NOT NULL;
ALTER TABLE dispense_records MODIFY COLUMN paymentMethod ENUM('cash','meeza','instapay','insurance','card','bank_transfer','wallet','cod','credit') NOT NULL;
CREATE INDEX inventory_batches_status_idx ON inventory_batches (organizationId, branchId, status, expiryDate);

CREATE TABLE IF NOT EXISTS pharmacy_branch_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  pharmacyType ENUM('independent','chain_branch','hospital_inpatient','hospital_outpatient','specialty','online','mail_order','compounding','central_fill','long_term_care','distributor','veterinary','other') NOT NULL DEFAULT 'independent',
  countryCode VARCHAR(2) NOT NULL DEFAULT 'EG',
  currencyCode VARCHAR(3) NOT NULL DEFAULT 'EGP',
  licenseAuthority VARCHAR(240) NULL,
  licenseReferenceMasked VARCHAR(80) NULL,
  licenseReferenceHash VARCHAR(128) NULL,
  licenseExpiresAt TIMESTAMP NULL,
  pharmacistInChargeUserId INT NULL,
  servicesJson TEXT NULL,
  operatingSettingsJson TEXT NULL,
  externalGate ENUM('not_configured','test_ready','production_ready') NOT NULL DEFAULT 'not_configured',
  active INT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY pharmacy_branch_profiles_scope_idx (organizationId, branchId),
  INDEX pharmacy_branch_profiles_type_idx (countryCode, pharmacyType)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS pharmacy_stock_movements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  jurisdictionId INT NULL,
  productId INT NOT NULL,
  batchId INT NULL,
  movementType ENUM('receipt','dispense','return','transfer_in','transfer_out','adjustment','stocktake','quarantine','release','recall','disposal','compounding','ward_issue','supplier_return','opening_balance') NOT NULL,
  quantityDelta DECIMAL(14,3) NOT NULL,
  quantityBefore DECIMAL(14,3) NULL,
  quantityAfter DECIMAL(14,3) NULL,
  unitCost DECIMAL(14,3) NULL,
  sourceType VARCHAR(80) NOT NULL,
  sourceId VARCHAR(120) NOT NULL,
  reason VARCHAR(500) NULL,
  idempotencyKey VARCHAR(200) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY pharmacy_stock_movements_idempotency_idx (idempotencyKey),
  INDEX pharmacy_stock_movements_scope_time_idx (organizationId, branchId, createdAt),
  INDEX pharmacy_stock_movements_product_idx (organizationId, productId, createdAt),
  INDEX pharmacy_stock_movements_batch_idx (batchId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS stocktake_sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  title VARCHAR(220) NOT NULL,
  status ENUM('draft','counting','pending_review','approved','posted','cancelled') NOT NULL DEFAULT 'draft',
  blindCount INT NOT NULL DEFAULT 1,
  startedAt TIMESTAMP NULL,
  approvedByUserId INT NULL,
  approvedAt TIMESTAMP NULL,
  postedAt TIMESTAMP NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY stocktake_sessions_idempotency_idx (idempotencyKey),
  INDEX stocktake_sessions_scope_status_idx (organizationId, branchId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS stocktake_lines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  sessionId INT NOT NULL,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  productId INT NOT NULL,
  batchId INT NOT NULL,
  expectedQuantity DECIMAL(14,3) NOT NULL,
  countedQuantity DECIMAL(14,3) NULL,
  varianceQuantity DECIMAL(14,3) NULL,
  reason VARCHAR(500) NULL,
  countedByUserId INT NULL,
  countedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY stocktake_lines_session_batch_idx (sessionId, batchId),
  INDEX stocktake_lines_scope_idx (organizationId, branchId, sessionId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS patient_medication_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NOT NULL,
  customerProfileId INT NULL,
  allergiesEncrypted TEXT NULL,
  allergyCodesJson TEXT NULL,
  conditionsEncrypted TEXT NULL,
  conditionCodesJson TEXT NULL,
  pregnancyStatus ENUM('unknown','not_pregnant','pregnant','breastfeeding') NOT NULL DEFAULT 'unknown',
  renalImpairment INT NOT NULL DEFAULT 0,
  hepaticImpairment INT NOT NULL DEFAULT 0,
  consentStatus ENUM('pending','granted','withdrawn') NOT NULL DEFAULT 'pending',
  preferredLanguage VARCHAR(16) NOT NULL DEFAULT 'ar',
  species VARCHAR(80) NULL,
  active INT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY patient_med_profiles_patient_idx (organizationId, branchId, patientId),
  INDEX patient_med_profiles_customer_idx (customerProfileId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS patient_medications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NOT NULL,
  productId INT NULL,
  catalogItemId INT NULL,
  medicationNameEncrypted TEXT NOT NULL,
  ingredientCodesJson TEXT NULL,
  therapeuticGroup VARCHAR(160) NULL,
  doseEncrypted TEXT NULL,
  frequencyEncrypted TEXT NULL,
  source ENUM('prescription','patient_reported','hospital','other_pharmacy','otc','herbal','other') NOT NULL DEFAULT 'patient_reported',
  status ENUM('current','past','held','discontinued') NOT NULL DEFAULT 'current',
  adherencePercent INT NULL,
  prescriberNameEncrypted TEXT NULL,
  startedAt TIMESTAMP NULL,
  endedAt TIMESTAMP NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY patient_medications_idempotency_idx (idempotencyKey),
  INDEX patient_medications_patient_status_idx (organizationId, branchId, patientId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS clinical_screening_rules (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NULL,
  countryCode VARCHAR(2) NULL,
  ruleType ENUM('allergy','interaction','duplicate_therapy','contraindication','pregnancy','renal','hepatic') NOT NULL,
  leftCode VARCHAR(160) NOT NULL,
  rightCode VARCHAR(160) NULL,
  severity ENUM('info','warning','major','contraindicated') NOT NULL DEFAULT 'warning',
  messageAr VARCHAR(1000) NOT NULL,
  messageEn VARCHAR(1000) NULL,
  sourceReference VARCHAR(500) NOT NULL,
  verifiedByUserId INT NULL,
  verifiedAt TIMESTAMP NULL,
  active INT NOT NULL DEFAULT 0,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX clinical_screening_rules_scope_idx (organizationId, branchId, ruleType, active),
  INDEX clinical_screening_rules_code_idx (leftCode, rightCode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS pharmacist_interventions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  prescriptionId INT NULL,
  dispenseRecordId INT NULL,
  productId INT NULL,
  interventionType ENUM('clinical_check','prescriber_query','dose_clarification','interaction','allergy','substitution','adherence','counselling','other') NOT NULL,
  severity ENUM('info','warning','major','critical') NOT NULL DEFAULT 'warning',
  detailEncrypted TEXT NOT NULL,
  actionEncrypted TEXT NULL,
  outcomeEncrypted TEXT NULL,
  prescriberContacted INT NOT NULL DEFAULT 0,
  status ENUM('open','pending_prescriber','resolved','rejected','cancelled') NOT NULL DEFAULT 'open',
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  resolvedByUserId INT NULL,
  resolvedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY pharmacist_interventions_idempotency_idx (idempotencyKey),
  INDEX pharmacist_interventions_scope_status_idx (organizationId, branchId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS dispensing_checks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  prescriptionId INT NULL,
  dispenseRecordId INT NULL,
  queueStatus ENUM('received','in_preparation','pending_final_check','ready','will_call','out_for_delivery','picked_up','delivered','cancelled') NOT NULL DEFAULT 'received',
  checklistJson TEXT NULL,
  labelPayloadJson TEXT NULL,
  counsellingCompleted INT NOT NULL DEFAULT 0,
  counsellingLanguage VARCHAR(16) NULL,
  teachBackConfirmed INT NOT NULL DEFAULT 0,
  leafletProvided INT NOT NULL DEFAULT 0,
  preparedByUserId INT NULL,
  finalCheckedByUserId INT NULL,
  finalCheckedAt TIMESTAMP NULL,
  pickupReferenceHash VARCHAR(128) NULL,
  deliveryOrderId INT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY dispensing_checks_idempotency_idx (idempotencyKey),
  INDEX dispensing_checks_queue_idx (organizationId, branchId, queueStatus, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS refill_plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NOT NULL,
  productId INT NOT NULL,
  prescriptionId INT NULL,
  prescriptionLineId INT NULL,
  daysSupply INT NOT NULL,
  refillsAuthorized INT NOT NULL DEFAULT 0,
  refillsUsed INT NOT NULL DEFAULT 0,
  lastDispensedAt TIMESTAMP NULL,
  nextDueAt TIMESTAMP NOT NULL,
  synchronizationGroup VARCHAR(120) NULL,
  adherencePercent INT NULL,
  reminderChannel ENUM('none','whatsapp','phone','sms','in_person') NOT NULL DEFAULT 'none',
  reminderConsent INT NOT NULL DEFAULT 0,
  blisterPackaging INT NOT NULL DEFAULT 0,
  status ENUM('active','paused','completed','expired','cancelled') NOT NULL DEFAULT 'active',
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY refill_plans_idempotency_idx (idempotencyKey),
  INDEX refill_plans_due_idx (organizationId, branchId, status, nextDueAt),
  INDEX refill_plans_patient_idx (patientId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS controlled_register_entries (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  productId INT NOT NULL,
  batchId INT NULL,
  entryType ENUM('receipt','issue','return','transfer_in','transfer_out','adjustment','count','destruction','supplier_return','opening_balance') NOT NULL,
  quantityDelta DECIMAL(14,3) NOT NULL,
  balanceAfter DECIMAL(14,3) NOT NULL,
  countedQuantity DECIMAL(14,3) NULL,
  discrepancyQuantity DECIMAL(14,3) NULL,
  patientId INT NULL,
  prescriptionId INT NULL,
  dispenseRecordId INT NULL,
  prescriberReferenceHash VARCHAR(128) NULL,
  patientReferenceHash VARCHAR(128) NULL,
  sourceType VARCHAR(80) NOT NULL,
  sourceId VARCHAR(120) NOT NULL,
  witnessUserId INT NULL,
  reason VARCHAR(1000) NULL,
  idempotencyKey VARCHAR(200) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY controlled_register_idempotency_idx (idempotencyKey),
  INDEX controlled_register_scope_product_idx (organizationId, branchId, productId, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recall_campaigns (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  productId INT NULL,
  batchId INT NULL,
  batchNumber VARCHAR(80) NULL,
  recallReference VARCHAR(160) NOT NULL,
  sourceAuthority VARCHAR(240) NULL,
  reasonEncrypted TEXT NOT NULL,
  severity ENUM('low','medium','high','critical') NOT NULL DEFAULT 'high',
  status ENUM('open','quarantined','notifying','disposition','closed','cancelled') NOT NULL DEFAULT 'open',
  quarantineAppliedAt TIMESTAMP NULL,
  patientsIdentified INT NOT NULL DEFAULT 0,
  patientsNotified INT NOT NULL DEFAULT 0,
  quantityQuarantined DECIMAL(14,3) NOT NULL DEFAULT '0',
  disposition ENUM('pending','return_to_supplier','destroy','release','other') NOT NULL DEFAULT 'pending',
  externalGate ENUM('not_configured','test_ready','production_ready') NOT NULL DEFAULT 'not_configured',
  manualExternalReference VARCHAR(240) NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  closedByUserId INT NULL,
  closedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY recall_campaigns_idempotency_idx (idempotencyKey),
  INDEX recall_campaigns_scope_status_idx (organizationId, branchId, status),
  INDEX recall_campaigns_batch_idx (batchId, batchNumber)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recall_actions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaignId INT NOT NULL,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  dispenseRecordId INT NULL,
  actionType ENUM('identified','notified','returned','replaced','refunded','unreachable','disposed','other') NOT NULL,
  channel VARCHAR(80) NULL,
  noteEncrypted TEXT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY recall_actions_idempotency_idx (idempotencyKey),
  INDEX recall_actions_campaign_idx (campaignId, actionType)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS adverse_event_reports (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  productId INT NULL,
  batchId INT NULL,
  reportType ENUM('adverse_event','medication_error','near_miss','product_quality','other') NOT NULL,
  severity ENUM('low','medium','high','critical') NOT NULL DEFAULT 'medium',
  narrativeEncrypted TEXT NOT NULL,
  outcomeEncrypted TEXT NULL,
  status ENUM('open','under_review','ready_for_manual_submission','submitted_externally','closed','cancelled') NOT NULL DEFAULT 'open',
  externalGate ENUM('not_configured','test_ready','production_ready') NOT NULL DEFAULT 'not_configured',
  manualExternalReference VARCHAR(240) NULL,
  occurredAt TIMESTAMP NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  reviewedByUserId INT NULL,
  reviewedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY adverse_events_idempotency_idx (idempotencyKey),
  INDEX adverse_events_scope_status_idx (organizationId, branchId, status, severity)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS pharmacy_service_bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  customerProfileId INT NULL,
  serviceType ENUM('mtm','medication_review','vaccination','blood_pressure','glucose','cholesterol','weight','smoking_cessation','inhaler_technique','adherence_support','screening','home_visit','telepharmacy','other') NOT NULL,
  status ENUM('requested','scheduled','checked_in','completed','cancelled','no_show') NOT NULL DEFAULT 'requested',
  scheduledAt TIMESTAMP NOT NULL,
  consentStatus ENUM('pending','granted','withdrawn') NOT NULL DEFAULT 'pending',
  eligibilityNoteEncrypted TEXT NULL,
  outcomeEncrypted TEXT NULL,
  followUpAt TIMESTAMP NULL,
  feeAmount DECIMAL(14,3) NOT NULL DEFAULT '0',
  currencyCode VARCHAR(3) NOT NULL DEFAULT 'EGP',
  claimId INT NULL,
  vaccineBatchId INT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  completedByUserId INT NULL,
  completedAt TIMESTAMP NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY pharmacy_services_idempotency_idx (idempotencyKey),
  INDEX pharmacy_services_schedule_idx (organizationId, branchId, status, scheduledAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS formulary_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NULL,
  productId INT NOT NULL,
  status ENUM('preferred','approved','restricted','non_formulary','removed') NOT NULL DEFAULT 'approved',
  therapeuticGroup VARCHAR(160) NULL,
  restrictionNote VARCHAR(1000) NULL,
  priorAuthorizationRequired INT NOT NULL DEFAULT 0,
  effectiveFrom TIMESTAMP NULL,
  effectiveTo TIMESTAMP NULL,
  approvedByUserId INT NULL,
  active INT NOT NULL DEFAULT 1,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY formulary_items_scope_product_idx (organizationId, branchId, productId),
  INDEX formulary_items_status_idx (organizationId, status, active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS ward_stock_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  wardName VARCHAR(160) NOT NULL,
  patientId INT NULL,
  encounterId INT NULL,
  requestType ENUM('ward_stock','unit_dose','patient_specific','emergency','satellite','central_fill') NOT NULL DEFAULT 'ward_stock',
  priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  status ENUM('requested','approved','preparing','issued','received','cancelled','rejected') NOT NULL DEFAULT 'requested',
  requestedByUserId INT NOT NULL,
  approvedByUserId INT NULL,
  issuedByUserId INT NULL,
  receivedByUserId INT NULL,
  idempotencyKey VARCHAR(180) NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY ward_requests_idempotency_idx (idempotencyKey),
  INDEX ward_requests_queue_idx (organizationId, branchId, status, priority)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS ward_stock_request_lines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  requestId INT NOT NULL,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  productId INT NOT NULL,
  requestedQuantity DECIMAL(14,3) NOT NULL,
  issuedQuantity DECIMAL(14,3) NOT NULL DEFAULT '0',
  allocationsJson TEXT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ward_request_lines_request_idx (requestId),
  INDEX ward_request_lines_scope_idx (organizationId, branchId, productId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS supplier_invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  supplierId INT NOT NULL,
  purchaseOrderId INT NULL,
  goodsReceiptId INT NULL,
  invoiceNumber VARCHAR(120) NOT NULL,
  currencyCode VARCHAR(3) NOT NULL DEFAULT 'EGP',
  subtotalAmount DECIMAL(14,3) NOT NULL,
  taxAmount DECIMAL(14,3) NOT NULL DEFAULT '0',
  totalAmount DECIMAL(14,3) NOT NULL,
  matchedAmount DECIMAL(14,3) NULL,
  varianceAmount DECIMAL(14,3) NULL,
  status ENUM('draft','matched','variance','approved','partially_paid','paid','cancelled') NOT NULL DEFAULT 'draft',
  issuedAt TIMESTAMP NULL,
  dueAt TIMESTAMP NULL,
  paidAmount DECIMAL(14,3) NOT NULL DEFAULT '0',
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  approvedByUserId INT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY supplier_invoices_idempotency_idx (idempotencyKey),
  UNIQUE KEY supplier_invoices_scope_number_idx (organizationId, supplierId, invoiceNumber),
  INDEX supplier_invoices_due_idx (organizationId, branchId, status, dueAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS pharmacy_price_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NULL,
  productId INT NOT NULL,
  countryCode VARCHAR(2) NULL,
  currencyCode VARCHAR(3) NOT NULL,
  oldCostPrice DECIMAL(14,3) NULL,
  newCostPrice DECIMAL(14,3) NULL,
  oldSellingPrice DECIMAL(14,3) NULL,
  newSellingPrice DECIMAL(14,3) NULL,
  reason VARCHAR(500) NOT NULL,
  sourceReference VARCHAR(500) NULL,
  effectiveAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approvedByUserId INT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX pharmacy_price_history_product_idx (organizationId, productId, effectiveAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS substitution_records (
  id INT AUTO_INCREMENT PRIMARY KEY,
  organizationId INT NOT NULL,
  branchId INT NOT NULL,
  patientId INT NULL,
  prescriptionId INT NULL,
  prescriptionLineId INT NULL,
  originalProductId INT NULL,
  dispensedProductId INT NOT NULL,
  equivalenceVerified INT NOT NULL DEFAULT 0,
  prescriberConsent INT NOT NULL DEFAULT 0,
  patientConsent INT NOT NULL DEFAULT 0,
  reason VARCHAR(1000) NOT NULL,
  priceDifference DECIMAL(14,3) NOT NULL DEFAULT '0',
  idempotencyKey VARCHAR(180) NOT NULL,
  createdByUserId INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY substitution_records_idempotency_idx (idempotencyKey),
  INDEX substitution_records_scope_idx (organizationId, branchId, createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
