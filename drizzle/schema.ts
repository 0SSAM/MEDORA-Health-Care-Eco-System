import { decimal, index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

export const organizations = mysqlTable("organizations", {
  id: int("id").autoincrement().primaryKey(),
  organizationType: mysqlEnum("organizationType", ["government", "pharmacy", "pharmacy_chain", "distributor", "insurer", "rehabilitation", "hospital", "laboratory", "radiology"]).notNull(),
  legalName: varchar("legalName", { length: 240 }).notNull(),
  displayName: varchar("displayName", { length: 240 }).notNull(),
  countryCode: varchar("countryCode", { length: 3 }).notNull(),
  status: mysqlEnum("status", ["pending", "active", "suspended", "archived"]).default("pending").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ nameIdx: index("organizations_name_idx").on(table.displayName), countryIdx: index("organizations_country_idx").on(table.countryCode) }));

export const organizationMemberships = mysqlTable("organization_memberships", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  userId: int("userId").notNull(),
  organizationRole: mysqlEnum("organizationRole", ["owner", "org_admin", "compliance_officer", "clinical_lead", "operations_manager", "staff", "auditor"]).notNull(),
  active: int("active").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ membershipIdx: uniqueIndex("organization_memberships_unique_idx").on(table.organizationId, table.userId), userIdx: index("organization_memberships_user_idx").on(table.userId, table.active) }));

export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin", "manager", "pharmacist", "cashier"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export const ndaAcceptances = mysqlTable("nda_acceptances", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  documentVersion: varchar("documentVersion", { length: 32 }).notNull(),
  documentHash: varchar("documentHash", { length: 64 }).notNull(),
  locale: mysqlEnum("locale", ["ar", "en"]).notNull(),
  declaredSurface: mysqlEnum("declaredSurface", ["web", "mobile_webview", "desktop_wrapper", "unknown"]).default("unknown").notNull(),
  acceptanceMethod: varchar("acceptanceMethod", { length: 64 }).default("explicit_checkbox").notNull(),
  acceptedAt: timestamp("acceptedAt").defaultNow().notNull(),
}, table => ({
  userDocumentIdx: uniqueIndex("nda_acceptances_user_document_idx").on(table.userId, table.documentVersion),
  userAcceptedIdx: index("nda_acceptances_user_accepted_idx").on(table.userId, table.acceptedAt),
}));

export const branches = mysqlTable("branches", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  code: varchar("code", { length: 32 }).notNull(),
  nameAr: varchar("nameAr", { length: 160 }).notNull(),
  address: text("address"),
  active: int("active").default(1).notNull(),
}, table => ({ codeIdx: uniqueIndex("branches_code_idx").on(table.code) }));

export const branchUsers = mysqlTable("branch_users", {
  id: int("id").autoincrement().primaryKey(),
  branchId: int("branchId").notNull(),
  userId: int("userId").notNull(),
  active: int("active").default(1).notNull(),
}, table => ({ membershipIdx: uniqueIndex("branch_users_membership_idx").on(table.branchId, table.userId) }));

export const products = mysqlTable("products", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId"),
  organizationId: int("organizationId").notNull(),
  catalogItemId: int("catalogItemId"),
  sku: varchar("sku", { length: 64 }).notNull(),
  barcode: varchar("barcode", { length: 64 }),
  nameAr: varchar("nameAr", { length: 220 }).notNull(),
  nameEn: varchar("nameEn", { length: 220 }),
  officialPrice: decimal("officialPrice", { precision: 12, scale: 3 }).notNull(),
  requiresPrescription: int("requiresPrescription").default(0).notNull(),
  genericName: varchar("genericName", { length: 240 }),
  strength: varchar("strength", { length: 120 }),
  dosageForm: varchar("dosageForm", { length: 120 }),
  packSize: varchar("packSize", { length: 120 }),
  baseUnit: varchar("baseUnit", { length: 40 }).default("unit").notNull(),
  dispenseUnit: varchar("dispenseUnit", { length: 40 }),
  unitsPerPack: decimal("unitsPerPack", { precision: 14, scale: 3 }).default("1").notNull(),
  manufacturer: varchar("manufacturer", { length: 220 }),
  registrationNumber: varchar("registrationNumber", { length: 120 }),
  countryCode: varchar("countryCode", { length: 2 }),
  scheduleClass: mysqlEnum("scheduleClass", ["otc", "rx", "controlled", "narcotic", "restricted"]).default("otc").notNull(),
  controlledSchedule: varchar("controlledSchedule", { length: 80 }),
  storageCondition: mysqlEnum("storageCondition", ["room_temperature", "refrigerated", "frozen", "controlled_room", "protect_from_light", "other"]).default("room_temperature").notNull(),
  substitutionGroup: varchar("substitutionGroup", { length: 160 }),
  therapeuticGroup: varchar("therapeuticGroup", { length: 160 }),
  ingredientCodesJson: text("ingredientCodesJson"),
  atcCode: varchar("atcCode", { length: 40 }),
  minStock: decimal("minStock", { precision: 14, scale: 3 }).default("0").notNull(),
  maxStock: decimal("maxStock", { precision: 14, scale: 3 }),
  preferredSupplierId: int("preferredSupplierId"),
  costPrice: decimal("costPrice", { precision: 14, scale: 3 }),
  active: int("active").default(1).notNull(),
}, table => ({ skuIdx: uniqueIndex("products_sku_idx").on(table.sku), barcodeIdx: uniqueIndex("products_barcode_idx").on(table.barcode) }));

export const inventoryBatches = mysqlTable("inventory_batches", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId"),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  productId: int("productId").notNull(),
  batchNumber: varchar("batchNumber", { length: 80 }).notNull(),
  expiryDate: timestamp("expiryDate").notNull(),
  quantityOnHand: decimal("quantityOnHand", { precision: 14, scale: 3 }).default("0").notNull(),
  reorderPoint: decimal("reorderPoint", { precision: 14, scale: 3 }).default("0").notNull(),
  status: mysqlEnum("status", ["available", "quarantined", "recalled", "expired", "damaged", "returned_to_supplier", "disposed"]).default("available").notNull(),
  locationCode: varchar("locationCode", { length: 80 }),
  supplierId: int("supplierId"),
  unitCost: decimal("unitCost", { precision: 14, scale: 3 }),
  reservedQuantity: decimal("reservedQuantity", { precision: 14, scale: 3 }).default("0").notNull(),
  serialTracking: int("serialTracking").default(0).notNull(),
  receivedAt: timestamp("receivedAt"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ fefoIdx: index("inventory_batches_fefo_idx").on(table.branchId, table.productId, table.expiryDate), statusIdx: index("inventory_batches_status_idx").on(table.organizationId, table.branchId, table.status, table.expiryDate) }));

export const sales = mysqlTable("sales", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId"),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  cashierId: int("cashierId").notNull(),
  invoiceNumber: varchar("invoiceNumber", { length: 80 }).notNull(),
  subtotal: decimal("subtotal", { precision: 14, scale: 2 }).notNull(),
  discountAmount: decimal("discountAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 2 }).notNull(),
  discountValidation: varchar("discountValidation", { length: 40 }).notNull(),
  paymentMethod: mysqlEnum("paymentMethod", ["cash", "meeza", "instapay", "insurance", "card", "bank_transfer", "wallet", "cod", "credit"]).notNull(),
  etaStatus: mysqlEnum("etaStatus", ["pending", "submitted", "valid", "invalid"]).default("pending").notNull(),
  saleStatus: mysqlEnum("saleStatus", ["completed", "voided", "cancelled"]).default("completed").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ invoiceIdx: uniqueIndex("sales_invoice_idx").on(table.invoiceNumber), branchDateIdx: index("sales_branch_date_idx").on(table.branchId, table.createdAt) }));

export const promotions = mysqlTable("promotions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId"),
  code: varchar("code", { length: 48 }).notNull(),
  name: varchar("name", { length: 180 }).notNull(),
  description: text("description"),
  discountType: mysqlEnum("discountType", ["percent", "fixed"]).notNull(),
  discountValue: decimal("discountValue", { precision: 12, scale: 2 }).notNull(),
  startsAt: timestamp("startsAt").notNull(),
  endsAt: timestamp("endsAt").notNull(),
  usageLimit: int("usageLimit"),
  usageCount: int("usageCount").default(0).notNull(),
  status: mysqlEnum("status", ["draft", "active", "paused", "expired", "archived"]).default("draft").notNull(),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ codeScopeIdx: uniqueIndex("promotions_scope_code_idx").on(table.organizationId, table.jurisdictionId, table.code), activeIdx: index("promotions_active_idx").on(table.organizationId, table.jurisdictionId, table.status, table.startsAt, table.endsAt) }));

export const saleItems = mysqlTable("sale_items", {
  id: int("id").autoincrement().primaryKey(),
  saleId: int("saleId").notNull(),
  productId: int("productId").notNull(),
  batchId: int("batchId").notNull(),
  unit: varchar("unit", { length: 24 }).notNull(),
  quantity: decimal("quantity", { precision: 14, scale: 3 }).notNull(),
  unitPrice: decimal("unitPrice", { precision: 14, scale: 2 }).notNull(),
});

export const heldInvoices = mysqlTable("held_invoices", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  cashierId: int("cashierId").notNull(),
  invoiceNumber: varchar("invoiceNumber", { length: 80 }).notNull(),
  paymentMethod: mysqlEnum("paymentMethod", ["cash", "meeza", "instapay", "insurance", "card", "bank_transfer", "wallet", "cod", "credit"]).notNull(),
  payloadJson: text("payloadJson").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("held_invoices_scope_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.createdAt), cashierIdx: index("held_invoices_cashier_idx").on(table.cashierId, table.createdAt) }));

export const salesReturns = mysqlTable("sales_returns", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  originalSaleId: int("originalSaleId").notNull(),
  originalSaleItemId: int("originalSaleItemId"),
  quantity: decimal("quantity", { precision: 14, scale: 3 }).notNull(),
  reasonCode: varchar("reasonCode", { length: 80 }).notNull(),
  disposition: mysqlEnum("disposition", ["refund", "exchange", "credit_note", "rejected", "pending_review"]).default("pending_review").notNull(),
  status: mysqlEnum("status", ["preview", "approved", "completed", "rejected", "cancelled"]).default("preview").notNull(),
  amount: decimal("amount", { precision: 14, scale: 2 }).notNull(),
  taxAmount: decimal("taxAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  notes: varchar("notes", { length: 500 }),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("sales_returns_scope_status_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.status), saleIdx: index("sales_returns_sale_idx").on(table.originalSaleId) }));

