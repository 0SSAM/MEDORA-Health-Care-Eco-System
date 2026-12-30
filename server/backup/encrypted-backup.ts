/**
 * Encrypted scheduled backups + restore drill (MEDORA-BACKUP-V2).
 *
 * Design constraints honoured here:
 * - AES-256-GCM envelope; the key comes only from the
 *   MEDORA_BACKUP_ENCRYPTION_KEY environment variable (32 bytes, base64 or
 *   hex). Missing/invalid key = fail-closed with an honest status, never a
 *   plaintext fallback and never a key derived from other secrets.
 * - TiDB-compatible reads: single-table SELECTs paginated by primary key
 *   (chunked, no triggers, no multi-statement, no silent row caps — the old
 *   V1 export silently truncated at fixed LIMITs). If the payload would
 *   exceed the configured byte cap the run fails loudly instead of
 *   truncating, so a 512 MB Render instance is never OOM-killed silently.
 * - Storage: S3-compatible object storage when the S3_* env vars are set,
 *   otherwise a private local directory when MEDORA_BACKUP_LOCAL_DIR is set
 *   (desktop/self-hosted only — Render Free disk is ephemeral), otherwise
 *   fail-closed. A non-sensitive sidecar manifest (counts/checksums/size)
 *   sits next to the envelope; patient data exists only inside the
 *   encrypted envelope, never in the repo, logs, or the sidecar.
 * - Coverage: every organization-scoped table in drizzle/schema.ts plus
 *   delivery orders/tracking and GP-MAX (165 tables), including users
 *   (profile/role only), RBAC, sale/PO/e-prescription/claim lines, clinical,
 *   tax, insurance, HR, WhatsApp opt-ins/messages. Child tables without an
 *   organization column are scoped through their parent row (IN-subquery),
 *   platform reference tables (jurisdictions, compliance packs/evidence,
 *   RBAC permissions, GP-MAX layers) are exported as global.
 * - Credential material is never exported: internal credentials, sessions
 *   and password-reset tokens are excluded entirely; users.openId and any
 *   password/secret/token/session/signature/task-uid/file-url column is
 *   excluded at SELECT time (never even read), and stripped again from
 *   rows as defence in depth. Lookup/integrity hashes (phoneHash,
 *   nationalIdHash, recordHash, ...) are kept: they are not credentials
 *   and a restore needs them for dedupe/audit-chain continuity.
 * - Restore drill is dry-run: decrypt + checksum + count + scratch scope
 *   validation, never writes live data. Real restore (standalone desktop
 *   only, explicit MEDORA_ALLOW_REAL_RESTORE=1 + confirmation) lives in
 *   server/backup/restore.ts: scratch load, previous-generation snapshot,
 *   transactional swap with rollback.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { and, asc, desc, eq, getTableColumns, gt, isNull, or, sql } from "drizzle-orm";
import {
  accountingFiscalPeriods,
  aiInsights,
  assistantFailureEvents,
  auditLogs,
  authenticationEvents,
  automationOutboundEvents,
  backupPolicies,
  backupRuns,
  balanceLedgerEntries,
  branchAlerts,
  branchJurisdictions,
  branchUsers,
  branches,
  callInteractions,
  callQueueMembers,
  callQueues,
  callTickets,
  careInteractions,
  cashClosures,
  cashierShifts,
  catalogItems,
  catalogSyncQueue,
  complianceEvidence,
  compliancePacks,
  complianceRuleAudits,
  costCenters,
  creditRequests,
  crmActivities,
  crmContacts,
  crmLeads,
  crmOpportunities,
  customerCareCases,
  customerCareSatisfaction,
  customerCareTasks,
  customerMemberships,
  customerProfiles,
  decisionLogs,
  deliveryDrivers,
  deliveryZones,
  dispenseRecords,
  ePrescriptionLines,
  ePrescriptions,
  employeeAttendance,
  employeeLeaveRequests,
  employeeProfiles,
  expenseDocuments,
  fraudCases,
  gaharCorrectiveActions,
  gaharCriteria,
  gaharEvidence,
  gaharQualityIndicators,
  gaharReadinessProfiles,
  generalLedgerAccounts,
  generalLedgerEntries,
  goodsReceiptLines,
  goodsReceipts,
  healthcareAdmissions,
  healthcareAppointments,
  healthcareBeds,
  healthcareClinicalOrders,
  healthcareEncounters,
  healthcareFacilities,
  healthcarePatientNameTokens,
  compoundingPreparations,
  compoundingPreparationComponents,
  legacyLedgerMigrations,
  emergencyTriageCases,
  clinicalVitalObservations,
  medicationAdministrationRecords,
  facilityAssets,
  facilityMaintenanceTickets,
  coldChainUnits,
  coldChainTemperatureLogs,
  medicalWasteLogs,
  staffCredentials,
  countryTaxSettings,
  productTaxTreatments,
  eInvoiceDrafts,
  countryPayerProfiles,
  healthcarePatients,
  healthcareReferrals,
  heldInvoices,
  hospitalBillingAccounts,
  hrContracts,
  hrPerformanceReviews,
  hrShifts,
  insuranceAppeals,
  insuranceClaimLines,
  insuranceClaims,
  insuranceMembers,
  insurancePayerContracts,
  insurancePreauthorizations,
  insuranceRemittances,
  insuranceRequests,
  interBranchTransferLines,
  interBranchTransfers,
  inventoryBatches,
  jurisdictionProfiles,
  loyaltyMembers,
  loyaltyTransactions,
  membershipPlans,
  ndaAcceptances,
  notificationReads,
  notifications,
  offlineDrafts,
  organizationMemberships,
  organizationSlaPolicies,
  organizations,
  otherExpenses,
  policyKnowledgeArticles,
  prescriptionIntakes,
  procurementRequests,
  products,
  promotions,
  purchaseOrderLines,
  purchaseOrders,
  rbacPermissions,
  rbacRolePermissions,
  rbacRoles,
  rbacUserRoles,
  reportDefinitions,
  reportDeliveryAttempts,
  reportRuns,
  reportTemplates,
  saleItems,
  sales,
  salesReturns,
  scheduledJobs,
  suppliers,
  taxInvoiceTemplates,
  taxInvoices,
  users,
  adverseEventReports,
  clinicalScreeningRules,
  controlledRegisterEntries,
  datamatrixScanLog,
  dispensingChecks,
  formularyItems,
  patientMedicationProfiles,
  patientMedications,
  pharmacistInterventions,
  pharmacyBranchProfiles,
  pharmacyPriceHistory,
  pharmacyProfiles,
  pharmacyServiceBookings,
  recallActions,
  recallCampaigns,
  refillPlans,
  stockMovements,
  stocktakeLines,
  stocktakeSessions,
  stockTransferRequests,
  substitutionRecords,
  supplierInvoices,
  wardStock,
  wardStockRequestLines,
  wardStockRequests,
  whatsappMessages,
  whatsappOptIns,
} from "../../drizzle/schema";
import { deliveryOrders, deliveryTrackingEvents } from "../../drizzle/medora-delivery-schema";
import {
  GpMaxAssessments,
  GpMaxCheckpoints,
  GpMaxLayers,
  GpMaxRecommendations,
} from "../../drizzle/gp-max-schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { storageDelete, storageGetSignedUrl, storagePut } from "../storage";

export const BACKUP_FORMAT_V2 = "MEDORA-BACKUP-V2";
export const BACKUP_KEY_ENV = "MEDORA_BACKUP_ENCRYPTION_KEY";

export type BackupScope = { organizationId: number; branchId: number | null };
export type BackupTableManifest = { name: string; count: number; sha256: string };
export type BackupManifest = {
  format: typeof BACKUP_FORMAT_V2;
  generatedAt: string;
  scope: BackupScope;
  tables: BackupTableManifest[];
  totalRecords: number;
  plaintextSha256: string;
  plaintextBytes: number;
};
export type BackupPayload = {
  format: typeof BACKUP_FORMAT_V2;
  generatedAt: string;
  scope: BackupScope;
  tables: Record<string, Record<string, unknown>[]>;
};

/* ---------------- encryption key (env-gated, fail-closed) ---------------- */