export const taxInvoices = mysqlTable("tax_invoices", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  saleId: int("saleId"),
  returnId: int("returnId"),
  invoiceNumber: varchar("invoiceNumber", { length: 80 }).notNull(),
  invoiceType: mysqlEnum("invoiceType", ["sales", "credit_note", "debit_note"]).notNull(),
  currencyCode: varchar("currencyCode", { length: 8 }).notNull(),
  subtotal: decimal("subtotal", { precision: 14, scale: 2 }).notNull(),
  vatAmount: decimal("vatAmount", { precision: 14, scale: 2 }).notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 2 }).notNull(),
  status: mysqlEnum("status", ["draft", "issued_local", "submitted_blocked", "accepted", "rejected", "cancelled"]).default("draft").notNull(),
  externalSubmissionGate: mysqlEnum("externalSubmissionGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  correctionOfInvoiceId: int("correctionOfInvoiceId"),
  createdByUserId: int("createdByUserId").notNull(),
  issuedAt: timestamp("issuedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ numberScopeIdx: uniqueIndex("tax_invoices_scope_number_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.invoiceNumber), scopeStatusIdx: index("tax_invoices_scope_status_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.status), saleIdx: index("tax_invoices_sale_idx").on(table.saleId) }));

export const taxInvoiceTemplates = mysqlTable("tax_invoice_templates", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId").notNull(),
  nameAr: varchar("nameAr", { length: 160 }).default("قالب الفاتورة الضريبية").notNull(),
  nameEn: varchar("nameEn", { length: 160 }).default("Tax Invoice Template").notNull(),
  addressAr: varchar("addressAr", { length: 500 }),
  addressEn: varchar("addressEn", { length: 500 }),
  taxRegistrationNumber: varchar("taxRegistrationNumber", { length: 80 }),
  phone: varchar("phone", { length: 40 }),
  email: varchar("email", { length: 160 }),
  logoUrl: varchar("logoUrl", { length: 1000 }),
  accentColor: varchar("accentColor", { length: 9 }).default("#0f766e").notNull(),
  footerAr: varchar("footerAr", { length: 500 }),
  footerEn: varchar("footerEn", { length: 500 }),
  active: int("active").default(1).notNull(),
  updatedByUserId: int("updatedByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: uniqueIndex("tax_invoice_templates_scope_idx").on(table.organizationId, table.branchId, table.jurisdictionId), activeIdx: index("tax_invoice_templates_active_idx").on(table.organizationId, table.branchId, table.active) }));

export const auditLogs = mysqlTable("audit_logs", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"),
  organizationId: int("organizationId"),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  action: varchar("action", { length: 80 }).notNull(),
  entityType: varchar("entityType", { length: 80 }).notNull(),
  entityId: varchar("entityId", { length: 80 }),
  previousHash: varchar("previousHash", { length: 128 }),
  recordHash: varchar("recordHash", { length: 128 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  auditTimeIdx: index("audit_logs_time_idx").on(table.createdAt),
  scopeTimeIdx: index("audit_logs_scope_time_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.createdAt),
}));

/** Immutable human-review outcomes. Recording a decision never changes the source entity state. */
export const decisionLogs = mysqlTable("decision_logs", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  entityType: varchar("entityType", { length: 80 }).notNull(),
  entityId: int("entityId").notNull(),
  decision: mysqlEnum("decision", ["approved", "rejected", "deferred"]).notNull(),
  reason: varchar("reason", { length: 1000 }).notNull(),
  decidedByUserId: int("decidedByUserId").notNull(),
  decidedAt: timestamp("decidedAt").defaultNow().notNull(),
}, table => ({
  scopeTimeIdx: index("decision_logs_scope_time_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.decidedAt),
  entityScopeIdx: index("decision_logs_entity_scope_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.entityType, table.entityId),
}));

/** Organization-owned operating targets. These settings affect read-only SLA indicators, never source workflow execution. */
export const organizationSlaPolicies = mysqlTable("organization_sla_policies", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  procurementTargetHours: int("procurementTargetHours").notNull().default(48),
  customerCareTargetHours: int("customerCareTargetHours").notNull().default(24),
  escalationGraceHours: int("escalationGraceHours").notNull().default(24),
  escalationEnabled: int("escalationEnabled").notNull().default(1),
  updatedByUserId: int("updatedByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  organizationIdx: uniqueIndex("organization_sla_policies_organization_idx").on(table.organizationId),
}));

export const scheduledJobs = mysqlTable("scheduled_jobs", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  workflowKey: varchar("workflowKey", { length: 80 }).notNull().default("legacy"),
  organizationId: int("organizationId"),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  scheduleCronTaskUid: varchar("schedule_cron_task_uid", { length: 65 }),
  cronExpression: varchar("cronExpression", { length: 40 }).notNull(),
  active: int("active").default(1).notNull(),
  lastRunAt: timestamp("lastRunAt"),
  lastRunStatus: mysqlEnum("lastRunStatus", ["never", "succeeded", "failed", "skipped"]).default("never").notNull(),
  lastRunEvaluatedCount: int("lastRunEvaluatedCount").default(0).notNull(),
  lastRunQueuedCount: int("lastRunQueuedCount").default(0).notNull(),
  lastErrorCode: varchar("lastErrorCode", { length: 80 }),
  outboundEventsEnabled: int("outboundEventsEnabled").default(0).notNull(),
  automationFailureNotificationThreshold: int("automationFailureNotificationThreshold").default(3).notNull(),
  consecutiveFailureCount: int("consecutiveFailureCount").default(0).notNull(),
  lastFailureNotificationCount: int("lastFailureNotificationCount").default(0).notNull(),
  lastOutboundEventAt: timestamp("lastOutboundEventAt"),
  lastOutboundDeliveryStatus: mysqlEnum("lastOutboundDeliveryStatus", ["never", "succeeded", "failed", "disabled"]).default("never").notNull(),
  lastInternalEventAt: timestamp("lastInternalEventAt"),
  lastInternalEventStatus: mysqlEnum("lastInternalEventStatus", ["never", "recorded", "failed"]).default("never").notNull(),
  createdByUserId: int("createdByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  taskUidIdx: uniqueIndex("scheduled_jobs_task_uid_idx").on(table.scheduleCronTaskUid),
  scopeWorkflowIdx: uniqueIndex("scheduled_jobs_scope_workflow_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.workflowKey),
  scopeStatusIdx: index("scheduled_jobs_scope_status_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.active),
}));

export const automationOutboundEvents = mysqlTable("automation_outbound_events", {
  id: int("id").autoincrement().primaryKey(),
  scheduledJobId: int("scheduledJobId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  eventId: varchar("eventId", { length: 180 }).notNull(),
  eventType: varchar("eventType", { length: 100 }).notNull(),
  status: mysqlEnum("status", ["succeeded", "failed", "disabled"]).notNull(),
  attempts: int("attempts").default(1).notNull(),
  occurredAt: timestamp("occurredAt").notNull(),
  deliveredAt: timestamp("deliveredAt"),
  recordedAt: timestamp("recordedAt"),
  safeErrorCode: varchar("safeErrorCode", { length: 80 }),
  auditPayloadJson: text("auditPayloadJson"),
  signatureHex: varchar("signatureHex", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  eventIdx: uniqueIndex("automation_outbound_events_event_idx").on(table.eventId),
  scopeStatusIdx: index("automation_outbound_events_scope_status_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.status, table.createdAt),
}));

export const backupPolicies = mysqlTable("backup_policies", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  name: varchar("name", { length: 160 }).notNull(),
  destinationType: mysqlEnum("destinationType", ["online", "offline_export"]).notNull(),
  storagePrefix: varchar("storagePrefix", { length: 320 }),
  cronExpression: varchar("cronExpression", { length: 40 }).notNull(),
  retentionDays: int("retentionDays").default(30).notNull(),
  encryptionMode: mysqlEnum("encryptionMode", ["platform_managed", "customer_key_required"]).default("platform_managed").notNull(),
  active: int("active").default(1).notNull(),
  scheduleCronTaskUid: varchar("scheduleCronTaskUid", { length: 65 }),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("backup_policies_scope_idx").on(table.organizationId, table.branchId, table.active), taskUidIdx: uniqueIndex("backup_policies_task_uid_idx").on(table.scheduleCronTaskUid) }));

export const backupRuns = mysqlTable("backup_runs", {
  id: int("id").autoincrement().primaryKey(),
  policyId: int("policyId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  taskUid: varchar("taskUid", { length: 65 }),
  idempotencyKey: varchar("idempotencyKey", { length: 160 }).notNull(),
  status: mysqlEnum("status", ["queued", "running", "succeeded", "failed", "verified"]).default("queued").notNull(),
  manifestKey: varchar("manifestKey", { length: 500 }),
  manifestSha256: varchar("manifestSha256", { length: 64 }),
  recordCount: int("recordCount").default(0).notNull(),
  errorCode: varchar("errorCode", { length: 80 }),
  startedAt: timestamp("startedAt"),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ policyTimeIdx: index("backup_runs_policy_time_idx").on(table.policyId, table.createdAt), idempotencyIdx: uniqueIndex("backup_runs_idempotency_idx").on(table.policyId, table.idempotencyKey), scopeIdx: index("backup_runs_scope_idx").on(table.organizationId, table.branchId, table.status) }));

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Organization = typeof organizations.$inferSelect;
export type OrganizationMembership = typeof organizationMemberships.$inferSelect;
export type OrganizationType = Organization["organizationType"];
export type OrganizationRole = OrganizationMembership["organizationRole"];

export const branchAlerts = mysqlTable("branch_alerts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId"),
  branchId: int("branchId").notNull(),
  managerUserId: int("managerUserId").notNull(),
  alertType: mysqlEnum("alertType", ["reorder", "expiry"]).notNull(),
  inventoryBatchId: int("inventoryBatchId").notNull(),
  alertDate: timestamp("alertDate").notNull(),
  status: mysqlEnum("status", ["queued", "sent", "read"]).default("queued").notNull(),
}, table => ({ dedupeIdx: uniqueIndex("branch_alerts_dedupe_idx").on(table.managerUserId, table.inventoryBatchId, table.alertType, table.alertDate) }));

export const notifications = mysqlTable("notifications", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId"),
  branchId: int("branchId"),
  audienceRole: mysqlEnum("audienceRole", ["all", "admin", "manager", "pharmacist", "cashier", "org_admin", "clinical_lead", "operations_manager", "staff", "auditor"]).default("all").notNull(),
  severity: mysqlEnum("severity", ["info", "success", "warning", "critical"]).default("info").notNull(),
  title: varchar("title", { length: 160 }).notNull(),
  body: varchar("body", { length: 1000 }).notNull(),
  expiresAt: timestamp("expiresAt"),
  createdByUserId: int("createdByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  active: int("active").default(1).notNull(),
}, table => ({ scopeIdx: index("notifications_scope_idx").on(table.organizationId, table.branchId, table.active, table.createdAt) }));

export const assistantFailureEvents = mysqlTable("assistant_failure_events", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  failureKey: varchar("failureKey", { length: 80 }).notNull(),
  failureCount: int("failureCount").default(0).notNull(),
  windowStartedAt: timestamp("windowStartedAt").notNull(),
  lastFailedAt: timestamp("lastFailedAt").notNull(),
  lastAlertedAt: timestamp("lastAlertedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeKeyIdx: uniqueIndex("assistant_failure_scope_key_idx").on(table.organizationId, table.branchId, table.failureKey),
  recentIdx: index("assistant_failure_recent_idx").on(table.organizationId, table.branchId, table.lastFailedAt),
}));

export const notificationReads = mysqlTable("notification_reads", {
  id: int("id").autoincrement().primaryKey(),
  notificationId: int("notificationId").notNull(),
  userId: int("userId").notNull(),
  readAt: timestamp("readAt").defaultNow().notNull(),
}, table => ({ readIdx: uniqueIndex("notification_reads_unique_idx").on(table.notificationId, table.userId), userIdx: index("notification_reads_user_idx").on(table.userId, table.readAt) }));

export type Notification = typeof notifications.$inferSelect;

/** Approved policy knowledge used by the assistant; unapproved content must never enter assistant context. */
export const policyKnowledgeArticles = mysqlTable("policy_knowledge_articles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  title: varchar("title", { length: 220 }).notNull(),
  category: varchar("category", { length: 100 }).notNull(),
  content: text("content").notNull(),
  version: int("version").default(1).notNull(),
  status: mysqlEnum("status", ["draft", "pending_review", "approved", "archived"]).default("draft").notNull(),
  effectiveFrom: timestamp("effectiveFrom"),
  effectiveTo: timestamp("effectiveTo"),
  supersedesId: int("supersedesId"),
  sourceReference: varchar("sourceReference", { length: 500 }),
  createdByUserId: int("createdByUserId").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  reviewedAt: timestamp("reviewedAt"),
  reviewNote: varchar("reviewNote", { length: 1000 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeStatusIdx: index("policy_knowledge_scope_status_idx").on(table.organizationId, table.branchId, table.status), categoryIdx: index("policy_knowledge_category_idx").on(table.organizationId, table.category, table.status), versionIdx: index("policy_knowledge_version_idx").on(table.organizationId, table.supersedesId, table.version) }));

export type PolicyKnowledgeArticle = typeof policyKnowledgeArticles.$inferSelect;

export const prescriptionIntakes = mysqlTable("prescription_intakes", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  createdByUserId: int("createdByUserId").notNull(),
  imageKey: varchar("imageKey", { length: 255 }).notNull(),
  imageMimeType: varchar("imageMimeType", { length: 80 }).notNull(),
  status: mysqlEnum("status", ["UPLOADED", "PENDING_REVIEW", "CONFIRMED", "REJECTED"]).default("UPLOADED").notNull(),
  patientId: int("patientId"),
  prescriberNameEncrypted: text("prescriberNameEncrypted"),
  prescriberReferenceHash: varchar("prescriberReferenceHash", { length: 128 }),
  prescriptionDate: timestamp("prescriptionDate"),
  prescriptionSerialHash: varchar("prescriptionSerialHash", { length: 128 }),
  extractionJson: text("extractionJson"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/** Clinician-authored e-prescription. Official eRx/insurer submission remains fail-closed until credentials and jurisdiction evidence exist. */
export const ePrescriptions = mysqlTable("e_prescriptions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  encounterId: int("encounterId"),
  prescriptionCode: varchar("prescriptionCode", { length: 80 }).notNull(),
  status: mysqlEnum("status", ["DRAFT", "PENDING_VERIFICATION", "VERIFIED", "PARTIALLY_DISPENSED", "DISPENSED", "CANCELLED", "EXPIRED"]).default("DRAFT").notNull(),
  notesEncrypted: text("notesEncrypted"),
  prescriberUserId: int("prescriberUserId").notNull(),
  verifierUserId: int("verifierUserId"),
  verifiedAt: timestamp("verifiedAt"),
  expiresAt: timestamp("expiresAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ codeIdx: uniqueIndex("e_prescriptions_scope_code_idx").on(table.organizationId, table.prescriptionCode), patientIdx: index("e_prescriptions_patient_scope_idx").on(table.organizationId, table.branchId, table.patientId, table.status), statusIdx: index("e_prescriptions_status_idx").on(table.organizationId, table.jurisdictionId, table.status) }));

export const ePrescriptionLines = mysqlTable("e_prescription_lines", {
  id: int("id").autoincrement().primaryKey(),
  prescriptionId: int("prescriptionId").notNull(),
  catalogItemId: int("catalogItemId"),
  medicationText: varchar("medicationText", { length: 240 }).notNull(),
  dosage: varchar("dosage", { length: 160 }).notNull(),
  route: varchar("route", { length: 80 }),
  frequency: varchar("frequency", { length: 120 }).notNull(),
  duration: varchar("duration", { length: 120 }).notNull(),
  quantity: decimal("quantity", { precision: 12, scale: 3 }).notNull(),
  instructionsEncrypted: text("instructionsEncrypted"),
  status: mysqlEnum("status", ["ACTIVE", "PARTIALLY_DISPENSED", "DISPENSED", "CANCELLED"]).default("ACTIVE").notNull(),
  dispensedQuantity: decimal("dispensedQuantity", { precision: 12, scale: 3 }).default("0").notNull(),
  daysSupply: int("daysSupply"),
  refillsAuthorized: int("refillsAuthorized").default(0).notNull(),
  refillsUsed: int("refillsUsed").default(0).notNull(),
  substitutionAllowed: int("substitutionAllowed").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ prescriptionIdx: index("e_prescription_lines_prescription_idx").on(table.prescriptionId, table.status), catalogIdx: index("e_prescription_lines_catalog_idx").on(table.catalogItemId) }));

/**
 * Unified dispensing ledger (P0b): one row per committed dispense/sale from
 * every entry point (POS, eRx line, prescription intake, manual record).
 * The unique idempotencyKey makes retries replay instead of double-dispensing;
 * allocationsJson stores the FEFO batch allocations so a return can restock
 * exactly what was taken. Replaces the orphan prescription_dispenses table
 * that only existed via scripts/seed-dispensing.mjs.
 */
export const dispenseRecords = mysqlTable("dispense_records", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  source: mysqlEnum("source", ["pos", "erx", "intake", "manual"]).notNull(),
  status: mysqlEnum("status", ["dispensed", "returned"]).default("dispensed").notNull(),
  saleId: int("saleId").notNull(),
  claimId: int("claimId"),
  journalEntryGroupId: varchar("journalEntryGroupId", { length: 80 }),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  prescriptionLineId: int("prescriptionLineId"),
  intakeId: int("intakeId"),
  paymentMethod: mysqlEnum("paymentMethod", ["cash", "meeza", "instapay", "insurance", "card", "bank_transfer", "wallet", "cod", "credit"]).notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 2 }).notNull(),
  allocationsJson: text("allocationsJson").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  requestHash: varchar("requestHash", { length: 64 }).notNull(),
  dispensedByUserId: int("dispensedByUserId").notNull(),
  safetyOverrideReason: varchar("safetyOverrideReason", { length: 1000 }),
  controlledWitnessUserId: int("controlledWitnessUserId"),
  screeningSummaryJson: text("screeningSummaryJson"),
  returnedByUserId: int("returnedByUserId"),
  returnedAt: timestamp("returnedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("dispense_records_idempotency_idx").on(table.idempotencyKey),
  scopeIdx: index("dispense_records_scope_idx").on(table.organizationId, table.branchId, table.status, table.createdAt),
  saleIdx: index("dispense_records_sale_idx").on(table.saleId),
  prescriptionIdx: index("dispense_records_prescription_idx").on(table.prescriptionId, table.prescriptionLineId),
}));

export const customerProfiles = mysqlTable("customer_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  fullName: varchar("fullName", { length: 220 }).notNull(),
  phone: varchar("phone", { length: 40 }).notNull(),
  nationalIdHash: varchar("nationalIdHash", { length: 128 }),
  consentStatus: mysqlEnum("consentStatus", ["pending", "granted", "withdrawn"]).default("pending").notNull(),
  chronicCareEnabled: int("chronicCareEnabled").default(0).notNull(),
  notes: text("notes"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ phoneIdx: index("customer_profiles_phone_idx").on(table.phone) }));

export const careInteractions = mysqlTable("care_interactions", {
  id: int("id").autoincrement().primaryKey(),
  customerId: int("customerId").notNull(),
  userId: int("userId").notNull(),
  interactionType: mysqlEnum("interactionType", ["follow_up", "complaint", "counseling", "chronic_care"]).notNull(),
  summary: text("summary").notNull(),
  nextActionAt: timestamp("nextActionAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const callTickets = mysqlTable("call_tickets", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  customerId: int("customerId"),
  branchId: int("branchId"),
  queueId: int("queueId"),
  assignedUserId: int("assignedUserId"),
  channel: mysqlEnum("channel", ["phone", "whatsapp", "web", "in_person"]).notNull(),
  direction: mysqlEnum("direction", ["inbound", "outbound"]).notNull(),
  subject: varchar("subject", { length: 220 }).notNull(),
  priority: mysqlEnum("priority", ["low", "normal", "high", "urgent"]).default("normal").notNull(),
  status: mysqlEnum("status", ["open", "pending", "resolved", "closed"]).default("open").notNull(),
  disposition: varchar("disposition", { length: 120 }),
  callbackAt: timestamp("callbackAt"),
  slaDueAt: timestamp("slaDueAt"),
  firstRespondedAt: timestamp("firstRespondedAt"),
  resolvedAt: timestamp("resolvedAt"),
  escalationAt: timestamp("escalationAt"),
  recordingRef: varchar("recordingRef", { length: 255 }),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ statusIdx: index("call_tickets_status_idx").on(table.status, table.priority), queueSlaIdx: index("call_tickets_queue_sla_idx").on(table.organizationId, table.branchId, table.queueId, table.slaDueAt) }));

export const catalogItems = mysqlTable("catalog_items", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId"),
  organizationId: int("organizationId").notNull(),
  category: mysqlEnum("category", ["medicine", "cosmetic", "medical_supply"]).notNull(),
  sku: varchar("sku", { length: 80 }).notNull(),
  barcode: varchar("barcode", { length: 80 }),
  gtin: varchar("gtin", { length: 80 }),
  priceEgp: decimal("priceEgp", { precision: 12, scale: 2 }),
  nameAr: varchar("nameAr", { length: 240 }).notNull(),
  nameEn: varchar("nameEn", { length: 240 }),
  genericName: varchar("genericName", { length: 240 }),
  manufacturer: varchar("manufacturer", { length: 220 }),
  registrationNumber: varchar("registrationNumber", { length: 120 }),
  sourceAuthority: varchar("sourceAuthority", { length: 40 }).notNull(),
  sourceRecordId: varchar("sourceRecordId", { length: 160 }),
  sourceUrl: varchar("sourceUrl", { length: 500 }),
  sourceRetrievedAt: timestamp("sourceRetrievedAt"),
  sourceLicense: varchar("sourceLicense", { length: 500 }),
  sourceNotes: text("sourceNotes"),
  verificationStatus: mysqlEnum("verificationStatus", ["UNVERIFIED", "PENDING_REVIEW", "VERIFIED", "REJECTED"]).default("UNVERIFIED").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ catalogSkuIdx: uniqueIndex("catalog_items_sku_idx").on(table.sku), catalogBarcodeIdx: index("catalog_items_barcode_idx").on(table.barcode) }));

export const catalogSyncQueue = mysqlTable("catalog_sync_queue", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId"),
  organizationId: int("organizationId"),
  entityType: mysqlEnum("entityType", ["medicine", "cosmetic", "medical_supply"]).notNull(),
  operation: mysqlEnum("operation", ["create", "update", "review"]).notNull(),
  entityId: int("entityId"),
  idempotencyKey: varchar("idempotencyKey", { length: 100 }).notNull(),
  payloadJson: text("payloadJson").notNull(),
  status: mysqlEnum("status", ["pending", "synced", "conflict", "failed"]).default("pending").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("catalog_sync_idempotency_idx").on(table.idempotencyKey) }));

export type CustomerProfile = typeof customerProfiles.$inferSelect;
export type CallTicket = typeof callTickets.$inferSelect;
export type CatalogItem = typeof catalogItems.$inferSelect;


export const jurisdictionProfiles = mysqlTable("jurisdiction_profiles", {
  id: int("id").autoincrement().primaryKey(),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  countryNameAr: varchar("countryNameAr", { length: 120 }).notNull(),
  legalAuthorityProfile: varchar("legalAuthorityProfile", { length: 240 }).default("UNVERIFIED_AUTHORITY").notNull(),
  language: varchar("language", { length: 16 }).notNull().default("ar"),
  defaultLocale: varchar("defaultLocale", { length: 16 }).notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).notNull(),
  timezone: varchar("timezone", { length: 64 }).notNull(),
  taxProfile: varchar("taxProfile", { length: 80 }).notNull(),
  dateFormat: varchar("dateFormat", { length: 32 }).notNull(),
  numberSystem: varchar("numberSystem", { length: 16 }).default("latn").notNull(),
  active: int("active").default(0).notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ countryIdx: uniqueIndex("jurisdiction_profiles_country_idx").on(table.countryCode) }));

export const branchJurisdictions = mysqlTable("branch_jurisdictions", {
  id: int("id").autoincrement().primaryKey(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  latitude: decimal("latitude", { precision: 10, scale: 7 }),
  longitude: decimal("longitude", { precision: 10, scale: 7 }),
  locationSource: mysqlEnum("locationSource", ["admin_confirmed", "manual_override", "device"]).notNull(),
  confirmedByUserId: int("confirmedByUserId").notNull(),
  confirmedAt: timestamp("confirmedAt").defaultNow().notNull(),
}, table => ({ branchIdx: uniqueIndex("branch_jurisdictions_branch_idx").on(table.branchId) }));

export const compliancePacks = mysqlTable("compliance_packs", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId").notNull(),
  packVersion: varchar("packVersion", { length: 40 }).notNull(),
  authorityName: varchar("authorityName", { length: 160 }).notNull(),
  sourceUrl: varchar("sourceUrl", { length: 500 }).notNull(),
  effectiveFrom: timestamp("effectiveFrom").notNull(),
  reviewDueAt: timestamp("reviewDueAt"),
  status: mysqlEnum("status", ["draft", "review", "approved", "expired", "rolled_back"]).default("draft").notNull(),
  rulesJson: text("rulesJson").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ versionIdx: uniqueIndex("compliance_packs_version_idx").on(table.jurisdictionId, table.packVersion) }));

export const complianceRuleAudits = mysqlTable("compliance_rule_audits", {
  id: int("id").autoincrement().primaryKey(),
  packId: int("packId").notNull(),
  action: mysqlEnum("action", ["created", "approved", "activated", "expired", "rolled_back"]).notNull(),
  actorUserId: int("actorUserId").notNull(),
  reason: text("reason"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type JurisdictionProfile = typeof jurisdictionProfiles.$inferSelect;
export type BranchJurisdiction = typeof branchJurisdictions.$inferSelect;
export type CompliancePack = typeof compliancePacks.$inferSelect;

export const complianceEvidence = mysqlTable("compliance_evidence", {
  id: int("id").autoincrement().primaryKey(),
  jurisdictionId: int("jurisdictionId").notNull(),
  packId: int("packId").notNull(),
  operation: varchar("operation", { length: 40 }).notNull(),
  ruleKey: varchar("ruleKey", { length: 120 }),
  catalogField: varchar("catalogField", { length: 120 }),
  authorityName: varchar("authorityName", { length: 160 }).notNull(),
  sourceUrl: varchar("sourceUrl", { length: 500 }).notNull(),
  sourceRecordId: varchar("sourceRecordId", { length: 160 }),
  sourceRetrievedAt: timestamp("sourceRetrievedAt").notNull(),
  effectiveFrom: timestamp("effectiveFrom"),
  reviewDueAt: timestamp("reviewDueAt"),
  verificationStatus: mysqlEnum("verificationStatus", ["unverified", "review", "verified", "rejected"]).default("unverified").notNull(),
  verifiedByUserId: int("verifiedByUserId"),
  verifiedAt: timestamp("verifiedAt"),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ sourceIdx: index("compliance_evidence_source_idx").on(table.jurisdictionId, table.packId, table.operation) }));

export type ComplianceEvidence = typeof complianceEvidence.$inferSelect;


export const offlineDrafts = mysqlTable("offline_drafts", {
  id: int("id").autoincrement().primaryKey(),
  idempotencyKey: varchar("idempotencyKey", { length: 120 }).notNull(),
  module: mysqlEnum("module", ["customerCare", "callCentre"]).notNull(),
  payloadJson: text("payloadJson").notNull(),
  status: mysqlEnum("status", ["queued", "replayed", "conflict", "failed"]).default("queued").notNull(),
  errorCode: varchar("errorCode", { length: 80 }),
  createdByUserId: int("createdByUserId").notNull(),
  replayedEntityId: int("replayedEntityId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("offline_drafts_idempotency_idx").on(table.idempotencyKey), ownerStatusIdx: index("offline_drafts_owner_status_idx").on(table.createdByUserId, table.status) }));

export type OfflineDraft = typeof offlineDrafts.$inferSelect;


export const reportTemplates = mysqlTable("report_templates", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  reportKey: varchar("reportKey", { length: 100 }).notNull(),
  name: varchar("name", { length: 180 }).notNull(),
  title: varchar("title", { length: 180 }).notNull(),
  subtitle: varchar("subtitle", { length: 240 }),
  columnsJson: text("columnsJson").notNull(),
  footer: varchar("footer", { length: 300 }),
  active: int("active").default(1).notNull(),
  updatedByUserId: int("updatedByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeReportIdx: uniqueIndex("report_templates_scope_report_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.reportKey),
  scopeIdx: index("report_templates_scope_idx").on(table.organizationId, table.branchId, table.jurisdictionId),
}));

export const reportDefinitions = mysqlTable("report_definitions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  reportKey: varchar("reportKey", { length: 100 }).notNull(),
  name: varchar("name", { length: 180 }).notNull(),
  description: text("description"),
  scheduleCronTaskUid: varchar("schedule_cron_task_uid", { length: 65 }),
  cronExpression: varchar("cronExpression", { length: 40 }),
  status: mysqlEnum("status", ["draft", "active", "paused", "archived"]).default("draft").notNull(),
  queryKey: varchar("queryKey", { length: 120 }).notNull(),
  recipientUserId: int("recipientUserId"),
  recipientRole: mysqlEnum("recipientRole", ["owner", "org_admin", "compliance_officer", "clinical_lead", "operations_manager", "staff", "auditor"]),
  deliveryChannel: mysqlEnum("deliveryChannel", ["in_app", "email", "webhook"]).default("in_app").notNull(),
  deliveryEnabled: int("deliveryEnabled").default(0).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeKeyIdx: uniqueIndex("report_definitions_scope_key_idx").on(table.organizationId, table.jurisdictionId, table.reportKey),
  taskUidIdx: uniqueIndex("report_definitions_task_uid_idx").on(table.scheduleCronTaskUid),
  statusIdx: index("report_definitions_status_idx").on(table.organizationId, table.status),
}));

export const reportRuns = mysqlTable("report_runs", {
  id: int("id").autoincrement().primaryKey(),
  definitionId: int("definitionId").notNull(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  periodStart: timestamp("periodStart").notNull(),
  periodEnd: timestamp("periodEnd").notNull(),
  status: mysqlEnum("status", ["queued", "running", "succeeded", "failed", "skipped"]).default("queued").notNull(),
  outputRef: varchar("outputRef", { length: 500 }),
  errorCode: varchar("errorCode", { length: 100 }),
  startedAt: timestamp("startedAt"),
  finishedAt: timestamp("finishedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("report_runs_idempotency_idx").on(table.idempotencyKey),
  scopeTimeIdx: index("report_runs_scope_time_idx").on(table.organizationId, table.jurisdictionId, table.createdAt),
}));

export type ReportDefinition = typeof reportDefinitions.$inferSelect;
export type ReportRun = typeof reportRuns.$inferSelect;
export const reportDeliveryAttempts = mysqlTable("report_delivery_attempts", {
  id: int("id").autoincrement().primaryKey(),
  reportRunId: int("reportRunId").notNull(),
  definitionId: int("definitionId").notNull(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  recipientRole: mysqlEnum("recipientRole", ["owner", "org_admin", "compliance_officer", "clinical_lead", "operations_manager", "staff", "auditor"]),
  recipientUserId: int("recipientUserId"),
  channel: mysqlEnum("channel", ["in_app", "email", "sms", "webhook"]).default("in_app").notNull(),
  status: mysqlEnum("status", ["queued", "delivered", "skipped", "failed"]).default("queued").notNull(),
  notificationId: int("notificationId"),
  errorCode: varchar("errorCode", { length: 100 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  completedAt: timestamp("completedAt"),
}, table => ({ scopeTimeIdx: index("report_delivery_scope_time_idx").on(table.organizationId, table.jurisdictionId, table.createdAt) }));
export type ReportDeliveryAttempt = typeof reportDeliveryAttempts.$inferSelect;
export const insuranceRequests = mysqlTable("insurance_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  requestType: mysqlEnum("requestType", ["ELIGIBILITY", "PREAUTHORIZATION"]).notNull(),
  payerCode: varchar("payerCode", { length: 80 }).notNull(),
  memberReferenceHash: varchar("memberReferenceHash", { length: 128 }).notNull(),
  serviceCode: varchar("serviceCode", { length: 120 }).notNull(),
  status: mysqlEnum("status", ["DRAFT", "READY_FOR_SUBMISSION", "SUBMITTED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "CANCELLED"]).default("DRAFT").notNull(),
  externalReference: varchar("externalReference", { length: 160 }),
  credentialGate: mysqlEnum("credentialGate", ["NOT_CONFIGURED", "TEST_READY", "PRODUCTION_READY"]).default("NOT_CONFIGURED").notNull(),
  requestJson: text("requestJson"),
  responseJson: text("responseJson"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("insurance_requests_idempotency_idx").on(table.idempotencyKey),
  scopeStatusIdx: index("insurance_requests_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.status, table.updatedAt),
}));

export type InsuranceRequestRecord = typeof insuranceRequests.$inferSelect;


/** Internal employee authentication is deliberately separate from OAuth sessions. */
export const internalCredentials = mysqlTable("internal_credentials", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  username: varchar("username", { length: 80 }).notNull(),
  passwordHash: varchar("passwordHash", { length: 255 }).notNull(),
  failedAttempts: int("failedAttempts").default(0).notNull(),
  lockedUntil: timestamp("lockedUntil"),
  active: int("active").default(1).notNull(),
  passwordChangedAt: timestamp("passwordChangedAt").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ usernameIdx: uniqueIndex("internal_credentials_username_idx").on(table.username), userIdx: uniqueIndex("internal_credentials_user_idx").on(table.userId) }));

export const internalSessions = mysqlTable("internal_sessions", {
  id: int("id").autoincrement().primaryKey(),
  sessionHash: varchar("sessionHash", { length: 128 }).notNull(),
  userId: int("userId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  role: varchar("role", { length: 80 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  revokedAt: timestamp("revokedAt"),
  lastSeenAt: timestamp("lastSeenAt").defaultNow().notNull(),
}, table => ({ sessionHashIdx: uniqueIndex("internal_sessions_hash_idx").on(table.sessionHash), userScopeIdx: index("internal_sessions_user_scope_idx").on(table.userId, table.organizationId, table.branchId, table.revokedAt) }));

export const passwordResetTokens = mysqlTable("password_reset_tokens", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull(),
  credentialId: int("credentialId").notNull(),
  tokenHash: varchar("tokenHash", { length: 128 }).notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  usedAt: timestamp("usedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ tokenHashIdx: uniqueIndex("password_reset_tokens_hash_idx").on(table.tokenHash), userIdx: index("password_reset_tokens_user_idx").on(table.userId, table.expiresAt) }));

export const authenticationEvents = mysqlTable("authentication_events", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId"),
  username: varchar("username", { length: 80 }),
  organizationId: int("organizationId"),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  eventType: mysqlEnum("eventType", ["login_success", "login_failure", "logout", "lockout", "session_revoked", "password_reset_requested", "password_reset_completed", "cache_refreshed"]).notNull(),
  source: mysqlEnum("source", ["internal", "oauth"]).notNull(),
  requestId: varchar("requestId", { length: 120 }),
  recordHash: varchar("recordHash", { length: 128 }).notNull(),
  previousHash: varchar("previousHash", { length: 128 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ authEventTimeIdx: index("authentication_events_time_idx").on(table.createdAt), authEventScopeIdx: index("authentication_events_scope_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.createdAt) }));

export type InternalCredential = typeof internalCredentials.$inferSelect;
export type InternalSession = typeof internalSessions.$inferSelect;
export type AuthenticationEvent = typeof authenticationEvents.$inferSelect;


/** Egypt internal hospital and payer foundation. External submission remains fail-closed. */
export const healthcareFacilities = mysqlTable("healthcare_facilities", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  facilityType: mysqlEnum("facilityType", ["government_hospital", "private_hospital", "primary_care", "laboratory", "radiology", "rehabilitation"]).notNull(),
  licensingStatus: mysqlEnum("licensingStatus", ["unverified", "pending", "licensed", "suspended", "expired"]).default("unverified").notNull(),
  accreditationStatus: mysqlEnum("accreditationStatus", ["not_ready", "readiness", "submitted", "accredited", "expired"]).default("not_ready").notNull(),
  licenseReference: varchar("licenseReference", { length: 160 }),
  accreditationReference: varchar("accreditationReference", { length: 160 }),
  readinessEvidenceJson: text("readinessEvidenceJson"),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("healthcare_facilities_scope_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.facilityType) }));

export const healthcarePatients = mysqlTable("healthcare_patients", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  nationalIdHash: varchar("nationalIdHash", { length: 128 }),
  localMedicalRecordNumber: varchar("localMedicalRecordNumber", { length: 80 }).notNull(),
  fullNameEncrypted: text("fullNameEncrypted").notNull(),
  dateOfBirthEncrypted: text("dateOfBirthEncrypted"),
  sex: mysqlEnum("sex", ["female", "male", "intersex", "unknown"]).default("unknown").notNull(),
  phoneHash: varchar("phoneHash", { length: 128 }),
  consentStatus: mysqlEnum("consentStatus", ["pending", "granted", "withdrawn"]).default("pending").notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ mrnIdx: uniqueIndex("healthcare_patients_scope_mrn_idx").on(table.organizationId, table.branchId, table.localMedicalRecordNumber), nationalIdx: index("healthcare_patients_national_hash_idx").on(table.organizationId, table.nationalIdHash) }));

/** HMAC n-gram blind index for encrypted patient names (P1, migration 0066). No plaintext. */
export const healthcarePatientNameTokens = mysqlTable("healthcare_patient_name_tokens", {
  id: int("id").autoincrement().primaryKey(),
  patientId: int("patientId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  tokenHash: varchar("tokenHash", { length: 64 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ patientTokenIdx: uniqueIndex("healthcare_patient_name_tokens_patient_token_idx").on(table.patientId, table.tokenHash), scopeTokenIdx: index("healthcare_patient_name_tokens_scope_token_idx").on(table.organizationId, table.branchId, table.tokenHash) }));

export const healthcareEncounters = mysqlTable("healthcare_encounters", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  facilityId: int("facilityId").notNull(),
  appointmentId: int("appointmentId"),
  encounterType: mysqlEnum("encounterType", ["primary_care", "outpatient", "emergency", "inpatient", "day_surgery", "telehealth", "follow_up"]).notNull(),
  status: mysqlEnum("status", ["scheduled", "arrived", "in_progress", "referred", "admitted", "discharged", "cancelled"]).default("scheduled").notNull(),
  attendingUserId: int("attendingUserId"),
  chiefComplaintEncrypted: text("chiefComplaintEncrypted"),
  clinicalSummaryEncrypted: text("clinicalSummaryEncrypted"),
  startedAt: timestamp("startedAt"),
  endedAt: timestamp("endedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ patientTimeIdx: index("healthcare_encounters_patient_time_idx").on(table.organizationId, table.branchId, table.patientId, table.createdAt), statusIdx: index("healthcare_encounters_status_idx").on(table.organizationId, table.branchId, table.status), appointmentIdx: uniqueIndex("healthcare_encounters_appointment_idx").on(table.appointmentId) }));

export const healthcareAppointments = mysqlTable("healthcare_appointments", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  facilityId: int("facilityId").notNull(),
  clinicianUserId: int("clinicianUserId"),
  specialty: varchar("specialty", { length: 120 }).notNull(),
  status: mysqlEnum("status", ["requested", "confirmed", "checked_in", "completed", "cancelled", "no_show"]).default("requested").notNull(),
  scheduledAt: timestamp("scheduledAt").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scheduleIdx: index("healthcare_appointments_schedule_idx").on(table.organizationId, table.branchId, table.scheduledAt, table.status) }));

export const healthcareReferrals = mysqlTable("healthcare_referrals", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  fromBranchId: int("fromBranchId").notNull(),
  toBranchId: int("toBranchId"),
  patientId: int("patientId").notNull(),
  encounterId: int("encounterId"),
  specialty: varchar("specialty", { length: 120 }).notNull(),
  reasonEncrypted: text("reasonEncrypted"),
  status: mysqlEnum("status", ["requested", "accepted", "scheduled", "completed", "declined", "cancelled"]).default("requested").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ referralIdx: index("healthcare_referrals_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.fromBranchId, table.status) }));

export const insuranceMembers = mysqlTable("insurance_members", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  patientId: int("patientId").notNull(),
  payerCode: varchar("payerCode", { length: 80 }).notNull(),
  memberReferenceHash: varchar("memberReferenceHash", { length: 128 }).notNull(),
  eligibilityStatus: mysqlEnum("eligibilityStatus", ["unknown", "pending", "active", "inactive", "expired", "blocked"]).default("unknown").notNull(),
  coverageStart: timestamp("coverageStart"),
  coverageEnd: timestamp("coverageEnd"),
  sourceStatus: mysqlEnum("sourceStatus", ["internal", "verified_external", "unverified_external"]).default("internal").notNull(),
  lastVerifiedAt: timestamp("lastVerifiedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ memberIdx: uniqueIndex("insurance_members_payer_member_idx").on(table.organizationId, table.payerCode, table.memberReferenceHash), patientIdx: index("insurance_members_patient_idx").on(table.organizationId, table.patientId) }));

export const insuranceClaims = mysqlTable("insurance_claims", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  memberId: int("memberId"),
  encounterId: int("encounterId"),
  payerCode: varchar("payerCode", { length: 80 }).notNull(),
  claimNumber: varchar("claimNumber", { length: 120 }).notNull(),
  status: mysqlEnum("status", ["draft", "ready", "submitted", "received", "under_review", "approved", "partially_approved", "rejected", "appealed", "paid", "reconciled", "cancelled"]).default("draft").notNull(),
  credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  approvedAmount: decimal("approvedAmount", { precision: 14, scale: 2 }),
  externalReference: varchar("externalReference", { length: 160 }),
  claimJson: text("claimJson"),
  responseJson: text("responseJson"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ claimIdx: uniqueIndex("insurance_claims_scope_number_idx").on(table.organizationId, table.claimNumber), statusIdx: index("insurance_claims_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), idempotencyIdx: uniqueIndex("insurance_claims_idempotency_idx").on(table.idempotencyKey) }));

export const insuranceClaimLines = mysqlTable("insurance_claim_lines", {
  id: int("id").autoincrement().primaryKey(),
  claimId: int("claimId").notNull(),
  serviceCode: varchar("serviceCode", { length: 120 }).notNull(),
  description: varchar("description", { length: 240 }).notNull(),
  quantity: decimal("quantity", { precision: 12, scale: 3 }).default("1").notNull(),
  requestedAmount: decimal("requestedAmount", { precision: 14, scale: 2 }).notNull(),
  approvedAmount: decimal("approvedAmount", { precision: 14, scale: 2 }),
  adjudicationStatus: mysqlEnum("adjudicationStatus", ["pending", "approved", "partially_approved", "rejected"]).default("pending").notNull(),
  denialCode: varchar("denialCode", { length: 80 }),
});

export type HealthcareFacility = typeof healthcareFacilities.$inferSelect;
export type HealthcarePatient = typeof healthcarePatients.$inferSelect;
export type HealthcareEncounter = typeof healthcareEncounters.$inferSelect;
export type InsuranceClaim = typeof insuranceClaims.$inferSelect;


export const healthcareBeds = mysqlTable("healthcare_beds", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), facilityId: int("facilityId").notNull(), wardCode: varchar("wardCode", { length: 80 }).notNull(), bedCode: varchar("bedCode", { length: 80 }).notNull(), status: mysqlEnum("status", ["available", "occupied", "reserved", "blocked", "maintenance"]).default("available").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("healthcare_beds_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), uniqueBed: uniqueIndex("healthcare_beds_facility_bed_idx").on(table.facilityId, table.bedCode) }));

export const healthcareAdmissions = mysqlTable("healthcare_admissions", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), patientId: int("patientId").notNull(), encounterId: int("encounterId").notNull(), bedId: int("bedId"), admissionType: mysqlEnum("admissionType", ["planned", "emergency", "observation", "transfer"]).notNull(), status: mysqlEnum("status", ["requested", "admitted", "on_leave", "discharged", "cancelled"]).default("requested").notNull(), admittedAt: timestamp("admittedAt"), dischargedAt: timestamp("dischargedAt"), dischargeSummaryEncrypted: text("dischargeSummaryEncrypted"), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("healthcare_admissions_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), patientIdx: index("healthcare_admissions_patient_idx").on(table.organizationId, table.patientId) }));

export const healthcareClinicalOrders = mysqlTable("healthcare_clinical_orders", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), patientId: int("patientId").notNull(), encounterId: int("encounterId").notNull(), orderType: mysqlEnum("orderType", ["lab", "radiology", "medication", "procedure", "referral"]).notNull(), serviceCode: varchar("serviceCode", { length: 120 }).notNull(), status: mysqlEnum("status", ["requested", "scheduled", "in_progress", "resulted", "cancelled"]).default("requested").notNull(), resultEncrypted: text("resultEncrypted"), orderedByUserId: int("orderedByUserId").notNull(), resultedByUserId: int("resultedByUserId"), resultedAt: timestamp("resultedAt"), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("healthcare_orders_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), encounterIdx: index("healthcare_orders_encounter_idx").on(table.encounterId) }));

export const insurancePayerContracts = mysqlTable("insurance_payer_contracts", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), payerCode: varchar("payerCode", { length: 80 }).notNull(), contractReference: varchar("contractReference", { length: 120 }).notNull(), status: mysqlEnum("status", ["draft", "pending_review", "active", "suspended", "expired"]).default("draft").notNull(), credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(), effectiveFrom: timestamp("effectiveFrom"), effectiveTo: timestamp("effectiveTo"), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("insurance_payer_contracts_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.status), refIdx: uniqueIndex("insurance_payer_contracts_ref_idx").on(table.organizationId, table.contractReference) }));

export const insurancePreauthorizations = mysqlTable("insurance_preauthorizations", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), patientId: int("patientId").notNull(), encounterId: int("encounterId"), payerCode: varchar("payerCode", { length: 80 }).notNull(), requestNumber: varchar("requestNumber", { length: 120 }).notNull(), status: mysqlEnum("status", ["draft", "ready", "submitted", "received", "approved", "partially_approved", "rejected", "expired", "cancelled"]).default("draft").notNull(), credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(), requestedAmount: decimal("requestedAmount", { precision: 14, scale: 2 }).default("0").notNull(), approvedAmount: decimal("approvedAmount", { precision: 14, scale: 2 }), externalReference: varchar("externalReference", { length: 160 }), idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("insurance_preauth_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), requestIdx: uniqueIndex("insurance_preauth_request_idx").on(table.organizationId, table.requestNumber), idemIdx: uniqueIndex("insurance_preauth_idempotency_idx").on(table.idempotencyKey) }));

export const insuranceRemittances = mysqlTable("insurance_remittances", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), payerCode: varchar("payerCode", { length: 80 }).notNull(), remittanceReference: varchar("remittanceReference", { length: 120 }).notNull(), status: mysqlEnum("status", ["draft", "received", "under_reconciliation", "partially_reconciled", "reconciled", "disputed"]).default("draft").notNull(), credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(), amount: decimal("amount", { precision: 14, scale: 2 }).default("0").notNull(), reconciliationJson: text("reconciliationJson"), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("insurance_remittances_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), refIdx: uniqueIndex("insurance_remittances_ref_idx").on(table.organizationId, table.remittanceReference) }));

export const insuranceAppeals = mysqlTable("insurance_appeals", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), branchId: int("branchId").notNull(), claimId: int("claimId").notNull(), status: mysqlEnum("status", ["draft", "submitted", "under_review", "accepted", "rejected", "withdrawn"]).default("draft").notNull(), reasonEncrypted: text("reasonEncrypted"), externalReference: varchar("externalReference", { length: 160 }), credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(), updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("insurance_appeals_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), claimIdx: index("insurance_appeals_claim_idx").on(table.claimId) }));


/** Internal private-hospital billing foundation; payer and tax submission remain fail-closed. */
export const hospitalBillingAccounts = mysqlTable("hospital_billing_accounts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  facilityId: int("facilityId").notNull(),
  patientId: int("patientId").notNull(),
  encounterId: int("encounterId"),
  payerType: mysqlEnum("payerType", ["self_pay", "insurance", "government", "employer"]).notNull(),
  packageCode: varchar("packageCode", { length: 120 }),
  status: mysqlEnum("status", ["draft", "pending_approval", "approved", "partially_paid", "paid", "disputed", "cancelled"]).default("draft").notNull(),
  approvalStatus: mysqlEnum("approvalStatus", ["not_required", "pending", "approved", "rejected"]).default("pending").notNull(),
  depositAmount: decimal("depositAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  billedAmount: decimal("billedAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  paidAmount: decimal("paidAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  externalInvoiceGate: mysqlEnum("externalInvoiceGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  notesEncrypted: text("notesEncrypted"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("hospital_billing_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), patientIdx: index("hospital_billing_patient_idx").on(table.organizationId, table.patientId) }));


/** GAHAR readiness evidence management; official accreditation remains fail-closed. */
export const gaharReadinessProfiles = mysqlTable("gahar_readiness_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  branchId: int("branchId").notNull(),
  facilityId: int("facilityId").notNull(),
  facilityType: mysqlEnum("facilityType", ["government_hospital", "private_hospital", "primary_care", "laboratory", "radiology", "rehabilitation", "mental_health", "extended_care"]).notNull(),
  standardFamily: varchar("standardFamily", { length: 160 }).notNull(),
  standardVersion: varchar("standardVersion", { length: 80 }).notNull(),
  effectiveFrom: timestamp("effectiveFrom"),
  status: mysqlEnum("status", ["draft", "self_assessment", "action_required", "ready_for_review", "submitted_blocked", "archived"]).default("draft").notNull(),
  officialSubmissionGate: mysqlEnum("officialSubmissionGate", ["not_authorized", "test_ready", "production_authorized"]).default("not_authorized").notNull(),
  ownerUserId: int("ownerUserId").notNull(),
  reviewDueAt: timestamp("reviewDueAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: index("gahar_profiles_scope_status_idx").on(table.organizationId, table.jurisdictionId, table.branchId, table.status), facilityIdx: index("gahar_profiles_facility_idx").on(table.facilityId) }));

export const gaharCriteria = mysqlTable("gahar_criteria", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  orientation: mysqlEnum("orientation", ["patient_centered", "organization_centered"]).notNull(),
  domainCode: varchar("domainCode", { length: 80 }).notNull(),
  criterionCode: varchar("criterionCode", { length: 120 }).notNull(),
  title: varchar("title", { length: 240 }).notNull(),
  requirementSummary: text("requirementSummary").notNull(),
  ownerUserId: int("ownerUserId"),
  reviewCycleDays: int("reviewCycleDays").default(365).notNull(),
  status: mysqlEnum("status", ["not_started", "in_progress", "partially_met", "met", "not_applicable", "blocked"]).default("not_started").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ profileStatusIdx: index("gahar_criteria_profile_status_idx").on(table.profileId, table.status), codeIdx: uniqueIndex("gahar_criteria_profile_code_idx").on(table.profileId, table.criterionCode) }));

export const gaharEvidence = mysqlTable("gahar_evidence", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  criterionId: int("criterionId").notNull(),
  evidenceType: mysqlEnum("evidenceType", ["policy", "procedure", "training", "audit", "indicator", "incident", "record", "attachment"]).notNull(),
  title: varchar("title", { length: 240 }).notNull(),
  referenceKey: varchar("referenceKey", { length: 180 }),
  contentHash: varchar("contentHash", { length: 128 }),
  verificationStatus: mysqlEnum("verificationStatus", ["unverified", "verified_internal", "rejected", "expired"]).default("unverified").notNull(),
  verifiedByUserId: int("verifiedByUserId"),
  validFrom: timestamp("validFrom"),
  validUntil: timestamp("validUntil"),
  notesEncrypted: text("notesEncrypted"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ criterionStatusIdx: index("gahar_evidence_criterion_status_idx").on(table.criterionId, table.verificationStatus), profileIdx: index("gahar_evidence_profile_idx").on(table.profileId) }));

export const gaharCorrectiveActions = mysqlTable("gahar_corrective_actions", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  criterionId: int("criterionId").notNull(),
  title: varchar("title", { length: 240 }).notNull(),
  riskLevel: mysqlEnum("riskLevel", ["low", "moderate", "high", "critical"]).notNull(),
  status: mysqlEnum("status", ["open", "assigned", "in_progress", "pending_verification", "closed", "overdue"]).default("open").notNull(),
  ownerUserId: int("ownerUserId").notNull(),
  dueAt: timestamp("dueAt"),
  resolutionEncrypted: text("resolutionEncrypted"),
  verifiedByUserId: int("verifiedByUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ profileStatusIdx: index("gahar_actions_profile_status_idx").on(table.profileId, table.status) }));

export const gaharQualityIndicators = mysqlTable("gahar_quality_indicators", {
  id: int("id").autoincrement().primaryKey(),
  profileId: int("profileId").notNull(),
  code: varchar("code", { length: 100 }).notNull(),
  name: varchar("name", { length: 240 }).notNull(),
  periodStart: timestamp("periodStart").notNull(),
  periodEnd: timestamp("periodEnd").notNull(),
  numerator: decimal("numerator", { precision: 14, scale: 4 }).default("0").notNull(),
  denominator: decimal("denominator", { precision: 14, scale: 4 }).default("0").notNull(),
  value: decimal("value", { precision: 14, scale: 4 }),
  sourceStatus: mysqlEnum("sourceStatus", ["internal_verified", "internal_pending", "external_blocked"]).default("internal_pending").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ profilePeriodIdx: index("gahar_indicators_profile_period_idx").on(table.profileId, table.periodStart, table.periodEnd), codeIdx: uniqueIndex("gahar_indicators_profile_code_period_idx").on(table.profileId, table.code, table.periodStart, table.periodEnd) }));

/** Internal workforce records; payroll execution remains jurisdiction-gated and is not implied by this foundation. */
export const employeeProfiles = mysqlTable("employee_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  userId: int("userId"),
  employeeNumber: varchar("employeeNumber", { length: 64 }).notNull(),
  displayName: varchar("displayName", { length: 180 }).notNull(),
  department: varchar("department", { length: 120 }),
  jobTitle: varchar("jobTitle", { length: 160 }),
  employmentStatus: mysqlEnum("employmentStatus", ["onboarding", "active", "on_leave", "suspended", "inactive"]).default("onboarding").notNull(),
  hireDate: timestamp("hireDate"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ employeeScopeIdx: uniqueIndex("employee_profiles_org_number_idx").on(table.organizationId, table.employeeNumber), branchStatusIdx: index("employee_profiles_branch_status_idx").on(table.organizationId, table.branchId, table.employmentStatus), userIdx: index("employee_profiles_user_idx").on(table.organizationId, table.userId) }));

export const employeeAttendance = mysqlTable("employee_attendance", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  employeeProfileId: int("employeeProfileId").notNull(),
  workDate: timestamp("workDate").notNull(),
  checkInAt: timestamp("checkInAt"),
  checkOutAt: timestamp("checkOutAt"),
  status: mysqlEnum("status", ["planned", "present", "late", "absent", "approved_leave", "manual_review"]).default("planned").notNull(),
  source: mysqlEnum("source", ["manual", "verified_device", "imported"]).default("manual").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ dailyEmployeeIdx: uniqueIndex("employee_attendance_daily_employee_idx").on(table.organizationId, table.employeeProfileId, table.workDate), branchDateIdx: index("employee_attendance_branch_date_idx").on(table.organizationId, table.branchId, table.workDate, table.status) }));

export const employeeLeaveRequests = mysqlTable("employee_leave_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  employeeProfileId: int("employeeProfileId").notNull(),
  leaveType: mysqlEnum("leaveType", ["annual", "sick", "emergency", "unpaid", "other"]).notNull(),
  startsAt: timestamp("startsAt").notNull(),
  endsAt: timestamp("endsAt").notNull(),
  status: mysqlEnum("status", ["draft", "submitted", "approved", "rejected", "cancelled"]).default("draft").notNull(),
  reasonEncrypted: text("reasonEncrypted"),
  decidedByUserId: int("decidedByUserId"),
  decidedAt: timestamp("decidedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeStatusIdx: index("employee_leave_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.startsAt), employeeDatesIdx: index("employee_leave_employee_dates_idx").on(table.organizationId, table.employeeProfileId, table.startsAt, table.endsAt) }));

/** Procurement requests are internal review records; no supplier order is sent from this table. */
export const procurementRequests = mysqlTable("procurement_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  requestNumber: varchar("requestNumber", { length: 80 }).notNull(),
  requestType: mysqlEnum("requestType", ["stock", "service", "asset", "maintenance", "other"]).notNull(),
  title: varchar("title", { length: 240 }).notNull(),
  businessJustification: text("businessJustification").notNull(),
  estimatedAmount: decimal("estimatedAmount", { precision: 14, scale: 2 }),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  status: mysqlEnum("status", ["draft", "submitted", "approved", "rejected", "cancelled", "fulfilled"]).default("draft").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ requestScopeIdx: uniqueIndex("procurement_requests_scope_number_idx").on(table.organizationId, table.requestNumber), queueIdx: index("procurement_requests_queue_idx").on(table.organizationId, table.branchId, table.status, table.createdAt) }));

/** Governed, advisory-only AI outputs. No row authorizes an external or regulated mutation. */
export const aiInsights = mysqlTable("ai_insights", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  insightType: mysqlEnum("insightType", ["purchasing_analysis", "decision_support", "improvement_proposal"]).notNull(),
  status: mysqlEnum("status", ["generated", "under_review", "accepted", "rejected", "dismissed"]).default("generated").notNull(),
  title: varchar("title", { length: 240 }).notNull(),
  summary: text("summary").notNull(),
  evidenceJson: text("evidenceJson").notNull(),
  recommendationJson: text("recommendationJson").notNull(),
  confidence: decimal("confidence", { precision: 5, scale: 4 }).notNull(),
  requiresHumanReview: int("requiresHumanReview").default(1).notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  reviewedAt: timestamp("reviewedAt"),
  reviewNote: varchar("reviewNote", { length: 1000 }),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeTypeIdx: index("ai_insights_scope_type_idx").on(table.organizationId, table.branchId, table.jurisdictionId, table.insightType, table.createdAt), statusIdx: index("ai_insights_status_idx").on(table.organizationId, table.status, table.createdAt) }));
export type AiInsight = typeof aiInsights.$inferSelect;

/** Risk signals and investigations require human review; this row never proves wrongdoing. */
export const fraudCases = mysqlTable("fraud_cases", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  category: mysqlEnum("category", ["cash", "inventory", "procurement", "prescription", "access", "identity", "data", "other"]).notNull(),
  severity: mysqlEnum("severity", ["low", "medium", "high", "critical"]).default("low").notNull(),
  status: mysqlEnum("status", ["new", "under_review", "contained", "resolved", "dismissed"]).default("new").notNull(),
  signalCode: varchar("signalCode", { length: 100 }).notNull(),
  subjectType: varchar("subjectType", { length: 40 }),
  subjectId: varchar("subjectId", { length: 80 }),
  summary: varchar("summary", { length: 1000 }).notNull(),
  evidenceJson: text("evidenceJson").notNull(),
  assignedToUserId: int("assignedToUserId"),
  resolutionCode: varchar("resolutionCode", { length: 100 }),
  resolutionNote: varchar("resolutionNote", { length: 1000 }),
  createdByUserId: int("createdByUserId").notNull(),
  resolvedByUserId: int("resolvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeStatusIdx: index("fraud_cases_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.createdAt), signalIdx: index("fraud_cases_signal_idx").on(table.organizationId, table.signalCode, table.createdAt) }));
export type FraudCase = typeof fraudCases.$inferSelect;

/** Consent-aware CRM lead metadata. Contact data is represented only by a reference hash. */
export const crmLeads = mysqlTable("crm_leads", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  label: varchar("label", { length: 180 }).notNull(),
  contactReferenceHash: varchar("contactReferenceHash", { length: 128 }),
  source: mysqlEnum("source", ["walk_in", "referral", "campaign", "call_centre", "other"]).default("other").notNull(),
  stage: mysqlEnum("stage", ["new", "contacted", "qualified", "converted", "lost", "do_not_contact"]).default("new").notNull(),
  consentStatus: mysqlEnum("consentStatus", ["unknown", "granted", "withdrawn", "not_required"]).default("unknown").notNull(),
  assignedToUserId: int("assignedToUserId"),
  nextFollowUpAt: timestamp("nextFollowUpAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeStageIdx: index("crm_leads_scope_stage_idx").on(table.organizationId, table.branchId, table.stage, table.nextFollowUpAt), contactHashIdx: index("crm_leads_contact_hash_idx").on(table.organizationId, table.contactReferenceHash) }));


/** Cashier shift lifecycle: one open drawer per cashier and branch at a time. */
export const cashierShifts = mysqlTable("cashier_shifts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  cashierId: int("cashierId").notNull(),
  status: mysqlEnum("status", ["open", "closed", "pending_review"]).default("open").notNull(),
  openingAmount: decimal("openingAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  openedAt: timestamp("openedAt").defaultNow().notNull(),
  closedAt: timestamp("closedAt"),
  closedByUserId: int("closedByUserId"),
  closingAmount: decimal("closingAmount", { precision: 14, scale: 2 }),
  expectedAmount: decimal("expectedAmount", { precision: 14, scale: 2 }),
  varianceAmount: decimal("varianceAmount", { precision: 14, scale: 2 }),
  closingNote: varchar("closingNote", { length: 800 }),
}, table => ({ scopeStatusIdx: index("cashier_shifts_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.openedAt), cashierStatusIdx: index("cashier_shifts_cashier_status_idx").on(table.cashierId, table.status) }));
export const cashClosures = mysqlTable("cash_closures", {
  id: int("id").autoincrement().primaryKey(),
  shiftId: int("shiftId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId").notNull(),
  countedCash: decimal("countedCash", { precision: 14, scale: 2 }).notNull(),
  expectedCash: decimal("expectedCash", { precision: 14, scale: 2 }).notNull(),
  varianceCash: decimal("varianceCash", { precision: 14, scale: 2 }).notNull(),
  status: mysqlEnum("status", ["submitted", "approved", "rejected"]).default("submitted").notNull(),
  submittedByUserId: int("submittedByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  note: varchar("note", { length: 800 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeTimeIdx: index("cash_closures_scope_time_idx").on(table.organizationId, table.branchId, table.createdAt), shiftIdx: uniqueIndex("cash_closures_shift_idx").on(table.shiftId) }));

/** Minimal double-entry foundation; posting remains separated from operational sales. */
export const generalLedgerAccounts = mysqlTable("general_ledger_accounts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  parentAccountId: int("parentAccountId"),
  code: varchar("code", { length: 40 }).notNull(),
  nameAr: varchar("nameAr", { length: 180 }).notNull(),
  nameEn: varchar("nameEn", { length: 180 }),
  accountType: mysqlEnum("accountType", ["asset", "liability", "equity", "revenue", "expense"]).notNull(),
  normalBalance: mysqlEnum("normalBalance", ["debit", "credit"]).default("debit").notNull(),
  level: int("level").default(0).notNull(),
  isPostingAllowed: int("isPostingAllowed").default(1).notNull(),
  active: int("active").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeCodeIdx: uniqueIndex("general_ledger_accounts_scope_code_idx").on(table.organizationId, table.branchId, table.code), parentIdx: index("general_ledger_accounts_parent_idx").on(table.organizationId, table.parentAccountId) }));
export const generalLedgerEntries = mysqlTable("general_ledger_entries", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  accountId: int("accountId").notNull(),
  entryGroupId: varchar("entryGroupId", { length: 80 }).notNull(),
  debitAmount: decimal("debitAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  creditAmount: decimal("creditAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  sourceType: varchar("sourceType", { length: 60 }).notNull(),
  sourceId: varchar("sourceId", { length: 80 }).notNull(),
  periodStatus: mysqlEnum("periodStatus", ["open", "closed"]).default("open").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ groupIdx: index("general_ledger_entries_group_idx").on(table.organizationId, table.entryGroupId), accountTimeIdx: index("general_ledger_entries_account_time_idx").on(table.organizationId, table.accountId, table.createdAt), sourceIdx: index("general_ledger_entries_source_idx").on(table.organizationId, table.sourceType, table.sourceId) }));

export const accountingFiscalPeriods = mysqlTable("accounting_fiscal_periods", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), branchId: int("branchId"),
  name: varchar("name", { length: 120 }).notNull(), startsAt: timestamp("startsAt").notNull(), endsAt: timestamp("endsAt").notNull(),
  status: mysqlEnum("status", ["open", "soft_closed", "closed"]).default("open").notNull(), closedByUserId: int("closedByUserId"), closedAt: timestamp("closedAt"), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopePeriodIdx: index("accounting_fiscal_periods_scope_period_idx").on(table.organizationId, table.branchId, table.startsAt, table.endsAt), scopeNameIdx: uniqueIndex("accounting_fiscal_periods_scope_name_idx").on(table.organizationId, table.branchId, table.name) }));
export const costCenters = mysqlTable("cost_centers", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), branchId: int("branchId"), parentCostCenterId: int("parentCostCenterId"), code: varchar("code", { length: 40 }).notNull(), nameAr: varchar("nameAr", { length: 180 }).notNull(), nameEn: varchar("nameEn", { length: 180 }), active: int("active").default(1).notNull(), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeCodeIdx: uniqueIndex("cost_centers_scope_code_idx").on(table.organizationId, table.branchId, table.code), parentIdx: index("cost_centers_parent_idx").on(table.organizationId, table.parentCostCenterId) }));
export const otherExpenses = mysqlTable("other_expenses", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), branchId: int("branchId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), fiscalPeriodId: int("fiscalPeriodId"), costCenterId: int("costCenterId"), expenseAccountId: int("expenseAccountId").notNull(), paymentAccountId: int("paymentAccountId").notNull(), amount: decimal("amount", { precision: 14, scale: 2 }).notNull(), currency: varchar("currency", { length: 3 }).default("EGP").notNull(), expenseDate: timestamp("expenseDate").notNull(), title: varchar("title", { length: 180 }).notNull(), justification: varchar("justification", { length: 1200 }).notNull(), status: mysqlEnum("status", ["draft", "pending_review", "approved", "rejected", "posted"]).default("pending_review").notNull(), journalEntryGroupId: varchar("journalEntryGroupId", { length: 100 }), createdByUserId: int("createdByUserId").notNull(), approvedByUserId: int("approvedByUserId"), approvedAt: timestamp("approvedAt"), createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeDateIdx: index("other_expenses_scope_date_idx").on(table.organizationId, table.branchId, table.expenseDate), statusIdx: index("other_expenses_status_idx").on(table.organizationId, table.status), journalIdx: uniqueIndex("other_expenses_journal_idx").on(table.journalEntryGroupId) }));
export const expenseDocuments = mysqlTable("expense_documents", {
  id: int("id").autoincrement().primaryKey(), expenseId: int("expenseId").notNull(), organizationId: int("organizationId").notNull(), branchId: int("branchId").notNull(), fileKey: varchar("fileKey", { length: 500 }).notNull(), fileUrl: varchar("fileUrl", { length: 1000 }).notNull(), fileName: varchar("fileName", { length: 255 }).notNull(), mimeType: varchar("mimeType", { length: 120 }).notNull(), fileSize: int("fileSize").notNull(), sha256: varchar("sha256", { length: 64 }).notNull(), createdByUserId: int("createdByUserId").notNull(), createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ expenseIdx: index("expense_documents_expense_idx").on(table.organizationId, table.branchId, table.expenseId), digestIdx: uniqueIndex("expense_documents_digest_idx").on(table.organizationId, table.branchId, table.sha256) }));
export const interBranchTransfers = mysqlTable("inter_branch_transfers", {
  id: int("id").autoincrement().primaryKey(), organizationId: int("organizationId").notNull(), sourceBranchId: int("sourceBranchId").notNull(), destinationBranchId: int("destinationBranchId").notNull(), jurisdictionId: int("jurisdictionId").notNull(), transferType: mysqlEnum("transferType", ["financial", "inventory", "mixed"]).notNull(), amount: decimal("amount", { precision: 14, scale: 2 }), justification: varchar("justification", { length: 1000 }).notNull(), status: mysqlEnum("status", ["draft", "pending_review", "approved", "rejected", "completed"]).default("pending_review").notNull(), sourceJournalGroupId: varchar("sourceJournalGroupId", { length: 100 }), destinationJournalGroupId: varchar("destinationJournalGroupId", { length: 100 }), createdByUserId: int("createdByUserId").notNull(), approvedByUserId: int("approvedByUserId"), completedByUserId: int("completedByUserId"), createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ routeIdx: index("inter_branch_transfers_route_idx").on(table.organizationId, table.sourceBranchId, table.destinationBranchId, table.createdAt), statusIdx: index("inter_branch_transfers_status_idx").on(table.organizationId, table.status) }));
export const interBranchTransferLines = mysqlTable("inter_branch_transfer_lines", {
  id: int("id").autoincrement().primaryKey(), transferId: int("transferId").notNull(), organizationId: int("organizationId").notNull(), productId: int("productId"), quantity: decimal("quantity", { precision: 14, scale: 3 }), unitValue: decimal("unitValue", { precision: 14, scale: 2 }), note: varchar("note", { length: 500 }),
}, table => ({ transferIdx: index("inter_branch_transfer_lines_transfer_idx").on(table.organizationId, table.transferId) }));
export const membershipPlans = mysqlTable("membership_plans", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  nameAr: varchar("nameAr", { length: 180 }).notNull(),
  price: decimal("price", { precision: 14, scale: 2 }).notNull(),
  durationDays: int("durationDays").notNull(),
  pointsMultiplier: decimal("pointsMultiplier", { precision: 6, scale: 2 }).default("1").notNull(),
  active: int("active").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ orgNameIdx: uniqueIndex("membership_plans_org_name_idx").on(table.organizationId, table.nameAr) }));
export const loyaltyMembers = mysqlTable("loyalty_members", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  customerId: int("customerId").notNull(),
  pointsBalance: decimal("pointsBalance", { precision: 14, scale: 2 }).default("0").notNull(),
  status: mysqlEnum("status", ["active", "suspended"]).default("active").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ customerIdx: uniqueIndex("loyalty_members_customer_idx").on(table.organizationId, table.customerId) }));
export const loyaltyTransactions = mysqlTable("loyalty_transactions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  memberId: int("memberId").notNull(),
  saleId: int("saleId"),
  pointsDelta: decimal("pointsDelta", { precision: 14, scale: 2 }).notNull(),
  reasonCode: varchar("reasonCode", { length: 80 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ memberTimeIdx: index("loyalty_transactions_member_time_idx").on(table.organizationId, table.memberId, table.createdAt) }));
export const customerMemberships = mysqlTable("customer_memberships", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  customerId: int("customerId").notNull(),
  planId: int("planId").notNull(),
  status: mysqlEnum("status", ["active", "expired", "cancelled"]).default("active").notNull(),
  startsAt: timestamp("startsAt").defaultNow().notNull(),
  endsAt: timestamp("endsAt").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ customerStatusIdx: index("customer_memberships_customer_status_idx").on(table.organizationId, table.customerId, table.status, table.endsAt) }));


/** Supplier and receivable/payable primitives for scoped procurement and credit workflows. */
export const suppliers = mysqlTable("suppliers", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  name: varchar("name", { length: 240 }).notNull(),
  supplierCode: varchar("supplierCode", { length: 80 }),
  contactPerson: varchar("contactPerson", { length: 180 }),
  phone: varchar("phone", { length: 40 }),
  email: varchar("email", { length: 240 }),
  address: varchar("address", { length: 500 }),
  city: varchar("city", { length: 120 }),
  countryCode: varchar("countryCode", { length: 2 }).default("EG"),
  taxRegistrationNumber: varchar("taxRegistrationNumber", { length: 80 }),
  paymentTermsDays: int("paymentTermsDays").default(0).notNull(),
  creditLimit: decimal("creditLimit", { precision: 14, scale: 2 }).default("0.00").notNull(),
  creditCurrencyCode: varchar("creditCurrencyCode", { length: 3 }).default("EGP").notNull(),
  creditApprovalStatus: mysqlEnum("creditApprovalStatus", ["not_requested", "pending", "approved", "rejected"]).default("not_requested").notNull(),
  creditApprovedByUserId: int("creditApprovedByUserId"),
  creditApprovedAt: timestamp("creditApprovedAt"),
  notes: text("notes"),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeNameIdx: index("suppliers_scope_name_idx").on(table.organizationId, table.branchId, table.name) }));

export const purchaseOrders = mysqlTable("purchase_orders", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  supplierId: int("supplierId").notNull(),
  orderNumber: varchar("orderNumber", { length: 80 }).notNull(),
  status: mysqlEnum("status", ["draft", "submitted", "approved", "partially_received", "received", "cancelled"]).default("draft").notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ orderScopeNumberIdx: uniqueIndex("purchase_orders_scope_number_idx").on(table.organizationId, table.branchId, table.orderNumber), queueIdx: index("purchase_orders_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.createdAt) }));

export const purchaseOrderLines = mysqlTable("purchase_order_lines", {
  id: int("id").autoincrement().primaryKey(),
  purchaseOrderId: int("purchaseOrderId").notNull(),
  productId: int("productId").notNull(),
  orderedQuantity: decimal("orderedQuantity", { precision: 14, scale: 3 }).notNull(),
  receivedQuantity: decimal("receivedQuantity", { precision: 14, scale: 3 }).default("0").notNull(),
  unitCost: decimal("unitCost", { precision: 14, scale: 2 }).notNull(),
  batchNumber: varchar("batchNumber", { length: 80 }),
  expiryDate: timestamp("expiryDate"),
});

export const goodsReceipts = mysqlTable("goods_receipts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  purchaseOrderId: int("purchaseOrderId").notNull(),
  receiptNumber: varchar("receiptNumber", { length: 80 }).notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  status: mysqlEnum("status", ["draft", "posted", "reversed"]).default("draft").notNull(),
  receivedByUserId: int("receivedByUserId").notNull(),
  postedAt: timestamp("postedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ receiptScopeNumberIdx: uniqueIndex("goods_receipts_scope_number_idx").on(table.organizationId, table.branchId, table.receiptNumber), idempotencyIdx: uniqueIndex("goods_receipts_idempotency_idx").on(table.organizationId, table.branchId, table.idempotencyKey) }));

export const goodsReceiptLines = mysqlTable("goods_receipt_lines", {
  id: int("id").autoincrement().primaryKey(),
  goodsReceiptId: int("goodsReceiptId").notNull(),
  purchaseOrderLineId: int("purchaseOrderLineId").notNull(),
  productId: int("productId").notNull(),
  batchNumber: varchar("batchNumber", { length: 80 }).notNull(),
  expiryDate: timestamp("expiryDate").notNull(),
  quantity: decimal("quantity", { precision: 14, scale: 3 }).notNull(),
  unitCost: decimal("unitCost", { precision: 14, scale: 2 }).notNull(),
});

export const balanceLedgerEntries = mysqlTable("balance_ledger_entries", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  partyType: mysqlEnum("partyType", ["supplier", "customer"]).notNull(),
  supplierId: int("supplierId"),
  customerId: int("customerId"),
  direction: mysqlEnum("direction", ["debit", "credit"]).notNull(),
  amount: decimal("amount", { precision: 14, scale: 2 }).notNull(),
  sourceType: varchar("sourceType", { length: 80 }).notNull(),
  sourceId: varchar("sourceId", { length: 80 }).notNull(),
  approvalStatus: mysqlEnum("approvalStatus", ["not_required", "pending", "approved", "rejected"]).default("pending").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ partyScopeIdx: index("balance_ledger_party_scope_idx").on(table.organizationId, table.branchId, table.partyType, table.createdAt), sourceIdx: uniqueIndex("balance_ledger_source_idx").on(table.organizationId, table.sourceType, table.sourceId) }));

export const creditRequests = mysqlTable("credit_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  customerId: int("customerId").notNull(),
  requestedLimit: decimal("requestedLimit", { precision: 14, scale: 2 }).notNull(),
  outstandingAmount: decimal("outstandingAmount", { precision: 14, scale: 2 }).default("0").notNull(),
  status: mysqlEnum("status", ["pending", "approved", "rejected", "expired"]).default("pending").notNull(),
  requestedByUserId: int("requestedByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ creditScopeIdx: index("credit_requests_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.createdAt) }));

export type Supplier = typeof suppliers.$inferSelect;
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type PurchaseOrderLine = typeof purchaseOrderLines.$inferSelect;
export type GoodsReceipt = typeof goodsReceipts.$inferSelect;
export type GoodsReceiptLine = typeof goodsReceiptLines.$inferSelect;
export type BalanceLedgerEntry = typeof balanceLedgerEntries.$inferSelect;
export type CreditRequest = typeof creditRequests.$inferSelect;

/** CRM relationship records; contact data remains consent-aware and scope-bound. */
export const crmContacts = mysqlTable("crm_contacts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  leadId: int("leadId"),
  displayLabel: varchar("displayLabel", { length: 180 }).notNull(),
  contactReferenceHash: varchar("contactReferenceHash", { length: 128 }),
  consentStatus: mysqlEnum("consentStatus", ["unknown", "granted", "withdrawn", "not_required"]).default("unknown").notNull(),
  lifecycle: mysqlEnum("lifecycle", ["prospect", "active", "dormant", "archived"]).default("prospect").notNull(),
  ownerUserId: int("ownerUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeLifecycleIdx: index("crm_contacts_scope_lifecycle_idx").on(table.organizationId, table.branchId, table.lifecycle, table.updatedAt), contactHashIdx: index("crm_contacts_hash_idx").on(table.organizationId, table.contactReferenceHash) }));

export const crmOpportunities = mysqlTable("crm_opportunities", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  contactId: int("contactId"),
  title: varchar("title", { length: 220 }).notNull(),
  stage: mysqlEnum("stage", ["discovery", "qualified", "proposal", "negotiation", "won", "lost"]).default("discovery").notNull(),
  amount: decimal("amount", { precision: 14, scale: 2 }),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  probability: int("probability").default(0).notNull(),
  expectedCloseAt: timestamp("expectedCloseAt"),
  ownerUserId: int("ownerUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeStageIdx: index("crm_opportunities_scope_stage_idx").on(table.organizationId, table.branchId, table.stage, table.expectedCloseAt) }));

export const crmActivities = mysqlTable("crm_activities", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  contactId: int("contactId"),
  opportunityId: int("opportunityId"),
  activityType: mysqlEnum("activityType", ["call", "meeting", "message", "task", "note"]).notNull(),
  subject: varchar("subject", { length: 220 }).notNull(),
  dueAt: timestamp("dueAt"),
  completedAt: timestamp("completedAt"),
  assignedToUserId: int("assignedToUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeDueIdx: index("crm_activities_scope_due_idx").on(table.organizationId, table.branchId, table.dueAt) }));

/** HR employment metadata is separated from authentication credentials. */
export const hrContracts = mysqlTable("hr_contracts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  employeeProfileId: int("employeeProfileId").notNull(),
  contractType: mysqlEnum("contractType", ["permanent", "temporary", "part_time", "consultant"]).notNull(),
  status: mysqlEnum("status", ["draft", "active", "expired", "terminated"]).default("draft").notNull(),
  startsAt: timestamp("startsAt").notNull(),
  endsAt: timestamp("endsAt"),
  salaryBand: varchar("salaryBand", { length: 80 }),
  documentRef: varchar("documentRef", { length: 255 }),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ employeeStatusIdx: index("hr_contracts_employee_status_idx").on(table.organizationId, table.employeeProfileId, table.status) }));

export const hrShifts = mysqlTable("hr_shifts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  employeeProfileId: int("employeeProfileId").notNull(),
  shiftDate: timestamp("shiftDate").notNull(),
  startsAt: timestamp("startsAt").notNull(),
  endsAt: timestamp("endsAt").notNull(),
  status: mysqlEnum("status", ["planned", "confirmed", "cancelled", "completed"]).default("planned").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ employeeDateIdx: uniqueIndex("hr_shifts_employee_date_idx").on(table.organizationId, table.employeeProfileId, table.shiftDate), branchDateIdx: index("hr_shifts_branch_date_idx").on(table.organizationId, table.branchId, table.shiftDate) }));

export const hrPerformanceReviews = mysqlTable("hr_performance_reviews", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  employeeProfileId: int("employeeProfileId").notNull(),
  reviewPeriod: varchar("reviewPeriod", { length: 32 }).notNull(),
  status: mysqlEnum("status", ["draft", "submitted", "approved"]).default("draft").notNull(),
  score: int("score"),
  goalsSummary: text("goalsSummary"),
  reviewedByUserId: int("reviewedByUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ employeePeriodIdx: uniqueIndex("hr_reviews_employee_period_idx").on(table.organizationId, table.employeeProfileId, table.reviewPeriod) }));

/** Contact-center routing and immutable interaction metadata. */
export const callQueues = mysqlTable("call_queues", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  name: varchar("name", { length: 160 }).notNull(),
  skill: varchar("skill", { length: 100 }),
  slaMinutes: int("slaMinutes").default(60).notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeActiveIdx: index("call_queues_scope_active_idx").on(table.organizationId, table.branchId, table.active) }));

export const callQueueMembers = mysqlTable("call_queue_members", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  queueId: int("queueId").notNull(),
  userId: int("userId").notNull(),
  skill: varchar("skill", { length: 100 }),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ memberUniqueIdx: uniqueIndex("call_queue_members_unique_idx").on(table.queueId, table.userId), scopeIdx: index("call_queue_members_scope_idx").on(table.organizationId, table.branchId, table.active) }));

export const callInteractions = mysqlTable("call_interactions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  ticketId: int("ticketId").notNull(),
  userId: int("userId").notNull(),
  interactionType: mysqlEnum("interactionType", ["note", "message", "status_change", "assignment", "escalation", "callback"]).notNull(),
  summary: text("summary").notNull(),
  metadataHash: varchar("metadataHash", { length: 128 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ ticketTimelineIdx: index("call_interactions_ticket_timeline_idx").on(table.organizationId, table.ticketId, table.createdAt) }));

/** Customer-care case management, separate from the basic customer profile. */
export const customerCareCases = mysqlTable("customer_care_cases", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  jurisdictionId: int("jurisdictionId"),
  customerId: int("customerId").notNull(),
  caseNumber: varchar("caseNumber", { length: 80 }).notNull(),
  category: mysqlEnum("category", ["question", "complaint", "follow_up", "chronic_care", "service_request"]).notNull(),
  priority: mysqlEnum("priority", ["low", "normal", "high", "urgent"]).default("normal").notNull(),
  status: mysqlEnum("status", ["new", "in_progress", "waiting_customer", "resolved", "closed"]).default("new").notNull(),
  subject: varchar("subject", { length: 220 }).notNull(),
  summary: text("summary").notNull(),
  assignedToUserId: int("assignedToUserId"),
  nextActionAt: timestamp("nextActionAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ caseNumberIdx: uniqueIndex("customer_care_cases_number_idx").on(table.organizationId, table.caseNumber), scopeStatusIdx: index("customer_care_cases_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.priority) }));

export const customerCareTasks = mysqlTable("customer_care_tasks", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  caseId: int("caseId").notNull(),
  assignedToUserId: int("assignedToUserId"),
  title: varchar("title", { length: 220 }).notNull(),
  status: mysqlEnum("status", ["open", "in_progress", "done", "cancelled"]).default("open").notNull(),
  dueAt: timestamp("dueAt"),
  completedAt: timestamp("completedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ scopeDueIdx: index("customer_care_tasks_scope_due_idx").on(table.organizationId, table.branchId, table.status, table.dueAt) }));

export const customerCareSatisfaction = mysqlTable("customer_care_satisfaction", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  caseId: int("caseId").notNull(),
  score: int("score").notNull(),
  comment: text("comment"),
  capturedAt: timestamp("capturedAt").defaultNow().notNull(),
  capturedByUserId: int("capturedByUserId").notNull(),
}, table => ({ caseUniqueIdx: uniqueIndex("customer_care_satisfaction_case_idx").on(table.organizationId, table.caseId) }));

// RBAC + delivery tables required by scripts/seed-rbac-and-roles.mjs and
// scripts/seed-delivery-zones.mjs (snake_case columns to match the seeds).
export const rbacPermissions = mysqlTable("rbac_permissions", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 100 }).notNull(),
  module: varchar("module", { length: 50 }).notNull(),
  nameAr: varchar("name_ar", { length: 200 }).notNull(),
  nameEn: varchar("name_en", { length: 200 }).notNull(),
}, table => ({ codeIdx: uniqueIndex("rbac_permissions_code_idx").on(table.code) }));

export const rbacRoles = mysqlTable("rbac_roles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organization_id").notNull(),
  code: varchar("code", { length: 50 }).notNull(),
  nameAr: varchar("name_ar", { length: 150 }).notNull(),
  nameEn: varchar("name_en", { length: 150 }).notNull(),
  isSystem: int("is_system").notNull().default(0),
}, table => ({ orgCodeIdx: uniqueIndex("rbac_roles_org_code_idx").on(table.organizationId, table.code) }));

export const rbacRolePermissions = mysqlTable("rbac_role_permissions", {
  id: int("id").autoincrement().primaryKey(),
  roleId: int("role_id").notNull(),
  permissionId: int("permission_id").notNull(),
}, table => ({ rolePermIdx: uniqueIndex("rbac_role_permissions_uq").on(table.roleId, table.permissionId) }));

export const rbacUserRoles = mysqlTable("rbac_user_roles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organization_id").notNull(),
  userId: int("user_id").notNull(),
  roleId: int("role_id").notNull(),
}, table => ({ orgUserRoleIdx: uniqueIndex("rbac_user_roles_uq").on(table.organizationId, table.userId, table.roleId) }));

export const deliveryZones = mysqlTable("delivery_zones", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organization_id").notNull(),
  nameAr: varchar("name_ar", { length: 120 }).notNull(),
  nameEn: varchar("name_en", { length: 120 }).notNull(),
  feeEgp: decimal("fee_egp", { precision: 10, scale: 2 }).notNull().default("0"),
  minOrderEgp: decimal("min_order_egp", { precision: 10, scale: 2 }).notNull().default("0"),
  deliveryTimeMin: int("delivery_time_min").notNull().default(60),
  active: int("active").notNull().default(1),
}, table => ({ orgNameIdx: uniqueIndex("delivery_zones_org_name_idx").on(table.organizationId, table.nameAr) }));

export const deliveryDrivers = mysqlTable("delivery_drivers", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organization_id").notNull(),
  nameAr: varchar("name_ar", { length: 150 }).notNull(),
  phone: varchar("phone", { length: 30 }).notNull(),
  vehicleType: varchar("vehicle_type", { length: 40 }).notNull().default("motorcycle"),
  status: varchar("status", { length: 40 }).notNull().default("available"),
  active: int("active").notNull().default(1),
}, table => ({ orgPhoneIdx: uniqueIndex("delivery_drivers_org_phone_idx").on(table.organizationId, table.phone) }));

/** WhatsApp patient communication (migration 0062). Phone/params encrypted. */
export const whatsappOptIns = mysqlTable("whatsapp_opt_ins", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  patientId: int("patientId"),
  customerId: int("customerId"),
  phoneHash: varchar("phoneHash", { length: 128 }).notNull(),
  phoneEncrypted: text("phoneEncrypted"),
  phoneMasked: varchar("phoneMasked", { length: 32 }).notNull(),
  status: mysqlEnum("status", ["opted_in", "opted_out", "pending"]).default("pending").notNull(),
  source: varchar("source", { length: 64 }).default("staff").notNull(),
  consentTextVersion: varchar("consentTextVersion", { length: 32 }).default("wa-consent-v1").notNull(),
  capturedByUserId: int("capturedByUserId"),
  capturedAt: timestamp("capturedAt"),
  optedOutAt: timestamp("optedOutAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  orgPhoneIdx: uniqueIndex("uq_wa_optin_org_phone").on(table.organizationId, table.phoneHash),
  patientIdx: index("idx_wa_optin_patient").on(table.organizationId, table.patientId, table.status),
}));

export const whatsappMessages = mysqlTable("whatsapp_messages", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  optInId: int("optInId"),
  direction: mysqlEnum("direction", ["outbound", "inbound"]).default("outbound").notNull(),
  templateKey: varchar("templateKey", { length: 64 }),
  paramsEncrypted: text("paramsEncrypted"),
  phoneHash: varchar("phoneHash", { length: 128 }).notNull(),
  phoneMasked: varchar("phoneMasked", { length: 32 }).notNull(),
  platformMessageId: varchar("platformMessageId", { length: 160 }),
  status: mysqlEnum("status", ["queued", "sending", "sent", "delivered", "read", "failed", "received", "blocked"]).default("queued").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 191 }).notNull(),
  appointmentId: int("appointmentId"),
  reminderKind: varchar("reminderKind", { length: 32 }),
  attempts: int("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt"),
  lastError: varchar("lastError", { length: 255 }),
  createdByUserId: int("createdByUserId"),
  sentAt: timestamp("sentAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("uq_wa_msg_idempotency").on(table.organizationId, table.idempotencyKey),
  queueIdx: index("idx_wa_msg_queue").on(table.status, table.nextAttemptAt),
}));