export function parseBackupKey(raw: string | undefined): Buffer | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^[a-fA-F0-9]{64}$/.test(value)) return Buffer.from(value, "hex");
  try {
    const decoded = Buffer.from(value, "base64");
    return decoded.length === 32 ? decoded : null;
  } catch {
    return null;
  }
}

export function backupEncryptionStatus(env: NodeJS.ProcessEnv = process.env) {
  const raw = env[BACKUP_KEY_ENV];
  if (!raw?.trim()) {
    return { configured: false, valid: false, reason: "backup-encryption-key-missing" as const };
  }
  if (!parseBackupKey(raw)) {
    return { configured: true, valid: false, reason: "backup-encryption-key-invalid" as const };
  }
  return { configured: true, valid: true, reason: null };
}

function requireBackupKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const status = backupEncryptionStatus(env);
  if (!status.valid) throw new Error(status.reason ?? "backup-encryption-key-missing");
  return parseBackupKey(env[BACKUP_KEY_ENV]) as Buffer;
}

/* ---------------- envelope encrypt / decrypt ---------------- */

function aadFor(scope: BackupScope): Buffer {
  return Buffer.from(`${BACKUP_FORMAT_V2}:${scope.organizationId}:${scope.branchId ?? "all"}`);
}

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function buildManifest(payload: BackupPayload, plaintext: Buffer): BackupManifest {
  const tables = Object.entries(payload.tables).map(([name, rows]) => ({
    name,
    count: rows.length,
    sha256: sha256Hex(JSON.stringify(rows)),
  }));
  return {
    format: BACKUP_FORMAT_V2,
    generatedAt: payload.generatedAt,
    scope: payload.scope,
    tables,
    totalRecords: tables.reduce((sum, table) => sum + table.count, 0),
    plaintextSha256: sha256Hex(plaintext),
    plaintextBytes: plaintext.length,
  };
}