/** Compounding preparations (0067): one physical batch from an approved
 * erp_boms BOM; components hold the FEFO stock-deduction allocations. */
export const compoundingPreparations = mysqlTable("compounding_preparations", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  bomId: int("bomId").notNull(),
  productId: int("productId").notNull(),
  batchLot: varchar("batchLot", { length: 80 }).notNull(),
  sterile: int("sterile").default(0).notNull(),
  status: mysqlEnum("status", ["planned", "in_preparation", "pending_check", "released", "rejected", "dispensed", "expired", "cancelled"]).default("planned").notNull(),
  batchCount: decimal("batchCount", { precision: 14, scale: 3 }).default("1").notNull(),
  yieldQuantity: decimal("yieldQuantity", { precision: 14, scale: 3 }).default("0").notNull(),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  labelPayloadJson: text("labelPayloadJson"),
  preparedByUserId: int("preparedByUserId"),
  checkedByUserId: int("checkedByUserId"),
  preparedAt: timestamp("preparedAt"),
  beyondUseDate: timestamp("beyondUseDate").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  stockDeductedAt: timestamp("stockDeductedAt"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("compounding_preparations_idempotency_idx").on(table.idempotencyKey),
  lotIdx: uniqueIndex("compounding_preparations_lot_idx").on(table.organizationId, table.branchId, table.batchLot),
  scopeStatusIdx: index("compounding_preparations_scope_status_idx").on(table.organizationId, table.branchId, table.status),
}));

export const compoundingPreparationComponents = mysqlTable("compounding_preparation_components", {
  id: int("id").autoincrement().primaryKey(),
  preparationId: int("preparationId").notNull(),
  componentProductId: int("componentProductId").notNull(),
  inventoryBatchId: int("inventoryBatchId").notNull(),
  batchNumber: varchar("batchNumber", { length: 80 }).notNull(),
  expiryDate: timestamp("expiryDate").notNull(),
  requiredQuantity: decimal("requiredQuantity", { precision: 14, scale: 3 }).notNull(),
  deductedQuantity: decimal("deductedQuantity", { precision: 14, scale: 3 }).default("0").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ preparationIdx: index("compounding_components_preparation_idx").on(table.preparationId) }));

/** Legacy ledger -> GL migration markers (0067); unique source key is
 * the idempotency guard against double-posting on re-run. */
export const legacyLedgerMigrations = mysqlTable("legacy_ledger_migrations", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  sourceType: varchar("sourceType", { length: 40 }).notNull(),
  sourceId: varchar("sourceId", { length: 80 }).notNull(),
  entryGroupId: varchar("entryGroupId", { length: 80 }).notNull(),
  debitTotal: decimal("debitTotal", { precision: 14, scale: 2 }).default("0").notNull(),
  creditTotal: decimal("creditTotal", { precision: 14, scale: 2 }).default("0").notNull(),
  migratedByUserId: int("migratedByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  sourceIdx: uniqueIndex("legacy_ledger_migrations_source_idx").on(table.organizationId, table.sourceType, table.sourceId),
  scopeIdx: index("legacy_ledger_migrations_scope_idx").on(table.organizationId, table.branchId, table.sourceType),
}));