export function encryptBackupPayload(
  payload: BackupPayload,
  key: Buffer
): { envelope: Buffer; manifest: BackupManifest } {
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const manifest = buildManifest(payload, plaintext);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aadFor(payload.scope));
  const ciphertext = Buffer.concat([cipher.update(gzipSync(plaintext)), cipher.final()]);
  const header = {
    format: BACKUP_FORMAT_V2,
    algorithm: "AES-256-GCM",
    compression: "gzip",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    manifest,
  };
  const envelope = Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`, "utf8"),
    ciphertext,
  ]);
  return { envelope, manifest };
}

export type DecryptedBackup = { payload: BackupPayload; manifest: BackupManifest };

export function decryptBackupEnvelope(envelope: Buffer, key: Buffer): DecryptedBackup {
  const newline = envelope.indexOf(0x0a);
  if (newline <= 0) throw new Error("backup-envelope-invalid");
  let header: {
    format?: string;
    algorithm?: string;
    iv?: string;
    tag?: string;
    manifest?: BackupManifest;
  };
  try {
    header = JSON.parse(envelope.subarray(0, newline).toString("utf8"));
  } catch {
    throw new Error("backup-envelope-invalid");
  }
  if (
    header.format !== BACKUP_FORMAT_V2 ||
    header.algorithm !== "AES-256-GCM" ||
    !header.iv ||
    !header.tag ||
    !header.manifest
  ) {
    throw new Error("backup-envelope-invalid");
  }
  const manifest = header.manifest;
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
  decipher.setAAD(aadFor(manifest.scope));
  decipher.setAuthTag(Buffer.from(header.tag, "base64"));
  let plaintext: Buffer;
  try {
    plaintext = gunzipSync(
      Buffer.concat([decipher.update(envelope.subarray(newline + 1)), decipher.final()])
    );
  } catch {
    // GCM authentication failure (tamper / wrong key) or corrupt gzip.
    throw new Error("backup-decrypt-failed");
  }
  if (sha256Hex(plaintext) !== manifest.plaintextSha256) {
    throw new Error("backup-manifest-mismatch");
  }
  const payload = JSON.parse(plaintext.toString("utf8")) as BackupPayload;
  verifyPayloadAgainstManifest(payload, manifest);
  return { payload, manifest };
}

export function verifyPayloadAgainstManifest(payload: BackupPayload, manifest: BackupManifest) {
  if (payload.format !== BACKUP_FORMAT_V2) throw new Error("backup-format-invalid");
  if (
    payload.scope?.organizationId !== manifest.scope.organizationId ||
    (payload.scope?.branchId ?? null) !== (manifest.scope.branchId ?? null)
  ) {
    throw new Error("backup-scope-mismatch");
  }
  let total = 0;
  for (const table of manifest.tables) {
    const rows = payload.tables?.[table.name];
    if (!Array.isArray(rows) || rows.length !== table.count) {
      throw new Error("backup-manifest-mismatch");
    }
    if (sha256Hex(JSON.stringify(rows)) !== table.sha256) {
      throw new Error("backup-manifest-mismatch");
    }
    total += rows.length;
  }
  if (total !== manifest.totalRecords) throw new Error("backup-manifest-mismatch");
  return { totalRecords: total, tables: manifest.tables.length };
}

/**
 * Scratch validation for the restore drill: every row must be an object
 * whose organization/branch scope (when present) matches the backup scope.
 * Runs purely in memory — this is the "restore into scratch" step and it
 * never touches the live database.
 */
export function scratchValidateBackup(payload: BackupPayload) {
  let checkedRows = 0;
  let scopeViolations = 0;
  const perTable: Record<string, number> = {};
  for (const [name, rows] of Object.entries(payload.tables)) {
    perTable[name] = rows.length;
    for (const row of rows) {
      checkedRows += 1;
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        scopeViolations += 1;
        continue;
      }
      const org = (row as Record<string, unknown>).organizationId;
      if (org !== undefined && org !== null && Number(org) !== payload.scope.organizationId) {
        scopeViolations += 1;
      }
      const branch = (row as Record<string, unknown>).branchId;
      if (
        payload.scope.branchId !== null &&
        branch !== undefined &&
        branch !== null &&
        Number(branch) !== payload.scope.branchId &&
        name !== "organization"
      ) {
        scopeViolations += 1;
      }
    }
  }
  if (scopeViolations > 0) throw new Error("backup-restore-scratch-invalid");
  return { checkedRows, scopeViolations, perTable };
}

/* ---------------- chunked core-table export (TiDB-safe) ---------------- */

const SENSITIVE_COLUMN = /password|secret|token|api[-_]?key|private[-_]?key|session|signature|taskUid|fileUrl|openId/i;

export function stripSensitiveColumns<T extends Record<string, unknown>>(row: T): T {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (SENSITIVE_COLUMN.test(key)) continue;
    clean[key] = value;
  }
  return clean as T;
}

type TableSpec = {
  name: string;
  table: any;
  /**
   * organization: the org row itself. org: organizationId match.
   * orgBranch: org match and (branch match OR branchId IS NULL — org-wide
   * rows belong in a branch backup; other branches never leak).
   * global: platform reference data with no tenant column.
   * child: no organization column; scoped via fk IN (SELECT parentKey
   * FROM parent WHERE <parentScope>) so lines/children follow their parent.
   */
  scope: "organization" | "org" | "orgBranch" | "global" | "child";
  fk?: string;
  parent?: any;
  parentKey?: string;
  parentScope?: "org" | "orgBranch" | "global" | "branch";
  /** Columns never selected (drift/identity), on top of SENSITIVE_COLUMN. */
  excludeColumns?: string[];
};

/**
 * Tables deliberately NOT exported, with the reason. Everything else in
 * drizzle/schema.ts (plus delivery orders/tracking and GP-MAX, which live
 * in sibling schema files) is in BACKUP_CORE_TABLES below; a contract test
 * fails if a new schema table is in neither list.
 */
export const BACKUP_EXCLUDED_TABLES: Record<string, string> = {
  internalCredentials: "password hashes — accounts are re-provisioned after restore",
  internalSessions: "live session hashes",
  passwordResetTokens: "password-reset token hashes",
  icd11Codes: "large public reference data, re-seeded by scripts/seed-icd11.mjs",
  aiReviewRuns: "no migration creates this table (schema scaffold only)",
  aiReviewFindings: "no migration creates this table (schema scaffold only)",
  aiReviewRecommendations: "no migration creates this table (schema scaffold only)",
  syncOutbox: "device sync state, no organization scope",
  syncMeta: "device sync state, no organization scope",
};

/**
 * All critical tables (165): fit for a 512 MB instance via chunked reads
 * and the loud byte cap; credential tables excluded (above).
 * branchAlerts.organizationId is excluded at SELECT: it exists in the
 * Drizzle schema but no migration created that column, so selecting it
 * would fail the whole backup; the row is scoped via its branch instead.
 * deliveryDrivers.user_id/created_at and employeeAttendance geo/biometric
 * columns are not in the Drizzle schema, so they are not exported.
 */
export const BACKUP_CORE_TABLES: TableSpec[] = [
  { name: "organization", table: organizations, scope: "organization" },
  { name: "organizationMemberships", table: organizationMemberships, scope: "org" },
  { name: "users", table: users, scope: "child", fk: "id", parent: organizationMemberships, parentKey: "userId", parentScope: "org", excludeColumns: ["openId"] },
  { name: "ndaAcceptances", table: ndaAcceptances, scope: "child", fk: "userId", parent: organizationMemberships, parentKey: "userId", parentScope: "org" },
  { name: "branches", table: branches, scope: "org" },
  { name: "branchUsers", table: branchUsers, scope: "child", fk: "branchId", parent: branches, parentKey: "id", parentScope: "branch" },
  { name: "products", table: products, scope: "org" },
  { name: "inventoryBatches", table: inventoryBatches, scope: "orgBranch" },
  { name: "sales", table: sales, scope: "orgBranch" },
  { name: "promotions", table: promotions, scope: "orgBranch" },
  { name: "saleItems", table: saleItems, scope: "child", fk: "saleId", parent: sales, parentKey: "id", parentScope: "orgBranch" },
  { name: "heldInvoices", table: heldInvoices, scope: "orgBranch" },
  { name: "salesReturns", table: salesReturns, scope: "orgBranch" },
  { name: "taxInvoices", table: taxInvoices, scope: "orgBranch" },
  { name: "taxInvoiceTemplates", table: taxInvoiceTemplates, scope: "orgBranch" },
  { name: "auditLogs", table: auditLogs, scope: "orgBranch" },
  { name: "decisionLogs", table: decisionLogs, scope: "orgBranch" },
  { name: "organizationSlaPolicies", table: organizationSlaPolicies, scope: "org" },
  { name: "scheduledJobs", table: scheduledJobs, scope: "orgBranch" },
  { name: "automationOutboundEvents", table: automationOutboundEvents, scope: "orgBranch" },
  { name: "backupPolicies", table: backupPolicies, scope: "orgBranch" },
  { name: "backupRuns", table: backupRuns, scope: "orgBranch" },
  { name: "branchAlerts", table: branchAlerts, scope: "child", fk: "branchId", parent: branches, parentKey: "id", parentScope: "branch", excludeColumns: ["organizationId"] },
  { name: "notifications", table: notifications, scope: "orgBranch" },
  { name: "assistantFailureEvents", table: assistantFailureEvents, scope: "orgBranch" },
  { name: "notificationReads", table: notificationReads, scope: "child", fk: "notificationId", parent: notifications, parentKey: "id", parentScope: "orgBranch" },
  { name: "policyKnowledgeArticles", table: policyKnowledgeArticles, scope: "orgBranch" },
  { name: "prescriptionIntakes", table: prescriptionIntakes, scope: "orgBranch" },
  { name: "ePrescriptions", table: ePrescriptions, scope: "orgBranch" },
  { name: "ePrescriptionLines", table: ePrescriptionLines, scope: "child", fk: "prescriptionId", parent: ePrescriptions, parentKey: "id", parentScope: "orgBranch" },
  { name: "dispenseRecords", table: dispenseRecords, scope: "orgBranch" },
  { name: "customerProfiles", table: customerProfiles, scope: "orgBranch" },
  { name: "careInteractions", table: careInteractions, scope: "child", fk: "customerId", parent: customerProfiles, parentKey: "id", parentScope: "orgBranch" },
  { name: "callTickets", table: callTickets, scope: "orgBranch" },
  { name: "catalogItems", table: catalogItems, scope: "org" },
  { name: "catalogSyncQueue", table: catalogSyncQueue, scope: "org" },
  { name: "jurisdictionProfiles", table: jurisdictionProfiles, scope: "global" },
  { name: "branchJurisdictions", table: branchJurisdictions, scope: "child", fk: "branchId", parent: branches, parentKey: "id", parentScope: "branch" },
  { name: "compliancePacks", table: compliancePacks, scope: "global" },
  { name: "complianceRuleAudits", table: complianceRuleAudits, scope: "child", fk: "packId", parent: compliancePacks, parentKey: "id", parentScope: "global" },
  { name: "complianceEvidence", table: complianceEvidence, scope: "global" },
  { name: "offlineDrafts", table: offlineDrafts, scope: "child", fk: "createdByUserId", parent: organizationMemberships, parentKey: "userId", parentScope: "org" },
  { name: "reportTemplates", table: reportTemplates, scope: "orgBranch" },
  { name: "reportDefinitions", table: reportDefinitions, scope: "org" },
  { name: "reportRuns", table: reportRuns, scope: "org" },
  { name: "reportDeliveryAttempts", table: reportDeliveryAttempts, scope: "org" },
  { name: "insuranceRequests", table: insuranceRequests, scope: "org" },
  { name: "authenticationEvents", table: authenticationEvents, scope: "orgBranch" },
  { name: "healthcareFacilities", table: healthcareFacilities, scope: "orgBranch" },
  { name: "healthcarePatients", table: healthcarePatients, scope: "orgBranch" },
  { name: "healthcarePatientNameTokens", table: healthcarePatientNameTokens, scope: "orgBranch" },
  { name: "compoundingPreparations", table: compoundingPreparations, scope: "orgBranch" },
  { name: "compoundingPreparationComponents", table: compoundingPreparationComponents, scope: "child", fk: "preparationId", parent: compoundingPreparations, parentKey: "id", parentScope: "orgBranch" },
  { name: "legacyLedgerMigrations", table: legacyLedgerMigrations, scope: "orgBranch" },
  { name: "emergencyTriageCases", table: emergencyTriageCases, scope: "orgBranch" },
  { name: "clinicalVitalObservations", table: clinicalVitalObservations, scope: "orgBranch" },
  { name: "medicationAdministrationRecords", table: medicationAdministrationRecords, scope: "orgBranch" },
  { name: "facilityAssets", table: facilityAssets, scope: "orgBranch" },
  { name: "facilityMaintenanceTickets", table: facilityMaintenanceTickets, scope: "orgBranch" },
  { name: "coldChainUnits", table: coldChainUnits, scope: "orgBranch" },
  { name: "coldChainTemperatureLogs", table: coldChainTemperatureLogs, scope: "orgBranch" },
  { name: "medicalWasteLogs", table: medicalWasteLogs, scope: "orgBranch" },
  { name: "staffCredentials", table: staffCredentials, scope: "orgBranch" },
  { name: "countryTaxSettings", table: countryTaxSettings, scope: "orgBranch" },
  { name: "productTaxTreatments", table: productTaxTreatments, scope: "orgBranch" },
  { name: "eInvoiceDrafts", table: eInvoiceDrafts, scope: "orgBranch" },
  { name: "countryPayerProfiles", table: countryPayerProfiles, scope: "orgBranch" },
  { name: "healthcareEncounters", table: healthcareEncounters, scope: "orgBranch" },
  { name: "healthcareAppointments", table: healthcareAppointments, scope: "orgBranch" },
  { name: "healthcareReferrals", table: healthcareReferrals, scope: "org" },
  { name: "insuranceMembers", table: insuranceMembers, scope: "org" },
  { name: "insuranceClaims", table: insuranceClaims, scope: "orgBranch" },
  { name: "insuranceClaimLines", table: insuranceClaimLines, scope: "child", fk: "claimId", parent: insuranceClaims, parentKey: "id", parentScope: "orgBranch" },
  { name: "healthcareBeds", table: healthcareBeds, scope: "orgBranch" },
  { name: "healthcareAdmissions", table: healthcareAdmissions, scope: "orgBranch" },
  { name: "healthcareClinicalOrders", table: healthcareClinicalOrders, scope: "orgBranch" },
  { name: "insurancePayerContracts", table: insurancePayerContracts, scope: "org" },
  { name: "insurancePreauthorizations", table: insurancePreauthorizations, scope: "orgBranch" },
  { name: "insuranceRemittances", table: insuranceRemittances, scope: "orgBranch" },
  { name: "insuranceAppeals", table: insuranceAppeals, scope: "orgBranch" },
  { name: "hospitalBillingAccounts", table: hospitalBillingAccounts, scope: "orgBranch" },
  { name: "gaharReadinessProfiles", table: gaharReadinessProfiles, scope: "orgBranch" },
  { name: "gaharCriteria", table: gaharCriteria, scope: "child", fk: "profileId", parent: gaharReadinessProfiles, parentKey: "id", parentScope: "orgBranch" },
  { name: "gaharEvidence", table: gaharEvidence, scope: "child", fk: "profileId", parent: gaharReadinessProfiles, parentKey: "id", parentScope: "orgBranch" },
  { name: "gaharCorrectiveActions", table: gaharCorrectiveActions, scope: "child", fk: "profileId", parent: gaharReadinessProfiles, parentKey: "id", parentScope: "orgBranch" },
  { name: "gaharQualityIndicators", table: gaharQualityIndicators, scope: "child", fk: "profileId", parent: gaharReadinessProfiles, parentKey: "id", parentScope: "orgBranch" },
  { name: "employeeProfiles", table: employeeProfiles, scope: "orgBranch" },
  { name: "employeeAttendance", table: employeeAttendance, scope: "orgBranch" },
  { name: "employeeLeaveRequests", table: employeeLeaveRequests, scope: "orgBranch" },
  { name: "procurementRequests", table: procurementRequests, scope: "orgBranch" },
  { name: "aiInsights", table: aiInsights, scope: "orgBranch" },
  { name: "fraudCases", table: fraudCases, scope: "orgBranch" },
  { name: "crmLeads", table: crmLeads, scope: "orgBranch" },
  { name: "cashierShifts", table: cashierShifts, scope: "orgBranch" },
  { name: "cashClosures", table: cashClosures, scope: "orgBranch" },
  { name: "generalLedgerAccounts", table: generalLedgerAccounts, scope: "orgBranch" },
  { name: "generalLedgerEntries", table: generalLedgerEntries, scope: "orgBranch" },
  { name: "accountingFiscalPeriods", table: accountingFiscalPeriods, scope: "orgBranch" },
  { name: "costCenters", table: costCenters, scope: "orgBranch" },
  { name: "otherExpenses", table: otherExpenses, scope: "orgBranch" },
  { name: "expenseDocuments", table: expenseDocuments, scope: "orgBranch" },
  { name: "interBranchTransfers", table: interBranchTransfers, scope: "org" },
  { name: "interBranchTransferLines", table: interBranchTransferLines, scope: "org" },
  { name: "membershipPlans", table: membershipPlans, scope: "org" },
  { name: "loyaltyMembers", table: loyaltyMembers, scope: "org" },
  { name: "loyaltyTransactions", table: loyaltyTransactions, scope: "orgBranch" },
  { name: "customerMemberships", table: customerMemberships, scope: "org" },
  { name: "suppliers", table: suppliers, scope: "orgBranch" },
  { name: "purchaseOrders", table: purchaseOrders, scope: "orgBranch" },
  { name: "purchaseOrderLines", table: purchaseOrderLines, scope: "child", fk: "purchaseOrderId", parent: purchaseOrders, parentKey: "id", parentScope: "orgBranch" },
  { name: "goodsReceipts", table: goodsReceipts, scope: "orgBranch" },
  { name: "goodsReceiptLines", table: goodsReceiptLines, scope: "child", fk: "goodsReceiptId", parent: goodsReceipts, parentKey: "id", parentScope: "orgBranch" },
  { name: "balanceLedgerEntries", table: balanceLedgerEntries, scope: "orgBranch" },
  { name: "creditRequests", table: creditRequests, scope: "orgBranch" },
  { name: "crmContacts", table: crmContacts, scope: "orgBranch" },
  { name: "crmOpportunities", table: crmOpportunities, scope: "orgBranch" },
  { name: "crmActivities", table: crmActivities, scope: "orgBranch" },
  { name: "hrContracts", table: hrContracts, scope: "orgBranch" },
  { name: "hrShifts", table: hrShifts, scope: "orgBranch" },
  { name: "hrPerformanceReviews", table: hrPerformanceReviews, scope: "orgBranch" },
  { name: "callQueues", table: callQueues, scope: "orgBranch" },
  { name: "callQueueMembers", table: callQueueMembers, scope: "orgBranch" },
  { name: "callInteractions", table: callInteractions, scope: "orgBranch" },
  { name: "customerCareCases", table: customerCareCases, scope: "orgBranch" },
  { name: "customerCareTasks", table: customerCareTasks, scope: "orgBranch" },
  { name: "customerCareSatisfaction", table: customerCareSatisfaction, scope: "orgBranch" },
  { name: "rbacPermissions", table: rbacPermissions, scope: "global" },
  { name: "rbacRoles", table: rbacRoles, scope: "org" },
  { name: "rbacRolePermissions", table: rbacRolePermissions, scope: "child", fk: "roleId", parent: rbacRoles, parentKey: "id", parentScope: "org" },
  { name: "rbacUserRoles", table: rbacUserRoles, scope: "org" },
  { name: "deliveryZones", table: deliveryZones, scope: "org" },
  { name: "deliveryDrivers", table: deliveryDrivers, scope: "org" },
  { name: "whatsappOptIns", table: whatsappOptIns, scope: "orgBranch" },
  { name: "whatsappMessages", table: whatsappMessages, scope: "orgBranch" },
  { name: "deliveryOrders", table: deliveryOrders, scope: "org" },
  { name: "deliveryTrackingEvents", table: deliveryTrackingEvents, scope: "child", fk: "deliveryId", parent: deliveryOrders, parentKey: "id", parentScope: "org" },
  { name: "pharmacyBranchProfiles", table: pharmacyBranchProfiles, scope: "orgBranch" },
  { name: "stockMovements", table: stockMovements, scope: "orgBranch" },
  { name: "stocktakeSessions", table: stocktakeSessions, scope: "orgBranch" },
  { name: "stocktakeLines", table: stocktakeLines, scope: "orgBranch" },
  { name: "patientMedicationProfiles", table: patientMedicationProfiles, scope: "orgBranch" },
  { name: "patientMedications", table: patientMedications, scope: "orgBranch" },
  { name: "clinicalScreeningRules", table: clinicalScreeningRules, scope: "orgBranch" },
  { name: "pharmacistInterventions", table: pharmacistInterventions, scope: "orgBranch" },
  { name: "dispensingChecks", table: dispensingChecks, scope: "orgBranch" },
  { name: "refillPlans", table: refillPlans, scope: "orgBranch" },
  { name: "controlledRegisterEntries", table: controlledRegisterEntries, scope: "orgBranch" },
  { name: "recallCampaigns", table: recallCampaigns, scope: "orgBranch" },
  { name: "recallActions", table: recallActions, scope: "orgBranch" },
  { name: "adverseEventReports", table: adverseEventReports, scope: "orgBranch" },
  { name: "pharmacyServiceBookings", table: pharmacyServiceBookings, scope: "orgBranch" },
  { name: "formularyItems", table: formularyItems, scope: "orgBranch" },
  { name: "wardStockRequests", table: wardStockRequests, scope: "orgBranch" },
  { name: "wardStockRequestLines", table: wardStockRequestLines, scope: "orgBranch" },
  { name: "supplierInvoices", table: supplierInvoices, scope: "orgBranch" },
  { name: "pharmacyPriceHistory", table: pharmacyPriceHistory, scope: "orgBranch" },
  { name: "substitutionRecords", table: substitutionRecords, scope: "orgBranch" },
  { name: "pharmacyProfiles", table: pharmacyProfiles, scope: "orgBranch" },
  { name: "stockTransferRequests", table: stockTransferRequests, scope: "org" },
  { name: "wardStock", table: wardStock, scope: "orgBranch" },
  { name: "datamatrixScanLog", table: datamatrixScanLog, scope: "orgBranch" },
  { name: "gpMaxLayers", table: GpMaxLayers, scope: "global" },
  { name: "gpMaxCheckpoints", table: GpMaxCheckpoints, scope: "child", fk: "layerId", parent: GpMaxLayers, parentKey: "id", parentScope: "global" },
  { name: "gpMaxAssessments", table: GpMaxAssessments, scope: "org" },
  { name: "gpMaxRecommendations", table: GpMaxRecommendations, scope: "child", fk: "assessmentId", parent: GpMaxAssessments, parentKey: "id", parentScope: "org" },
];

export function backupChunkRows(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.MEDORA_BACKUP_CHUNK_ROWS ?? 1000);
  if (!Number.isFinite(parsed)) return 1000;
  return Math.min(5000, Math.max(100, Math.floor(parsed)));
}

export function backupMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.MEDORA_BACKUP_MAX_BYTES ?? 256 * 1024 * 1024);
  if (!Number.isFinite(parsed) || parsed <= 0) return 256 * 1024 * 1024;
  return Math.floor(parsed);
}

/** Columns selected for a spec: everything except sensitive/excluded. */
export function backupSelectColumns(spec: TableSpec): Record<string, unknown> {
  const excluded = new Set(spec.excludeColumns ?? []);
  const columns: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(getTableColumns(spec.table))) {
    if (excluded.has(name) || SENSITIVE_COLUMN.test(name)) continue;
    columns[name] = column;
  }
  return columns;
}

function orgBranchCondition(table: any, scope: BackupScope) {
  const conditions = [eq(table.organizationId, scope.organizationId)];
  if (scope.branchId !== null) {
    // Org-wide rows (branchId IS NULL: WhatsApp opt-ins, policies, ...)
    // belong in a branch backup; rows of other branches never leak.
    conditions.push(or(eq(table.branchId, scope.branchId), isNull(table.branchId)) as never);
  }
  return conditions;
}

function specConditions(spec: TableSpec, scope: BackupScope, lastId: number) {
  const conditions: unknown[] = [gt(spec.table.id, lastId)];
  if (spec.scope === "organization") {
    conditions.push(eq(spec.table.id, scope.organizationId));
  } else if (spec.scope === "org") {
    conditions.push(eq(spec.table.organizationId, scope.organizationId));
  } else if (spec.scope === "orgBranch") {
    conditions.push(...orgBranchCondition(spec.table, scope));
  } else if (spec.scope === "child") {
    const parent = spec.parent;
    const parentConditions: unknown[] = [];
    if (spec.parentScope === "org") {
      parentConditions.push(eq(parent.organizationId, scope.organizationId));
    } else if (spec.parentScope === "orgBranch") {
      parentConditions.push(...orgBranchCondition(parent, scope));
    } else if (spec.parentScope === "branch") {
      parentConditions.push(eq(parent.organizationId, scope.organizationId));
      if (scope.branchId !== null) parentConditions.push(eq(parent.id, scope.branchId));
    }
    const where = parentConditions.length
      ? sql` WHERE ${and(...(parentConditions as never[]))}`
      : sql``;
    conditions.push(
      sql`${spec.table[spec.fk as string]} IN (SELECT ${parent[spec.parentKey as string]} FROM ${parent}${where})`
    );
  }
  // "global": platform reference data, no tenant filter.
  return conditions;
}

/**
 * Export every critical table in primary-key chunks. No silent truncation:
 * either all rows are exported or the run fails with backup-too-large.
 * Sensitive columns are excluded at SELECT time and stripped again after.
 */
export async function exportCoreTables(
  db: any,
  scope: BackupScope,
  env: NodeJS.ProcessEnv = process.env
): Promise<BackupPayload> {
  const chunk = backupChunkRows(env);
  const maxBytes = backupMaxBytes(env);
  const tables: Record<string, Record<string, unknown>[]> = {};
  let approxBytes = 0;
  for (const spec of BACKUP_CORE_TABLES) {
    const rows: Record<string, unknown>[] = [];
    let lastId = 0;
    for (;;) {
      const batch = await db
        .select(backupSelectColumns(spec))
        .from(spec.table)
        .where(and(...(specConditions(spec, scope, lastId) as never[])))
        .orderBy(asc(spec.table.id))
        .limit(chunk);
      if (!batch.length) break;
      for (const row of batch) {
        const clean = stripSensitiveColumns(row as Record<string, unknown>);
        approxBytes += JSON.stringify(clean).length;
        if (approxBytes > maxBytes) throw new Error("backup-too-large");
        rows.push(clean);
      }
      lastId = Number(batch[batch.length - 1].id);
      if (batch.length < chunk) break;
    }
    tables[spec.name] = rows;
  }
  return {
    format: BACKUP_FORMAT_V2,
    generatedAt: new Date().toISOString(),
    scope,
    tables,
  };
}

/* ---------------- storage (S3-compatible or private local) ---------------- */

export type BackupStorageMode = "s3" | "local" | "none";

export function backupStorageMode(env: NodeJS.ProcessEnv = process.env): BackupStorageMode {
  if (env.S3_ENDPOINT && env.S3_BUCKET_NAME && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
    return "s3";
  }
  if (env.MEDORA_BACKUP_LOCAL_DIR?.trim()) return "local";
  return "none";
}

function localPathFor(key: string, env: NodeJS.ProcessEnv): string {
  const base = resolve(env.MEDORA_BACKUP_LOCAL_DIR as string);
  const target = resolve(base, key);
  if (target !== base && !target.startsWith(`${base}${sep}`)) {
    throw new Error("backup-storage-key-invalid");
  }
  return target;
}

export async function backupStoragePut(
  key: string,
  body: Buffer,
  contentType: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<{ key: string; mode: BackupStorageMode }> {
  const mode = backupStorageMode(env);
  if (mode === "s3") {
    const stored = await storagePut(key, body, contentType);
    return { key: stored.key, mode };
  }
  if (mode === "local") {
    const target = localPathFor(key, env);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, body, { mode: 0o600 });
    return { key, mode };
  }
  throw new Error("backup-storage-not-configured");
}

export async function backupStorageGet(
  key: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<Buffer> {
  const mode = backupStorageMode(env);
  if (mode === "s3") {
    const response = await fetch(await storageGetSignedUrl(key));
    if (!response.ok) throw new Error("backup-object-unavailable");
    return Buffer.from(await response.arrayBuffer());
  }
  if (mode === "local") return readFile(localPathFor(key, env));
  throw new Error("backup-storage-not-configured");
}

export async function backupStorageDelete(
  key: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const mode = backupStorageMode(env);
  if (mode === "s3") return storageDelete(key);
  if (mode === "local") {
    await unlink(localPathFor(key, env)).catch(() => undefined);
    return;
  }
  throw new Error("backup-storage-not-configured");
}

export function sidecarKey(manifestKey: string): string {
  return `${manifestKey}.manifest.json`;
}

/* ---------------- audit (counts/codes only, never data) ---------------- */

export async function recordBackupAudit(
  db: any,
  input: {
    userId: number | null;
    organizationId: number;
    branchId: number | null;
    action: string;
    entityId: string;
  }
): Promise<void> {
  try {
    const previous = await db
      .select({ recordHash: auditLogs.recordHash })
      .from(auditLogs)
      .where(eq(auditLogs.organizationId, input.organizationId))
      .orderBy(desc(auditLogs.id))
      .limit(1);
    const createdAt = new Date();
    await db.insert(auditLogs).values({
      userId: input.userId,
      organizationId: input.organizationId,
      branchId: input.branchId,
      action: input.action.slice(0, 80),
      entityType: "backup",
      entityId: input.entityId.slice(0, 80),
      previousHash: previous[0]?.recordHash ?? null,
      recordHash: hashAuditRecord({
        eventType: input.action,
        userId: input.userId,
        organizationId: input.organizationId,
        branchId: input.branchId,
        requestId: input.entityId,
        createdAt: createdAt.toISOString(),
      }),
      createdAt,
    });
  } catch {
    // Audit is best-effort here; the backup run row itself is the record.
  }
}

/* ---------------- run execution + retention ---------------- */

export type BackupPolicyRow = {
  id: number;
  organizationId: number;
  branchId: number | null;
  retentionDays: number;
  storagePrefix?: string | null;
  cronExpression?: string;
  active?: number;
  createdAt?: Date | string;
};

export async function pruneExpiredBackups(
  db: any,
  policy: BackupPolicyRow,
  keepRunId: number,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date()
): Promise<number> {
  const cutoff = new Date(now.getTime() - policy.retentionDays * 24 * 60 * 60 * 1000);
  const runs = await db
    .select()
    .from(backupRuns)
    .where(and(eq(backupRuns.policyId, policy.id), eq(backupRuns.status, "verified")))
    .orderBy(desc(backupRuns.id))
    .limit(500);
  let pruned = 0;
  for (const run of runs) {
    if (run.id === keepRunId || !run.manifestKey) continue;
    const completed = run.completedAt ? new Date(run.completedAt) : null;
    if (!completed || completed >= cutoff) continue;
    // Never prune the newest verified backup, even if it is past retention.
    if (runs.find((candidate: any) => candidate.manifestKey)?.id === run.id) continue;
    try {
      await backupStorageDelete(run.manifestKey, env);
      await backupStorageDelete(sidecarKey(run.manifestKey), env).catch(() => undefined);
      await db
        .update(backupRuns)
        .set({ manifestKey: null, errorCode: "retention-expired" })
        .where(eq(backupRuns.id, run.id));
      pruned += 1;
    } catch {
      // Leave the row untouched so the next run retries the prune.
    }
  }
  return pruned;
}

/**
 * Safe diagnostic code for a failed run: AWS SDK errors carry the useful
 * code in name/code (message is often generic), driver errors in code/errno.
 * Only a bounded [A-Za-z0-9_.:-] token is kept — never messages with bound
 * parameters, credentials, or row data.
 */
export function backupRunErrorCode(error: unknown): string {
  const e = (typeof error === "string" ? { message: error } : error ?? {}) as { name?: unknown; code?: unknown; errno?: unknown; message?: unknown; $metadata?: { httpStatusCode?: unknown } };
  const candidates = [
    typeof e.code === "string" ? e.code : null,
    typeof e.name === "string" && e.name !== "Error" ? e.name : null,
    typeof e.errno === "number" ? String(e.errno) : null,
    typeof e.message === "string" ? e.message : null,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const token = candidate.trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 80);
    if (token) {
      const status = e.$metadata?.httpStatusCode;
      return typeof status === "number" ? `${token}:${status}`.slice(0, 80) : token;
    }
  }
  return "backup-failed";
}

export async function executeBackupRun(
  db: any,
  policy: BackupPolicyRow,
  options: {
    idempotencyKey: string;
    taskUid?: string | null;
    actorUserId?: number | null;
    trigger: "manual" | "scheduled" | "catch-up" | "heartbeat";
    env?: NodeJS.ProcessEnv;
  }
) {
  const env = options.env ?? process.env;
  const existing = await db
    .select()
    .from(backupRuns)
    .where(
      and(eq(backupRuns.policyId, policy.id), eq(backupRuns.idempotencyKey, options.idempotencyKey))
    )
    .limit(1);
  if (existing[0]) return { ...existing[0], duplicate: true as const };

  const inserted = await db.insert(backupRuns).values({
    policyId: policy.id,
    organizationId: policy.organizationId,
    branchId: policy.branchId,
    taskUid: options.taskUid ?? null,
    idempotencyKey: options.idempotencyKey,
    status: "running",
    startedAt: new Date(),
  });
  const runId = Number(inserted[0].insertId);
  try {
    const key = requireBackupKey(env); // fail-closed before reading any data
    if (backupStorageMode(env) === "none") throw new Error("backup-storage-not-configured");
    const scope: BackupScope = {
      organizationId: policy.organizationId,
      branchId: policy.branchId ?? null,
    };
    const payload = await exportCoreTables(db, scope, env);
    const { envelope, manifest } = encryptBackupPayload(payload, key);
    const envelopeSha256 = sha256Hex(envelope);
    const objectKey = `${policy.storagePrefix ?? `backups/org-${policy.organizationId}`}/run-${runId}-${envelopeSha256.slice(0, 16)}.medora-backup`;
    const stored = await backupStoragePut(objectKey, envelope, "application/octet-stream", env);
    // Sidecar: manifest metadata only (counts/checksums/size), no row data.
    await backupStoragePut(
      sidecarKey(stored.key),
      Buffer.from(
        JSON.stringify({
          format: BACKUP_FORMAT_V2,
          runId,
          policyId: policy.id,
          scope,
          generatedAt: manifest.generatedAt,
          tables: manifest.tables,
          totalRecords: manifest.totalRecords,
          envelopeSha256,
          sizeBytes: envelope.length,
          storageMode: stored.mode,
          trigger: options.trigger,
        })
      ),
      "application/json",
      env
    ).catch(() => undefined);
    await db
      .update(backupRuns)
      .set({
        status: "verified",
        manifestKey: stored.key,
        manifestSha256: envelopeSha256,
        recordCount: manifest.totalRecords,
        completedAt: new Date(),
      })
      .where(eq(backupRuns.id, runId));
    await recordBackupAudit(db, {
      userId: options.actorUserId ?? null,
      organizationId: policy.organizationId,
      branchId: policy.branchId ?? null,
      action: "backup_run_verified",
      entityId: `run:${runId}:${options.trigger}`,
    });
    const pruned = await pruneExpiredBackups(db, policy, runId, env).catch(() => 0);
    return {
      id: runId,
      status: "verified" as const,
      manifestKey: stored.key,
      manifestSha256: envelopeSha256,
      recordCount: manifest.totalRecords,
      sizeBytes: envelope.length,
      storageMode: stored.mode,
      prunedExpired: pruned,
      duplicate: false as const,
    };
  } catch (error) {
    const code = backupRunErrorCode(error);
    console.log(`[medora-backup] run failed: ${code}`);
    await db
      .update(backupRuns)
      .set({ status: "failed", errorCode: code, completedAt: new Date() })
      .where(eq(backupRuns.id, runId))
      .catch(() => undefined);
    await recordBackupAudit(db, {
      userId: options.actorUserId ?? null,
      organizationId: policy.organizationId,
      branchId: policy.branchId ?? null,
      action: "backup_run_failed",
      entityId: `run:${runId}:${code}`,
    });
    throw error instanceof Error ? error : new Error("backup-failed");
  }
}

/**
 * Restore drill (dry-run): fetch + decrypt + verify + scratch-validate.
 * Read-only by construction — no code path here writes to the database.
 */
export async function runRestoreDrill(
  db: any,
  run: { id: number; organizationId: number; branchId: number | null; manifestKey: string; manifestSha256: string },
  actorUserId: number | null,
  env: NodeJS.ProcessEnv = process.env
) {
  const key = requireBackupKey(env);
  const envelope = await backupStorageGet(run.manifestKey, env);
  const envelopeSha256 = sha256Hex(envelope);
  if (envelopeSha256 !== run.manifestSha256) throw new Error("backup-integrity-mismatch");
  const { payload, manifest } = decryptBackupEnvelope(envelope, key);
  if (
    manifest.scope.organizationId !== run.organizationId ||
    (manifest.scope.branchId ?? null) !== (run.branchId ?? null)
  ) {
    throw new Error("backup-scope-mismatch");
  }
  const scratch = scratchValidateBackup(payload);
  await recordBackupAudit(db, {
    userId: actorUserId,
    organizationId: run.organizationId,
    branchId: run.branchId ?? null,
    action: "backup_restore_drill_dry_run",
    entityId: `run:${run.id}:records:${manifest.totalRecords}`,
  });
  return {
    mode: "dry-run" as const,
    liveDatabaseTouched: false as const,
    runId: run.id,
    generatedAt: manifest.generatedAt,
    scope: manifest.scope,
    tables: manifest.tables,
    totalRecords: manifest.totalRecords,
    sizeBytes: envelope.length,
    envelopeSha256,
    scratch,
  };
}

/* ---------------- RBAC ---------------- */

export function isBackupAdmin(appRole: string, membershipRole: string | null | undefined): boolean {
  return appRole === "admin" || membershipRole === "owner" || membershipRole === "org_admin";
}

/* ---------------- cron matching + scheduler decision ---------------- */

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) return null;
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      const range = rangePart.split("-").map(Number);
      if (range.some(value => !Number.isInteger(value))) return null;
      start = range[0];
      end = range.length > 1 ? range[1] : range[0];
    }
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

/** 6-field cron (sec min hour dom mon dow), UTC. Dow 0 and 7 = Sunday. */
export function cronMatches(expression: string, date: Date): boolean {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 6) return false;
  const sets = [
    parseCronField(parts[0], 0, 59),
    parseCronField(parts[1], 0, 59),
    parseCronField(parts[2], 0, 23),
    parseCronField(parts[3], 1, 31),
    parseCronField(parts[4], 1, 12),
    parseCronField(parts[5], 0, 7),
  ];
  if (sets.some(set => set === null)) return false;
  const dow = date.getUTCDay();
  return (
    sets[0]!.has(date.getUTCSeconds()) &&
    sets[1]!.has(date.getUTCMinutes()) &&
    sets[2]!.has(date.getUTCHours()) &&
    sets[3]!.has(date.getUTCDate()) &&
    sets[4]!.has(date.getUTCMonth() + 1) &&
    (sets[5]!.has(dow) || (dow === 0 && sets[5]!.has(7)))
  );
}

/** Most recent minute in (fromExclusive, toInclusive] matching the cron. */
export function cronDueMinute(expression: string, fromExclusive: Date, toInclusive: Date): Date | null {
  const cursor = new Date(toInclusive);
  cursor.setUTCSeconds(0, 0);
  const floor = new Date(fromExclusive);
  floor.setUTCSeconds(0, 0);
  let guard = 0;
  while (cursor > floor && guard < 60 * 24 * 8) {
    if (cronMatches(expression, cursor)) return new Date(cursor);
    cursor.setUTCMinutes(cursor.getUTCMinutes() - 1);
    guard += 1;
  }
  return null;
}

export type SchedulerDecision =
  | { action: "scheduled" | "catch-up"; idempotencyKey: string }
  | null;

/**
 * Decide whether a policy is due. Cron window covers the time since the
 * previous tick; catch-up covers Render Free sleep: if the service was
 * asleep at the scheduled minute, the first wake more than 24h after the
 * last attempt runs one backup (idempotent per 6h bucket, so repeated
 * wakes/failures do not spam runs).
 */
export function decidePolicyRun(input: {
  policy: BackupPolicyRow & { cronExpression: string };
  lastAttemptAt: Date | null;
  windowStart: Date;
  now: Date;
}): SchedulerDecision {
  const due = cronDueMinute(input.policy.cronExpression, input.windowStart, input.now);
  if (due) {
    return {
      action: "scheduled",
      idempotencyKey: `sched:${input.policy.id}:${due.toISOString().slice(0, 16)}`,
    };
  }
  const createdAt = input.policy.createdAt ? new Date(input.policy.createdAt) : null;
  const policyOldEnough = !createdAt || input.now.getTime() - createdAt.getTime() > 10 * 60 * 1000;
  const lastAttempt = input.lastAttemptAt?.getTime() ?? null;
  const stale = lastAttempt === null || input.now.getTime() - lastAttempt > 24 * 60 * 60 * 1000;
  if (policyOldEnough && stale) {
    const bucket = Math.floor(input.now.getTime() / (6 * 60 * 60 * 1000));
    return { action: "catch-up", idempotencyKey: `catchup:${input.policy.id}:${bucket}` };
  }
  return null;
}

export function backupSchedulerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.MEDORA_BACKUP_SCHEDULER ?? "").trim().toLowerCase();
  return raw !== "off" && raw !== "false" && raw !== "0";
}

/**
 * Default-policy bootstrap: once encryption + storage are configured but no
 * active policy exists (the live failure mode: status showed ready, yet
 * policy creation from the UI kept failing and zero policies existed, so no
 * backup could ever run), create the recommended daily Online policy for
 * the first organization/branch, authored by the first platform admin.
 * Idempotent (only when zero active policies), opt out with
 * MEDORA_BACKUP_DEFAULT_POLICY=off. Returns the created policy row or null.
 */
export async function ensureDefaultBackupPolicy(
  db: any,
  env: NodeJS.ProcessEnv = process.env
): Promise<Record<string, unknown> | null> {
  if ((env.MEDORA_BACKUP_DEFAULT_POLICY ?? "").trim().toLowerCase() === "off") return null;
  const existing = await db
    .select({ id: backupPolicies.id })
    .from(backupPolicies)
    .where(eq(backupPolicies.active, 1))
    .limit(1);
  if (existing.length) return null;
  const orgs = await db.select({ id: organizations.id }).from(organizations).orderBy(asc(organizations.id)).limit(1);
  if (!orgs.length) return null;
  const organizationId = Number(orgs[0].id);
  // Org-wide (branchId=null): exports every branch and stays visible in the
  // admin UI regardless of which branch scope is confirmed.
  const branchId = null;
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(asc(users.id))
    .limit(1);
  if (!admins.length) return null;
  const values = {
    organizationId,
    branchId,
    name: "MEDORA daily backup — Online",
    destinationType: "online" as const,
    cronExpression: "0 0 2 * * *",
    retentionDays: 30,
    encryptionMode: "platform_managed" as const,
    createdByUserId: Number(admins[0].id),
  };
  const result = await db.insert(backupPolicies).values(values);
  const policyId = Number(result[0].insertId);
  console.log(
    `[medora-backup] default daily Online policy ${policyId} created for organization ${organizationId} branch ${branchId ?? "all"} (encryption+storage configured, no active policy existed)`
  );
  return { id: policyId, ...values, active: 1, createdAt: new Date() };
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let lastTickAt: Date | null = null;
let tickRunning = false;

/**
 * In-process scheduler (the Manus Forge heartbeat does not exist on
 * Render). Honest limitation: Render Free sleeps when idle, so a tick only
 * happens while the service is awake; the 24h catch-up above plus an
 * external uptime ping are what make daily backups happen in practice.
 */
export function startBackupScheduler(
  getDb: () => Promise<any>,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (schedulerTimer || !backupSchedulerEnabled(env)) return;
  const intervalMinutes = Math.min(
    60,
    Math.max(5, Number(env.MEDORA_BACKUP_SCHEDULER_INTERVAL_MINUTES ?? 15) || 15)
  );
  const tick = async () => {
    if (tickRunning) return;
    tickRunning = true;
    const now = new Date();
    const windowStart = lastTickAt ?? new Date(now.getTime() - intervalMinutes * 60 * 1000);
    lastTickAt = now;
    try {
      const encryption = backupEncryptionStatus(env);
      const storage = backupStorageMode(env);
      if (!encryption.valid || storage === "none") {
        console.log(
          `[medora-backup] scheduler idle: ${encryption.valid ? "backup-storage-not-configured" : encryption.reason} (fail-closed, no plaintext backup)`
        );
        return;
      }
      const db = await getDb();
      if (!db) return;
      await ensureDefaultBackupPolicy(db, env).catch((error: unknown) => {
        console.log(
          `[medora-backup] default policy bootstrap failed: ${error instanceof Error ? error.message.slice(0, 80) : "unknown"}`
        );
        return null;
      });
      const policies = await db
        .select()
        .from(backupPolicies)
        .where(eq(backupPolicies.active, 1))
        .limit(100);
      for (const policy of policies) {
        const lastRuns = await db
          .select({ createdAt: backupRuns.createdAt, startedAt: backupRuns.startedAt })
          .from(backupRuns)
          .where(eq(backupRuns.policyId, policy.id))
          .orderBy(desc(backupRuns.id))
          .limit(1);
        const lastAttemptAt = lastRuns[0]
          ? new Date(lastRuns[0].startedAt ?? lastRuns[0].createdAt)
          : null;
        const decision = decidePolicyRun({ policy, lastAttemptAt, windowStart, now });
        if (!decision) continue;
        try {
          const result = await executeBackupRun(db, policy, {
            idempotencyKey: decision.idempotencyKey,
            trigger: decision.action,
            env,
          });
          console.log(
            `[medora-backup] policy ${policy.id} ${decision.action} run ${result.id} status ${result.status} records ${result.recordCount ?? 0}`
          );
        } catch (error) {
          console.log(
            `[medora-backup] policy ${policy.id} ${decision.action} failed: ${error instanceof Error ? error.message.slice(0, 80) : "backup-failed"}`
          );
        }
      }
    } catch (error) {
      console.log(
        `[medora-backup] scheduler tick failed: ${error instanceof Error ? error.message.slice(0, 80) : "unknown"}`
      );
    } finally {
      tickRunning = false;
    }
  };
  setTimeout(() => void tick(), 30_000).unref?.();
  schedulerTimer = setInterval(() => void tick(), intervalMinutes * 60 * 1000);
  schedulerTimer.unref?.();
}