/** Hospital operations (0068): emergency triage, vital-sign observations,
 * medication administration records, facility assets/maintenance,
 * cold-chain units/logs, medical waste and staff credentials.
 * Clinical free text (chief complaint, MAR notes) is AES-256-GCM
 * encrypted like healthcare_encounters; audit rows never carry PHI. */
export const emergencyTriageCases = mysqlTable("emergency_triage_cases", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  encounterId: int("encounterId"),
  priority: int("priority").notNull(),
  chiefComplaintEncrypted: text("chiefComplaintEncrypted"),
  arrivalMode: mysqlEnum("arrivalMode", ["walk_in", "ambulance", "referral", "transfer", "other"]).default("walk_in").notNull(),
  status: mysqlEnum("status", ["waiting", "in_treatment", "admitted", "discharged", "transferred", "left_without_being_seen"]).default("waiting").notNull(),
  arrivedAt: timestamp("arrivedAt").defaultNow().notNull(),
  treatmentStartedAt: timestamp("treatmentStartedAt"),
  closedAt: timestamp("closedAt"),
  dispositionNoteEncrypted: text("dispositionNoteEncrypted"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("emergency_triage_idempotency_idx").on(table.idempotencyKey),
  queueIdx: index("emergency_triage_queue_idx").on(table.organizationId, table.branchId, table.status, table.priority, table.arrivedAt),
  patientIdx: index("emergency_triage_patient_idx").on(table.organizationId, table.patientId),
}));

export const clinicalVitalObservations = mysqlTable("clinical_vital_observations", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  encounterId: int("encounterId"),
  triageCaseId: int("triageCaseId"),
  systolicBp: int("systolicBp"),
  diastolicBp: int("diastolicBp"),
  heartRate: int("heartRate"),
  respiratoryRate: int("respiratoryRate"),
  spo2Percent: decimal("spo2Percent", { precision: 5, scale: 1 }),
  temperatureC: decimal("temperatureC", { precision: 4, scale: 1 }),
  glucoseMgDl: int("glucoseMgDl"),
  painScore: int("painScore"),
  abnormalFlagsJson: text("abnormalFlagsJson"),
  observedAt: timestamp("observedAt").defaultNow().notNull(),
  recordedByUserId: int("recordedByUserId").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("clinical_vitals_idempotency_idx").on(table.idempotencyKey),
  patientTimeIdx: index("clinical_vitals_patient_time_idx").on(table.organizationId, table.branchId, table.patientId, table.observedAt),
  triageIdx: index("clinical_vitals_triage_idx").on(table.triageCaseId),
}));

export const medicationAdministrationRecords = mysqlTable("medication_administration_records", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  encounterId: int("encounterId"),
  medicationName: varchar("medicationName", { length: 220 }).notNull(),
  dose: varchar("dose", { length: 120 }).notNull(),
  route: mysqlEnum("route", ["oral", "iv", "im", "sc", "inhaled", "topical", "rectal", "other"]).notNull(),
  scheduledAt: timestamp("scheduledAt").notNull(),
  status: mysqlEnum("status", ["scheduled", "given", "held", "refused", "missed", "cancelled"]).default("scheduled").notNull(),
  fiveRightsConfirmed: int("fiveRightsConfirmed").default(0).notNull(),
  administeredByUserId: int("administeredByUserId"),
  administeredAt: timestamp("administeredAt"),
  outcomeNoteEncrypted: text("outcomeNoteEncrypted"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("mar_idempotency_idx").on(table.idempotencyKey),
  dueIdx: index("mar_due_idx").on(table.organizationId, table.branchId, table.status, table.scheduledAt),
  patientIdx: index("mar_patient_idx").on(table.organizationId, table.patientId, table.scheduledAt),
}));

export const facilityAssets = mysqlTable("facility_assets", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  assetTag: varchar("assetTag", { length: 80 }).notNull(),
  nameAr: varchar("nameAr", { length: 220 }).notNull(),
  nameEn: varchar("nameEn", { length: 220 }),
  category: mysqlEnum("category", ["biomedical", "facility", "it", "vehicle", "furniture", "other"]).default("biomedical").notNull(),
  location: varchar("location", { length: 220 }),
  manufacturer: varchar("manufacturer", { length: 160 }),
  model: varchar("model", { length: 160 }),
  serialNumber: varchar("serialNumber", { length: 160 }),
  status: mysqlEnum("status", ["in_service", "under_maintenance", "out_of_service", "retired"]).default("in_service").notNull(),
  calibrationDueAt: timestamp("calibrationDueAt"),
  maintenanceDueAt: timestamp("maintenanceDueAt"),
  purchaseCost: decimal("purchaseCost", { precision: 14, scale: 2 }),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  tagIdx: uniqueIndex("facility_assets_tag_idx").on(table.organizationId, table.branchId, table.assetTag),
  scopeStatusIdx: index("facility_assets_scope_status_idx").on(table.organizationId, table.branchId, table.status),
}));

export const facilityMaintenanceTickets = mysqlTable("facility_maintenance_tickets", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  assetId: int("assetId"),
  title: varchar("title", { length: 240 }).notNull(),
  description: text("description"),
  priority: mysqlEnum("priority", ["low", "normal", "high", "critical"]).default("normal").notNull(),
  status: mysqlEnum("status", ["open", "in_progress", "resolved", "closed", "cancelled"]).default("open").notNull(),
  assignedToUserId: int("assignedToUserId"),
  resolutionNote: text("resolutionNote"),
  resolvedAt: timestamp("resolvedAt"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("facility_tickets_idempotency_idx").on(table.idempotencyKey),
  scopeStatusIdx: index("facility_tickets_scope_status_idx").on(table.organizationId, table.branchId, table.status),
  assetIdx: index("facility_tickets_asset_idx").on(table.assetId),
}));

export const coldChainUnits = mysqlTable("cold_chain_units", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  assetId: int("assetId"),
  nameAr: varchar("nameAr", { length: 220 }).notNull(),
  location: varchar("location", { length: 220 }),
  minTemperatureC: decimal("minTemperatureC", { precision: 5, scale: 1 }).notNull(),
  maxTemperatureC: decimal("maxTemperatureC", { precision: 5, scale: 1 }).notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeIdx: index("cold_chain_units_scope_idx").on(table.organizationId, table.branchId, table.active),
}));

export const coldChainTemperatureLogs = mysqlTable("cold_chain_temperature_logs", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  unitId: int("unitId").notNull(),
  temperatureC: decimal("temperatureC", { precision: 5, scale: 1 }).notNull(),
  excursion: int("excursion").default(0).notNull(),
  acknowledgedByUserId: int("acknowledgedByUserId"),
  acknowledgedAt: timestamp("acknowledgedAt"),
  correctiveAction: text("correctiveAction"),
  recordedAt: timestamp("recordedAt").defaultNow().notNull(),
  recordedByUserId: int("recordedByUserId").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("cold_chain_logs_idempotency_idx").on(table.idempotencyKey),
  unitTimeIdx: index("cold_chain_logs_unit_time_idx").on(table.organizationId, table.branchId, table.unitId, table.recordedAt),
  excursionIdx: index("cold_chain_logs_excursion_idx").on(table.organizationId, table.branchId, table.excursion, table.acknowledgedAt),
}));

export const medicalWasteLogs = mysqlTable("medical_waste_logs", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  category: mysqlEnum("category", ["infectious", "sharps", "pharmaceutical", "chemical", "pathological", "general"]).notNull(),
  weightKg: decimal("weightKg", { precision: 10, scale: 3 }).notNull(),
  sourceDepartment: varchar("sourceDepartment", { length: 160 }),
  contractorName: varchar("contractorName", { length: 220 }),
  manifestReference: varchar("manifestReference", { length: 160 }),
  status: mysqlEnum("status", ["stored", "ready_for_pickup", "collected", "disposed"]).default("stored").notNull(),
  collectedAt: timestamp("collectedAt"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("medical_waste_idempotency_idx").on(table.idempotencyKey),
  scopeStatusIdx: index("medical_waste_scope_status_idx").on(table.organizationId, table.branchId, table.status),
}));

export const staffCredentials = mysqlTable("staff_credentials", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  employeeProfileId: int("employeeProfileId"),
  staffName: varchar("staffName", { length: 220 }).notNull(),
  credentialType: mysqlEnum("credentialType", ["professional_license", "board_certification", "bls", "acls", "infection_control_training", "fire_safety_training", "other_training", "other"]).notNull(),
  credentialNumberMasked: varchar("credentialNumberMasked", { length: 40 }),
  issuedAt: timestamp("issuedAt"),
  expiresAt: timestamp("expiresAt"),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeExpiryIdx: index("staff_credentials_scope_expiry_idx").on(table.organizationId, table.branchId, table.expiresAt),
  employeeIdx: index("staff_credentials_employee_idx").on(table.employeeProfileId),
}));

/** Country packs EG/SA/OM (0069): per-branch tax settings, product tax
 * treatments, e-invoice DRAFTS (manual submission recording only,
 * credential gate NOT_CONFIGURED — Medora never submits to ETA/ZATCA/
 * OTA) and configurable insurance payer records (no eligibility or
 * claim submission to UHIA/CHI/NPHIES or any payer). */
export const countryTaxSettings = mysqlTable("country_tax_settings", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).notNull(),
  currencyDecimals: int("currencyDecimals").notNull(),
  vatRatePercent: decimal("vatRatePercent", { precision: 5, scale: 2 }).notNull(),
  pricesIncludeTax: int("pricesIncludeTax").default(0).notNull(),
  sellerName: varchar("sellerName", { length: 240 }),
  sellerTaxNumber: varchar("sellerTaxNumber", { length: 40 }),
  eInvoiceProfile: mysqlEnum("eInvoiceProfile", ["eta", "zatca", "ota"]).notNull(),
  verifiedLocally: int("verifiedLocally").default(0).notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeCountryIdx: uniqueIndex("country_tax_settings_scope_country_idx").on(table.organizationId, table.branchId, table.countryCode),
}));

export const productTaxTreatments = mysqlTable("product_tax_treatments", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  productId: int("productId").notNull(),
  categoryCode: varchar("categoryCode", { length: 80 }).notNull(),
  treatment: mysqlEnum("treatment", ["standard", "exempt", "zero_rated", "out_of_scope"]).default("standard").notNull(),
  vatRatePercent: decimal("vatRatePercent", { precision: 5, scale: 2 }),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopeProductIdx: uniqueIndex("product_tax_treatments_scope_product_idx").on(table.organizationId, table.countryCode, table.productId),
}));

export const eInvoiceDrafts = mysqlTable("e_invoice_drafts", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  profile: mysqlEnum("profile", ["eta", "zatca", "ota"]).notNull(),
  taxInvoiceId: int("taxInvoiceId"),
  saleId: int("saleId"),
  invoiceNumber: varchar("invoiceNumber", { length: 80 }).notNull(),
  status: mysqlEnum("status", ["draft", "ready", "submitted_externally", "accepted", "rejected", "cancelled"]).default("draft").notNull(),
  credentialGate: mysqlEnum("credentialGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).notNull(),
  subtotalNet: decimal("subtotalNet", { precision: 14, scale: 3 }).notNull(),
  taxAmount: decimal("taxAmount", { precision: 14, scale: 3 }).notNull(),
  totalGross: decimal("totalGross", { precision: 14, scale: 3 }).notNull(),
  sellerName: varchar("sellerName", { length: 240 }).notNull(),
  sellerTaxNumber: varchar("sellerTaxNumber", { length: 40 }).notNull(),
  buyerName: varchar("buyerName", { length: 240 }),
  buyerIdMasked: varchar("buyerIdMasked", { length: 40 }),
  buyerIdHash: varchar("buyerIdHash", { length: 128 }),
  payloadJson: text("payloadJson").notNull(),
  payloadXml: text("payloadXml"),
  qrPayload: text("qrPayload"),
  manualExternalReference: varchar("manualExternalReference", { length: 240 }),
  manualStatusNote: text("manualStatusNote"),
  issuedAt: timestamp("issuedAt").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  idempotencyIdx: uniqueIndex("e_invoice_drafts_idempotency_idx").on(table.idempotencyKey),
  scopeStatusIdx: index("e_invoice_drafts_scope_status_idx").on(table.organizationId, table.branchId, table.countryCode, table.status),
  numberIdx: index("e_invoice_drafts_number_idx").on(table.organizationId, table.invoiceNumber),
}));

export const countryPayerProfiles = mysqlTable("country_payer_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  payerCode: varchar("payerCode", { length: 80 }).notNull(),
  payerNameAr: varchar("payerNameAr", { length: 240 }).notNull(),
  payerNameEn: varchar("payerNameEn", { length: 240 }),
  payerType: mysqlEnum("payerType", ["government", "private", "tpa"]).notNull(),
  schemeCode: varchar("schemeCode", { length: 40 }).notNull(),
  memberIdHintAr: varchar("memberIdHintAr", { length: 240 }),
  externalGate: mysqlEnum("externalGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({
  scopePayerIdx: uniqueIndex("country_payer_profiles_scope_payer_idx").on(table.organizationId, table.countryCode, table.payerCode),
}));

/** Pharmacy completeness (0070): every pharmacy type (independent, chain,
 * hospital inpatient/outpatient, specialty, online/mail-order, compounding,
 * central-fill, long-term-care, distributor and veterinary) shares one
 * integrated core. Country rules for EG/SA/OM are configurable records and
 * manual external-submission logs only; no authority/payer integration is
 * invented and every external gate stays NOT_CONFIGURED until locally
 * verified credentials exist. Clinical free text is encrypted; audit rows
 * never carry PHI. */
export const pharmacyBranchProfiles = mysqlTable("pharmacy_branch_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  pharmacyType: mysqlEnum("pharmacyType", ["independent", "chain_branch", "hospital_inpatient", "hospital_outpatient", "specialty", "online", "mail_order", "compounding", "central_fill", "long_term_care", "distributor", "veterinary", "other"]).default("independent").notNull(),
  countryCode: varchar("countryCode", { length: 2 }).default("EG").notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  licenseAuthority: varchar("licenseAuthority", { length: 240 }),
  licenseReferenceMasked: varchar("licenseReferenceMasked", { length: 80 }),
  licenseReferenceHash: varchar("licenseReferenceHash", { length: 128 }),
  licenseExpiresAt: timestamp("licenseExpiresAt"),
  pharmacistInChargeUserId: int("pharmacistInChargeUserId"),
  servicesJson: text("servicesJson"),
  operatingSettingsJson: text("operatingSettingsJson"),
  externalGate: mysqlEnum("externalGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: uniqueIndex("pharmacy_branch_profiles_scope_idx").on(table.organizationId, table.branchId), typeIdx: index("pharmacy_branch_profiles_type_idx").on(table.countryCode, table.pharmacyType) }));

export const stockMovements = mysqlTable("pharmacy_stock_movements", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  jurisdictionId: int("jurisdictionId"),
  productId: int("productId").notNull(),
  batchId: int("batchId"),
  movementType: mysqlEnum("movementType", ["receipt", "dispense", "return", "transfer_in", "transfer_out", "adjustment", "stocktake", "quarantine", "release", "recall", "disposal", "compounding", "ward_issue", "supplier_return", "opening_balance"]).notNull(),
  quantityDelta: decimal("quantityDelta", { precision: 14, scale: 3 }).notNull(),
  quantityBefore: decimal("quantityBefore", { precision: 14, scale: 3 }),
  quantityAfter: decimal("quantityAfter", { precision: 14, scale: 3 }),
  unitCost: decimal("unitCost", { precision: 14, scale: 3 }),
  sourceType: varchar("sourceType", { length: 80 }).notNull(),
  sourceId: varchar("sourceId", { length: 120 }).notNull(),
  reason: varchar("reason", { length: 500 }),
  idempotencyKey: varchar("idempotencyKey", { length: 200 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("pharmacy_stock_movements_idempotency_idx").on(table.idempotencyKey), scopeTimeIdx: index("pharmacy_stock_movements_scope_time_idx").on(table.organizationId, table.branchId, table.createdAt), productIdx: index("pharmacy_stock_movements_product_idx").on(table.organizationId, table.productId, table.createdAt), batchIdx: index("pharmacy_stock_movements_batch_idx").on(table.batchId) }));

export const stocktakeSessions = mysqlTable("stocktake_sessions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  title: varchar("title", { length: 220 }).notNull(),
  status: mysqlEnum("status", ["draft", "counting", "pending_review", "approved", "posted", "cancelled"]).default("draft").notNull(),
  blindCount: int("blindCount").default(1).notNull(),
  startedAt: timestamp("startedAt"),
  approvedByUserId: int("approvedByUserId"),
  approvedAt: timestamp("approvedAt"),
  postedAt: timestamp("postedAt"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("stocktake_sessions_idempotency_idx").on(table.idempotencyKey), scopeStatusIdx: index("stocktake_sessions_scope_status_idx").on(table.organizationId, table.branchId, table.status) }));

export const stocktakeLines = mysqlTable("stocktake_lines", {
  id: int("id").autoincrement().primaryKey(),
  sessionId: int("sessionId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  productId: int("productId").notNull(),
  batchId: int("batchId").notNull(),
  expectedQuantity: decimal("expectedQuantity", { precision: 14, scale: 3 }).notNull(),
  countedQuantity: decimal("countedQuantity", { precision: 14, scale: 3 }),
  varianceQuantity: decimal("varianceQuantity", { precision: 14, scale: 3 }),
  reason: varchar("reason", { length: 500 }),
  countedByUserId: int("countedByUserId"),
  countedAt: timestamp("countedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ sessionBatchIdx: uniqueIndex("stocktake_lines_session_batch_idx").on(table.sessionId, table.batchId), scopeIdx: index("stocktake_lines_scope_idx").on(table.organizationId, table.branchId, table.sessionId) }));

export const patientMedicationProfiles = mysqlTable("patient_medication_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  customerProfileId: int("customerProfileId"),
  allergiesEncrypted: text("allergiesEncrypted"),
  allergyCodesJson: text("allergyCodesJson"),
  conditionsEncrypted: text("conditionsEncrypted"),
  conditionCodesJson: text("conditionCodesJson"),
  pregnancyStatus: mysqlEnum("pregnancyStatus", ["unknown", "not_pregnant", "pregnant", "breastfeeding"]).default("unknown").notNull(),
  renalImpairment: int("renalImpairment").default(0).notNull(),
  hepaticImpairment: int("hepaticImpairment").default(0).notNull(),
  consentStatus: mysqlEnum("consentStatus", ["pending", "granted", "withdrawn"]).default("pending").notNull(),
  preferredLanguage: varchar("preferredLanguage", { length: 16 }).default("ar").notNull(),
  species: varchar("species", { length: 80 }),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ patientIdx: uniqueIndex("patient_med_profiles_patient_idx").on(table.organizationId, table.branchId, table.patientId), customerIdx: index("patient_med_profiles_customer_idx").on(table.customerProfileId) }));

export const patientMedications = mysqlTable("patient_medications", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  productId: int("productId"),
  catalogItemId: int("catalogItemId"),
  medicationNameEncrypted: text("medicationNameEncrypted").notNull(),
  ingredientCodesJson: text("ingredientCodesJson"),
  therapeuticGroup: varchar("therapeuticGroup", { length: 160 }),
  doseEncrypted: text("doseEncrypted"),
  frequencyEncrypted: text("frequencyEncrypted"),
  source: mysqlEnum("source", ["prescription", "patient_reported", "hospital", "other_pharmacy", "otc", "herbal", "other"]).default("patient_reported").notNull(),
  status: mysqlEnum("status", ["current", "past", "held", "discontinued"]).default("current").notNull(),
  adherencePercent: int("adherencePercent"),
  prescriberNameEncrypted: text("prescriberNameEncrypted"),
  startedAt: timestamp("startedAt"),
  endedAt: timestamp("endedAt"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("patient_medications_idempotency_idx").on(table.idempotencyKey), patientStatusIdx: index("patient_medications_patient_status_idx").on(table.organizationId, table.branchId, table.patientId, table.status) }));

export const clinicalScreeningRules = mysqlTable("clinical_screening_rules", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  countryCode: varchar("countryCode", { length: 2 }),
  ruleType: mysqlEnum("ruleType", ["allergy", "interaction", "duplicate_therapy", "contraindication", "pregnancy", "renal", "hepatic"]).notNull(),
  leftCode: varchar("leftCode", { length: 160 }).notNull(),
  rightCode: varchar("rightCode", { length: 160 }),
  severity: mysqlEnum("severity", ["info", "warning", "major", "contraindicated"]).default("warning").notNull(),
  messageAr: varchar("messageAr", { length: 1000 }).notNull(),
  messageEn: varchar("messageEn", { length: 1000 }),
  sourceReference: varchar("sourceReference", { length: 500 }).notNull(),
  verifiedByUserId: int("verifiedByUserId"),
  verifiedAt: timestamp("verifiedAt"),
  active: int("active").default(0).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeRuleIdx: index("clinical_screening_rules_scope_idx").on(table.organizationId, table.branchId, table.ruleType, table.active), codeIdx: index("clinical_screening_rules_code_idx").on(table.leftCode, table.rightCode) }));

export const pharmacistInterventions = mysqlTable("pharmacist_interventions", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  dispenseRecordId: int("dispenseRecordId"),
  productId: int("productId"),
  interventionType: mysqlEnum("interventionType", ["clinical_check", "prescriber_query", "dose_clarification", "interaction", "allergy", "substitution", "adherence", "counselling", "other"]).notNull(),
  severity: mysqlEnum("severity", ["info", "warning", "major", "critical"]).default("warning").notNull(),
  detailEncrypted: text("detailEncrypted").notNull(),
  actionEncrypted: text("actionEncrypted"),
  outcomeEncrypted: text("outcomeEncrypted"),
  prescriberContacted: int("prescriberContacted").default(0).notNull(),
  status: mysqlEnum("status", ["open", "pending_prescriber", "resolved", "rejected", "cancelled"]).default("open").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  resolvedByUserId: int("resolvedByUserId"),
  resolvedAt: timestamp("resolvedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("pharmacist_interventions_idempotency_idx").on(table.idempotencyKey), scopeStatusIdx: index("pharmacist_interventions_scope_status_idx").on(table.organizationId, table.branchId, table.status) }));

export const dispensingChecks = mysqlTable("dispensing_checks", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  dispenseRecordId: int("dispenseRecordId"),
  queueStatus: mysqlEnum("queueStatus", ["received", "in_preparation", "pending_final_check", "ready", "will_call", "out_for_delivery", "picked_up", "delivered", "cancelled"]).default("received").notNull(),
  checklistJson: text("checklistJson"),
  labelPayloadJson: text("labelPayloadJson"),
  counsellingCompleted: int("counsellingCompleted").default(0).notNull(),
  counsellingLanguage: varchar("counsellingLanguage", { length: 16 }),
  teachBackConfirmed: int("teachBackConfirmed").default(0).notNull(),
  leafletProvided: int("leafletProvided").default(0).notNull(),
  preparedByUserId: int("preparedByUserId"),
  finalCheckedByUserId: int("finalCheckedByUserId"),
  finalCheckedAt: timestamp("finalCheckedAt"),
  pickupReferenceHash: varchar("pickupReferenceHash", { length: 128 }),
  deliveryOrderId: int("deliveryOrderId"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("dispensing_checks_idempotency_idx").on(table.idempotencyKey), queueIdx: index("dispensing_checks_queue_idx").on(table.organizationId, table.branchId, table.queueStatus, table.createdAt) }));

export const refillPlans = mysqlTable("refill_plans", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId").notNull(),
  productId: int("productId").notNull(),
  prescriptionId: int("prescriptionId"),
  prescriptionLineId: int("prescriptionLineId"),
  daysSupply: int("daysSupply").notNull(),
  refillsAuthorized: int("refillsAuthorized").default(0).notNull(),
  refillsUsed: int("refillsUsed").default(0).notNull(),
  lastDispensedAt: timestamp("lastDispensedAt"),
  nextDueAt: timestamp("nextDueAt").notNull(),
  synchronizationGroup: varchar("synchronizationGroup", { length: 120 }),
  adherencePercent: int("adherencePercent"),
  reminderChannel: mysqlEnum("reminderChannel", ["none", "whatsapp", "phone", "sms", "in_person"]).default("none").notNull(),
  reminderConsent: int("reminderConsent").default(0).notNull(),
  blisterPackaging: int("blisterPackaging").default(0).notNull(),
  status: mysqlEnum("status", ["active", "paused", "completed", "expired", "cancelled"]).default("active").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("refill_plans_idempotency_idx").on(table.idempotencyKey), dueIdx: index("refill_plans_due_idx").on(table.organizationId, table.branchId, table.status, table.nextDueAt), patientIdx: index("refill_plans_patient_idx").on(table.patientId, table.status) }));

export const controlledRegisterEntries = mysqlTable("controlled_register_entries", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  productId: int("productId").notNull(),
  batchId: int("batchId"),
  entryType: mysqlEnum("entryType", ["receipt", "issue", "return", "transfer_in", "transfer_out", "adjustment", "count", "destruction", "supplier_return", "opening_balance"]).notNull(),
  quantityDelta: decimal("quantityDelta", { precision: 14, scale: 3 }).notNull(),
  balanceAfter: decimal("balanceAfter", { precision: 14, scale: 3 }).notNull(),
  countedQuantity: decimal("countedQuantity", { precision: 14, scale: 3 }),
  discrepancyQuantity: decimal("discrepancyQuantity", { precision: 14, scale: 3 }),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  dispenseRecordId: int("dispenseRecordId"),
  prescriberReferenceHash: varchar("prescriberReferenceHash", { length: 128 }),
  patientReferenceHash: varchar("patientReferenceHash", { length: 128 }),
  sourceType: varchar("sourceType", { length: 80 }).notNull(),
  sourceId: varchar("sourceId", { length: 120 }).notNull(),
  witnessUserId: int("witnessUserId"),
  reason: varchar("reason", { length: 1000 }),
  idempotencyKey: varchar("idempotencyKey", { length: 200 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("controlled_register_idempotency_idx").on(table.idempotencyKey), scopeProductIdx: index("controlled_register_scope_product_idx").on(table.organizationId, table.branchId, table.productId, table.createdAt) }));

export const recallCampaigns = mysqlTable("recall_campaigns", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  productId: int("productId"),
  batchId: int("batchId"),
  batchNumber: varchar("batchNumber", { length: 80 }),
  recallReference: varchar("recallReference", { length: 160 }).notNull(),
  sourceAuthority: varchar("sourceAuthority", { length: 240 }),
  reasonEncrypted: text("reasonEncrypted").notNull(),
  severity: mysqlEnum("severity", ["low", "medium", "high", "critical"]).default("high").notNull(),
  status: mysqlEnum("status", ["open", "quarantined", "notifying", "disposition", "closed", "cancelled"]).default("open").notNull(),
  quarantineAppliedAt: timestamp("quarantineAppliedAt"),
  patientsIdentified: int("patientsIdentified").default(0).notNull(),
  patientsNotified: int("patientsNotified").default(0).notNull(),
  quantityQuarantined: decimal("quantityQuarantined", { precision: 14, scale: 3 }).default("0").notNull(),
  disposition: mysqlEnum("disposition", ["pending", "return_to_supplier", "destroy", "release", "other"]).default("pending").notNull(),
  externalGate: mysqlEnum("externalGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  manualExternalReference: varchar("manualExternalReference", { length: 240 }),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  closedByUserId: int("closedByUserId"),
  closedAt: timestamp("closedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("recall_campaigns_idempotency_idx").on(table.idempotencyKey), scopeStatusIdx: index("recall_campaigns_scope_status_idx").on(table.organizationId, table.branchId, table.status), batchIdx: index("recall_campaigns_batch_idx").on(table.batchId, table.batchNumber) }));

export const recallActions = mysqlTable("recall_actions", {
  id: int("id").autoincrement().primaryKey(),
  campaignId: int("campaignId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  dispenseRecordId: int("dispenseRecordId"),
  actionType: mysqlEnum("actionType", ["identified", "notified", "returned", "replaced", "refunded", "unreachable", "disposed", "other"]).notNull(),
  channel: varchar("channel", { length: 80 }),
  noteEncrypted: text("noteEncrypted"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("recall_actions_idempotency_idx").on(table.idempotencyKey), campaignIdx: index("recall_actions_campaign_idx").on(table.campaignId, table.actionType) }));

export const adverseEventReports = mysqlTable("adverse_event_reports", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  productId: int("productId"),
  batchId: int("batchId"),
  reportType: mysqlEnum("reportType", ["adverse_event", "medication_error", "near_miss", "product_quality", "other"]).notNull(),
  severity: mysqlEnum("severity", ["low", "medium", "high", "critical"]).default("medium").notNull(),
  narrativeEncrypted: text("narrativeEncrypted").notNull(),
  outcomeEncrypted: text("outcomeEncrypted"),
  status: mysqlEnum("status", ["open", "under_review", "ready_for_manual_submission", "submitted_externally", "closed", "cancelled"]).default("open").notNull(),
  externalGate: mysqlEnum("externalGate", ["not_configured", "test_ready", "production_ready"]).default("not_configured").notNull(),
  manualExternalReference: varchar("manualExternalReference", { length: 240 }),
  occurredAt: timestamp("occurredAt"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  reviewedAt: timestamp("reviewedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("adverse_events_idempotency_idx").on(table.idempotencyKey), scopeStatusIdx: index("adverse_events_scope_status_idx").on(table.organizationId, table.branchId, table.status, table.severity) }));

export const pharmacyServiceBookings = mysqlTable("pharmacy_service_bookings", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  customerProfileId: int("customerProfileId"),
  serviceType: mysqlEnum("serviceType", ["mtm", "medication_review", "vaccination", "blood_pressure", "glucose", "cholesterol", "weight", "smoking_cessation", "inhaler_technique", "adherence_support", "screening", "home_visit", "telepharmacy", "other"]).notNull(),
  status: mysqlEnum("status", ["requested", "scheduled", "checked_in", "completed", "cancelled", "no_show"]).default("requested").notNull(),
  scheduledAt: timestamp("scheduledAt").notNull(),
  consentStatus: mysqlEnum("consentStatus", ["pending", "granted", "withdrawn"]).default("pending").notNull(),
  eligibilityNoteEncrypted: text("eligibilityNoteEncrypted"),
  outcomeEncrypted: text("outcomeEncrypted"),
  followUpAt: timestamp("followUpAt"),
  feeAmount: decimal("feeAmount", { precision: 14, scale: 3 }).default("0").notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  claimId: int("claimId"),
  vaccineBatchId: int("vaccineBatchId"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  completedByUserId: int("completedByUserId"),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("pharmacy_services_idempotency_idx").on(table.idempotencyKey), scheduleIdx: index("pharmacy_services_schedule_idx").on(table.organizationId, table.branchId, table.status, table.scheduledAt) }));

export const formularyItems = mysqlTable("formulary_items", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  productId: int("productId").notNull(),
  status: mysqlEnum("status", ["preferred", "approved", "restricted", "non_formulary", "removed"]).default("approved").notNull(),
  therapeuticGroup: varchar("therapeuticGroup", { length: 160 }),
  restrictionNote: varchar("restrictionNote", { length: 1000 }),
  priorAuthorizationRequired: int("priorAuthorizationRequired").default(0).notNull(),
  effectiveFrom: timestamp("effectiveFrom"),
  effectiveTo: timestamp("effectiveTo"),
  approvedByUserId: int("approvedByUserId"),
  active: int("active").default(1).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeProductIdx: uniqueIndex("formulary_items_scope_product_idx").on(table.organizationId, table.branchId, table.productId), statusIdx: index("formulary_items_status_idx").on(table.organizationId, table.status, table.active) }));

export const wardStockRequests = mysqlTable("ward_stock_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  wardName: varchar("wardName", { length: 160 }).notNull(),
  patientId: int("patientId"),
  encounterId: int("encounterId"),
  requestType: mysqlEnum("requestType", ["ward_stock", "unit_dose", "patient_specific", "emergency", "satellite", "central_fill"]).default("ward_stock").notNull(),
  priority: mysqlEnum("priority", ["low", "normal", "high", "urgent"]).default("normal").notNull(),
  status: mysqlEnum("status", ["requested", "approved", "preparing", "issued", "received", "cancelled", "rejected"]).default("requested").notNull(),
  requestedByUserId: int("requestedByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  issuedByUserId: int("issuedByUserId"),
  receivedByUserId: int("receivedByUserId"),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("ward_requests_idempotency_idx").on(table.idempotencyKey), queueIdx: index("ward_requests_queue_idx").on(table.organizationId, table.branchId, table.status, table.priority) }));

export const wardStockRequestLines = mysqlTable("ward_stock_request_lines", {
  id: int("id").autoincrement().primaryKey(),
  requestId: int("requestId").notNull(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  productId: int("productId").notNull(),
  requestedQuantity: decimal("requestedQuantity", { precision: 14, scale: 3 }).notNull(),
  issuedQuantity: decimal("issuedQuantity", { precision: 14, scale: 3 }).default("0").notNull(),
  allocationsJson: text("allocationsJson"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ requestIdx: index("ward_request_lines_request_idx").on(table.requestId), scopeIdx: index("ward_request_lines_scope_idx").on(table.organizationId, table.branchId, table.productId) }));

export const supplierInvoices = mysqlTable("supplier_invoices", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  supplierId: int("supplierId").notNull(),
  purchaseOrderId: int("purchaseOrderId"),
  goodsReceiptId: int("goodsReceiptId"),
  invoiceNumber: varchar("invoiceNumber", { length: 120 }).notNull(),
  currencyCode: varchar("currencyCode", { length: 3 }).default("EGP").notNull(),
  subtotalAmount: decimal("subtotalAmount", { precision: 14, scale: 3 }).notNull(),
  taxAmount: decimal("taxAmount", { precision: 14, scale: 3 }).default("0").notNull(),
  totalAmount: decimal("totalAmount", { precision: 14, scale: 3 }).notNull(),
  matchedAmount: decimal("matchedAmount", { precision: 14, scale: 3 }),
  varianceAmount: decimal("varianceAmount", { precision: 14, scale: 3 }),
  status: mysqlEnum("status", ["draft", "matched", "variance", "approved", "partially_paid", "paid", "cancelled"]).default("draft").notNull(),
  issuedAt: timestamp("issuedAt"),
  dueAt: timestamp("dueAt"),
  paidAmount: decimal("paidAmount", { precision: 14, scale: 3 }).default("0").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("supplier_invoices_idempotency_idx").on(table.idempotencyKey), scopeNumberIdx: uniqueIndex("supplier_invoices_scope_number_idx").on(table.organizationId, table.supplierId, table.invoiceNumber), dueIdx: index("supplier_invoices_due_idx").on(table.organizationId, table.branchId, table.status, table.dueAt) }));

export const pharmacyPriceHistory = mysqlTable("pharmacy_price_history", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId"),
  productId: int("productId").notNull(),
  countryCode: varchar("countryCode", { length: 2 }),
  currencyCode: varchar("currencyCode", { length: 3 }).notNull(),
  oldCostPrice: decimal("oldCostPrice", { precision: 14, scale: 3 }),
  newCostPrice: decimal("newCostPrice", { precision: 14, scale: 3 }),
  oldSellingPrice: decimal("oldSellingPrice", { precision: 14, scale: 3 }),
  newSellingPrice: decimal("newSellingPrice", { precision: 14, scale: 3 }),
  reason: varchar("reason", { length: 500 }).notNull(),
  sourceReference: varchar("sourceReference", { length: 500 }),
  effectiveAt: timestamp("effectiveAt").defaultNow().notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ productTimeIdx: index("pharmacy_price_history_product_idx").on(table.organizationId, table.productId, table.effectiveAt) }));

export const substitutionRecords = mysqlTable("substitution_records", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  patientId: int("patientId"),
  prescriptionId: int("prescriptionId"),
  prescriptionLineId: int("prescriptionLineId"),
  originalProductId: int("originalProductId"),
  dispensedProductId: int("dispensedProductId").notNull(),
  equivalenceVerified: int("equivalenceVerified").default(0).notNull(),
  prescriberConsent: int("prescriberConsent").default(0).notNull(),
  patientConsent: int("patientConsent").default(0).notNull(),
  reason: varchar("reason", { length: 1000 }).notNull(),
  priceDifference: decimal("priceDifference", { precision: 14, scale: 3 }).default("0").notNull(),
  idempotencyKey: varchar("idempotencyKey", { length: 180 }).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ idempotencyIdx: uniqueIndex("substitution_records_idempotency_idx").on(table.idempotencyKey), scopeIdx: index("substitution_records_scope_idx").on(table.organizationId, table.branchId, table.createdAt) }));

/** Legacy pharmacy-mode tables (0059/0060) now in schema + encrypted backup
 * so profiles, transfer requests, ward stock and DataMatrix scans are no
 * longer orphan raw-SQL surfaces. */
export const pharmacyProfiles = mysqlTable("pharmacy_profiles", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  pharmacyKey: varchar("pharmacyKey", { length: 96 }).notNull(),
  legalName: varchar("legalName", { length: 160 }).notNull(),
  displayNameEn: varchar("displayNameEn", { length: 160 }).notNull(),
  displayNameAr: varchar("displayNameAr", { length: 160 }).notNull(),
  managerName: varchar("managerName", { length: 160 }),
  addressAr: varchar("addressAr", { length: 300 }),
  addressEn: varchar("addressEn", { length: 300 }),
  landline: varchar("landline", { length: 32 }),
  whatsapp: varchar("whatsapp", { length: 32 }),
  logoPath: varchar("logoPath", { length: 300 }),
  backgroundPath: varchar("backgroundPath", { length: 300 }),
  status: mysqlEnum("status", ["active", "inactive"]).default("active").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ scopeIdx: uniqueIndex("pharmacy_profile_scope").on(table.organizationId, table.branchId), keyIdx: uniqueIndex("pharmacy_profile_key").on(table.pharmacyKey) }));

export const stockTransferRequests = mysqlTable("stock_transfer_requests", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  fromBranchId: int("fromBranchId").notNull(),
  toBranchId: int("toBranchId").notNull(),
  itemCode: varchar("itemCode", { length: 64 }).notNull(),
  qty: int("qty").notNull(),
  reason: varchar("reason", { length: 200 }),
  status: mysqlEnum("status", ["requested", "approved", "in_transit", "received", "cancelled"]).default("requested").notNull(),
  requestedByUserId: int("requestedByUserId").default(0).notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ orgIdx: index("str_org").on(table.organizationId, table.status), branchIdx: index("str_branches").on(table.fromBranchId, table.toBranchId) }));

export const wardStock = mysqlTable("ward_stock", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  wardName: varchar("wardName", { length: 120 }).notNull(),
  itemCode: varchar("itemCode", { length: 64 }).notNull(),
  onHand: int("onHand").default(0).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => ({ uniqueIdx: uniqueIndex("ws_unique").on(table.organizationId, table.branchId, table.wardName, table.itemCode) }));

export const datamatrixScanLog = mysqlTable("datamatrix_scan_log", {
  id: int("id").autoincrement().primaryKey(),
  organizationId: int("organizationId").notNull(),
  branchId: int("branchId").notNull(),
  gtin: varchar("gtin", { length: 14 }),
  serial: varchar("serial", { length: 40 }),
  batch: varchar("batch", { length: 40 }),
  expiry: timestamp("expiry"),
  valid: int("valid").default(0).notNull(),
  scannedByUserId: int("scannedByUserId").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => ({ orgIdx: index("dm_org").on(table.organizationId, table.valid), gtinIdx: index("dm_gtin").on(table.gtin) }));
