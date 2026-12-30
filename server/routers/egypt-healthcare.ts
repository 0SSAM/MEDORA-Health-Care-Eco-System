import { and, count, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { auditLogs, branches, branchJurisdictions, branchUsers, healthcareAdmissions, healthcareAppointments, healthcareBeds, healthcareClinicalOrders, healthcareEncounters, healthcareFacilities, healthcarePatientNameTokens, healthcarePatients, healthcareReferrals, hospitalBillingAccounts, insuranceAppeals, insuranceClaimLines, insuranceClaims, insuranceMembers, insurancePayerContracts, insurancePreauthorizations, insuranceRemittances, gaharReadinessProfiles, gaharCriteria, gaharEvidence, gaharCorrectiveActions, gaharQualityIndicators, jurisdictionProfiles, organizationMemberships } from "../../drizzle/schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { decryptPatientValue, encryptPatientValue as encryptPatientValueOrThrow, isPatientRegistrarRole, patientLookupHash, patientLookupHashes, patientNameBlindIndexTokens, patientSearchTokenHashes, insuranceMemberReferenceHash } from "../domain/patient-registration";
import { matchesPatientSearch, normalizeDigits, normalizeEgyptianMobile, patientSearchTokens, validatePatientRegistration } from "../../shared/patient-registration";
import { canTransitionClaim, EXTERNAL_CLAIM_STATUSES } from "../domain/insurance-claim-policy";
import { canAppealClaim, canTransitionAppeal } from "../domain/compounding-policy";
import { canCreateReferral, canPlaceClinicalOrder, canRecordClinicalResult, canRecordResultForOrderStatus, canViewClinicalResult, canViewResultForOrderStatus, isEncounterOpenForClinicalWork, isResultableOrderType, isValidReferralTargetBranch } from "../domain/clinical-spine-policy";

const facilityType = z.enum(["government_hospital", "private_hospital", "primary_care", "laboratory", "radiology", "rehabilitation"]);
const claimStatus = z.enum(["draft", "ready", "submitted", "received", "under_review", "approved", "partially_approved", "rejected", "appealed", "paid", "reconciled", "cancelled"]);

function encryptPatientValue(value: string) {
  try {
    return encryptPatientValueOrThrow(value);
  } catch {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical encryption key is not configured" });
  }
}

async function assertEgyptScope(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, userId: number, role: string, organizationId: number, jurisdictionId: number, branchId?: number) {
  if (role !== "admin") {
    const membership = await db.select({ id: organizationMemberships.id }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
    if (!membership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Organization access denied" });
    if (branchId !== undefined) {
      const branchMembership = await db.select({ id: branchUsers.id }).from(branchUsers).where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, userId), eq(branchUsers.active, 1))).limit(1);
      if (!branchMembership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Branch access denied" });
    }
  }
  const configured = await db.select({ id: branches.id }).from(branches).innerJoin(branchJurisdictions, eq(branchJurisdictions.branchId, branches.id)).innerJoin(jurisdictionProfiles, eq(jurisdictionProfiles.id, branchJurisdictions.jurisdictionId)).where(and(eq(branches.organizationId, organizationId), eq(branchJurisdictions.jurisdictionId, jurisdictionId), eq(jurisdictionProfiles.countryCode, "EG"), eq(jurisdictionProfiles.active, 1), branchId === undefined ? undefined : eq(branches.id, branchId))).limit(1);
  if (!configured.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Active Egypt jurisdiction and branch configuration is required" });
}

async function assertAppointmentWriter(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, userId: number, role: string, organizationId: number, jurisdictionId: number, branchId: number) {
  await assertEgyptScope(db, userId, role, organizationId, jurisdictionId, branchId);
  if (role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !["org_admin", "clinical_lead", "operations_manager"].includes(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Appointment scheduling permission denied" });
  }
}

async function assertBillingWriter(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, userId: number, role: string, organizationId: number, jurisdictionId: number, branchId: number) {
  await assertEgyptScope(db, userId, role, organizationId, jurisdictionId, branchId);
  if (role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !["org_admin", "operations_manager"].includes(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Internal billing-account permission denied" });
  }
}

/**
 * Patient identity (decrypted name display + registration) is restricted to
 * front-desk/clinical organization roles inside an authorized branch.
 * compliance_officer/auditor deliberately excluded: they review audit logs,
 * they do not need patient names. Global admin keeps the existing bypass.
 */
async function assertPatientRegistrar(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, userId: number, role: string, organizationId: number, jurisdictionId: number, branchId: number) {
  await assertEgyptScope(db, userId, role, organizationId, jurisdictionId, branchId);
  if (role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !isPatientRegistrarRole(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Patient registration permission denied" });
  }
}

async function assertAppointmentReferencesInScope(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, input: { organizationId: number; jurisdictionId: number; branchId: number; patientId: number; facilityId: number }) {
  const [patient, facility] = await Promise.all([
    db.select({ id: healthcarePatients.id }).from(healthcarePatients).where(and(eq(healthcarePatients.id, input.patientId), eq(healthcarePatients.organizationId, input.organizationId), eq(healthcarePatients.jurisdictionId, input.jurisdictionId), eq(healthcarePatients.branchId, input.branchId), eq(healthcarePatients.active, 1))).limit(1),
    db.select({ id: healthcareFacilities.id }).from(healthcareFacilities).where(and(eq(healthcareFacilities.id, input.facilityId), eq(healthcareFacilities.organizationId, input.organizationId), eq(healthcareFacilities.jurisdictionId, input.jurisdictionId), eq(healthcareFacilities.branchId, input.branchId), eq(healthcareFacilities.active, 1))).limit(1),
  ]);
  if (!patient.length || !facility.length) throw new TRPCError({ code: "NOT_FOUND", message: "Patient or facility is not available in the active appointment scope" });
}

async function assertBillingReferencesInScope(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, input: { organizationId: number; jurisdictionId: number; branchId: number; patientId: number; facilityId: number; encounterId?: number }) {
  const [patient, facility] = await Promise.all([
    db.select({ id: healthcarePatients.id }).from(healthcarePatients).where(and(eq(healthcarePatients.id, input.patientId), eq(healthcarePatients.organizationId, input.organizationId), eq(healthcarePatients.jurisdictionId, input.jurisdictionId), eq(healthcarePatients.branchId, input.branchId), eq(healthcarePatients.active, 1))).limit(1),
    db.select({ id: healthcareFacilities.id }).from(healthcareFacilities).where(and(eq(healthcareFacilities.id, input.facilityId), eq(healthcareFacilities.organizationId, input.organizationId), eq(healthcareFacilities.jurisdictionId, input.jurisdictionId), eq(healthcareFacilities.branchId, input.branchId), eq(healthcareFacilities.active, 1))).limit(1),
  ]);
  if (!patient.length || !facility.length) throw new TRPCError({ code: "NOT_FOUND", message: "Patient or facility is not available in the active billing scope" });
  if (input.encounterId === undefined) return;
  const encounter = await db.select({ id: healthcareEncounters.id }).from(healthcareEncounters).where(and(eq(healthcareEncounters.id, input.encounterId), eq(healthcareEncounters.organizationId, input.organizationId), eq(healthcareEncounters.jurisdictionId, input.jurisdictionId), eq(healthcareEncounters.branchId, input.branchId), eq(healthcareEncounters.patientId, input.patientId), eq(healthcareEncounters.facilityId, input.facilityId))).limit(1);
  if (!encounter.length) throw new TRPCError({ code: "NOT_FOUND", message: "Encounter is not available in the active billing scope" });
}

function dbOrThrow(db: Awaited<ReturnType<typeof getDb>>) {
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

type ClinicalDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

async function assertClinicalWriter(db: ClinicalDb, userId: number, role: string, organizationId: number, jurisdictionId: number, branchId: number, allowed: (organizationRole: string | null) => boolean, message: string) {
  await assertEgyptScope(db, userId, role, organizationId, jurisdictionId, branchId);
  if (role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !allowed(membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message });
  }
}

async function assertProviderInBranch(db: ClinicalDb, branchId: number, providerUserId: number) {
  const membership = await db.select({ id: branchUsers.id }).from(branchUsers).where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, providerUserId), eq(branchUsers.active, 1))).limit(1);
  if (!membership.length) throw new TRPCError({ code: "NOT_FOUND", message: "Provider is not available in the active branch scope" });
}

async function loadOpenEncounterInScope(db: ClinicalDb, input: { organizationId: number; jurisdictionId: number; branchId: number; encounterId: number }) {
  const encounter = await db.select({ id: healthcareEncounters.id, patientId: healthcareEncounters.patientId, status: healthcareEncounters.status }).from(healthcareEncounters).where(and(eq(healthcareEncounters.id, input.encounterId), eq(healthcareEncounters.organizationId, input.organizationId), eq(healthcareEncounters.jurisdictionId, input.jurisdictionId), eq(healthcareEncounters.branchId, input.branchId))).limit(1);
  if (!encounter.length) throw new TRPCError({ code: "NOT_FOUND", message: "Encounter is not available in the active scope" });
  if (!isEncounterOpenForClinicalWork(encounter[0].status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical work requires an arrived or in-progress encounter" });
  return encounter[0];
}

type ClinicalAuditWriter = Pick<ClinicalDb, "select" | "insert">;

async function writeClinicalAudit(db: ClinicalAuditWriter, input: { userId: number; organizationId: number; jurisdictionId: number; branchId: number; action: string; entityType: string; entityId: number }) {
  const previous = await db.select({ recordHash: auditLogs.recordHash }).from(auditLogs).where(and(
    eq(auditLogs.organizationId, input.organizationId),
    eq(auditLogs.branchId, input.branchId),
    eq(auditLogs.jurisdictionId, input.jurisdictionId),
  )).orderBy(desc(auditLogs.id)).limit(1);
  const previousHash = previous[0]?.recordHash ?? null;
  const recordHash = hashAuditRecord({
    previousHash,
    eventType: input.action,
    userId: input.userId,
    organizationId: input.organizationId,
    branchId: input.branchId,
    jurisdictionId: input.jurisdictionId,
    requestId: `${input.entityType}:${input.entityId}`,
    createdAt: new Date().toISOString(),
  });
  await db.insert(auditLogs).values({
    userId: input.userId,
    organizationId: input.organizationId,
    branchId: input.branchId,
    jurisdictionId: input.jurisdictionId,
    action: input.action,
    entityType: input.entityType,
    entityId: String(input.entityId),
    previousHash,
    recordHash,
  });
}

type PatientDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * Lazy blind-index backfill (P1): patients registered before migration
 * 0066 have no name tokens. Before a name search, decrypt scoped rows
 * that lack tokens (server-side only, batches of 500) and insert their
 * HMAC tokens. Returns false when the safety cap is hit with rows still
 * unindexed, so the caller can flag the result truncated instead of
 * silently missing older patients.
 */
async function backfillPatientNameTokens(
  db: PatientDb,
  scope: { organizationId: number; jurisdictionId: number; branchId: number },
): Promise<boolean> {
  for (let batch = 0; batch < 100; batch++) {
    const rows = await db
      .select({ id: healthcarePatients.id, fullNameEncrypted: healthcarePatients.fullNameEncrypted })
      .from(healthcarePatients)
      .where(and(
        eq(healthcarePatients.organizationId, scope.organizationId),
        eq(healthcarePatients.jurisdictionId, scope.jurisdictionId),
        eq(healthcarePatients.branchId, scope.branchId),
        eq(healthcarePatients.active, 1),
        sql`NOT EXISTS (SELECT 1 FROM healthcare_patient_name_tokens WHERE healthcare_patient_name_tokens.patientId = ${healthcarePatients.id})`,
      ))
      .limit(500);
    if (!rows.length) return true;
    const values = rows.flatMap(row => {
      const fullName = decryptPatientValue(row.fullNameEncrypted);
      if (!fullName) return [];
      return patientNameBlindIndexTokens(fullName).map(tokenHash => ({
        patientId: row.id,
        organizationId: scope.organizationId,
        branchId: scope.branchId,
        tokenHash,
      }));
    });
    if (values.length) {
      await db.insert(healthcarePatientNameTokens).values(values)
        .onDuplicateKeyUpdate({ set: { patientId: sql`patientId` } });
    }
    if (rows.length < 500) return true;
    // Rows that cannot be decrypted produce no tokens and would be
    // re-selected forever; stop when a full batch yielded nothing.
    if (!values.length) return true;
  }
  return false;
}

/** Candidate patient IDs for one search token: blind-index name match OR MRN substring. */
async function patientCandidateIdsForToken(
  db: PatientDb,
  scope: { organizationId: number; jurisdictionId: number; branchId: number },
  token: string,
): Promise<Set<number>> {
  const hashes = patientSearchTokenHashes(token);
  const ids = new Set<number>();
  if (hashes.length) {
    const rows = await db
      .select({ patientId: healthcarePatientNameTokens.patientId, matches: count() })
      .from(healthcarePatientNameTokens)
      .where(and(
        eq(healthcarePatientNameTokens.organizationId, scope.organizationId),
        eq(healthcarePatientNameTokens.branchId, scope.branchId),
        inArray(healthcarePatientNameTokens.tokenHash, hashes),
      ))
      .groupBy(healthcarePatientNameTokens.patientId);
    for (const row of rows) {
      if (Number(row.matches) >= hashes.length) ids.add(row.patientId);
    }
  }
  const mrnPattern = `%${token.replace(/[\\%_]/g, "\\$&").toUpperCase()}%`;
  const mrnRows = await db
    .select({ id: healthcarePatients.id })
    .from(healthcarePatients)
    .where(and(
      eq(healthcarePatients.organizationId, scope.organizationId),
      eq(healthcarePatients.jurisdictionId, scope.jurisdictionId),
      eq(healthcarePatients.branchId, scope.branchId),
      eq(healthcarePatients.active, 1),
      like(healthcarePatients.localMedicalRecordNumber, mrnPattern),
    ))
    .limit(5000);
  for (const row of mrnRows) ids.add(row.id);
  return ids;
}

type AppointmentAuditWriter = Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "insert">;
type AppointmentAuditAction = "healthcare_appointment_confirmed" | "healthcare_appointment_cancelled" | "healthcare_appointment_no_show" | "healthcare_appointment_checked_in" | "healthcare_appointment_completed";
type HealthcareAuditAction = AppointmentAuditAction | "healthcare_patient_registered" | "healthcare_patients_listed";

async function writeAppointmentStatusAudit(db: AppointmentAuditWriter, input: { userId: number; organizationId: number; jurisdictionId: number; branchId: number; appointmentId: number; action: AppointmentAuditAction }) {
  return writeHealthcareAudit(db, { ...input, entityType: "healthcare_appointment", entityId: String(input.appointmentId), requestId: `healthcare-appointment:${input.appointmentId}` });
}

async function writeHealthcareAudit(db: AppointmentAuditWriter, input: { userId: number; organizationId: number; jurisdictionId: number; branchId: number; action: HealthcareAuditAction; entityType: string; entityId: string; requestId: string }) {
  const previous = await db.select({ recordHash: auditLogs.recordHash }).from(auditLogs).where(and(
    eq(auditLogs.organizationId, input.organizationId),
    eq(auditLogs.branchId, input.branchId),
    eq(auditLogs.jurisdictionId, input.jurisdictionId),
  )).orderBy(desc(auditLogs.id)).limit(1);
  const previousHash = previous[0]?.recordHash ?? null;
  const createdAt = new Date().toISOString();
  const recordHash = hashAuditRecord({
    previousHash,
    eventType: input.action,
    userId: input.userId,
    organizationId: input.organizationId,
    branchId: input.branchId,
    jurisdictionId: input.jurisdictionId,
    requestId: input.requestId,
    createdAt,
  });
  await db.insert(auditLogs).values({
    userId: input.userId,
    organizationId: input.organizationId,
    branchId: input.branchId,
    jurisdictionId: input.jurisdictionId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    previousHash,
    recordHash,
  });
}

export const egyptHealthcareRouter = router({
  facilities: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive().optional(), facilityType: facilityType.optional() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const filters = [eq(healthcareFacilities.organizationId, input.organizationId), eq(healthcareFacilities.jurisdictionId, input.jurisdictionId), input.branchId ? eq(healthcareFacilities.branchId, input.branchId) : undefined, input.facilityType ? eq(healthcareFacilities.facilityType, input.facilityType) : undefined].filter(Boolean) as any[];
    return db.select().from(healthcareFacilities).where(and(...filters)).orderBy(desc(healthcareFacilities.updatedAt)).limit(200);
  }),

  createFacility: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), facilityType, licenseReference: z.string().max(160).optional(), accreditationReference: z.string().max(160).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const inserted = await db.insert(healthcareFacilities).values({ ...input, createdByUserId: ctx.user.id, licensingStatus: "unverified", accreditationStatus: "not_ready" });
    return { facilityId: Number(inserted[0].insertId), externalVerification: "blocked" as const };
  }),

  appointments: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), status: z.enum(["requested", "confirmed", "checked_in", "completed", "cancelled", "no_show"]).optional() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select().from(healthcareAppointments).where(and(eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), input.status ? eq(healthcareAppointments.status, input.status) : undefined)).orderBy(desc(healthcareAppointments.scheduledAt)).limit(200);
  }),

  createAppointment: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), patientId: z.number().int().positive(), facilityId: z.number().int().positive(), clinicianUserId: z.number().int().positive().optional(), specialty: z.string().trim().min(2).max(120), scheduledAt: z.date() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    await assertAppointmentReferencesInScope(db, input);
    if (input.clinicianUserId !== undefined) await assertProviderInBranch(db, input.branchId, input.clinicianUserId);
    const inserted = await db.insert(healthcareAppointments).values({ ...input, status: "requested", createdByUserId: ctx.user.id });
    return { appointmentId: Number(inserted[0].insertId), status: "requested" as const, externalScheduling: "blocked" as const };
  }),

  confirmAppointment: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), appointmentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appointment = await db.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
    if (!appointment.length) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment is not available in the active scope" });
    if (appointment[0].status !== "requested") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a requested internal appointment can be confirmed" });
    const confirmed = await db.transaction(async tx => {
      const updated = await tx.update(healthcareAppointments).set({ status: "confirmed" }).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), eq(healthcareAppointments.status, "requested")));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment confirmation could not be completed" });
      const confirmed = await tx.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
      if (!confirmed.length || confirmed[0].status !== "confirmed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment confirmation could not be completed" });
      await writeAppointmentStatusAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, appointmentId: input.appointmentId, action: "healthcare_appointment_confirmed" });
      return confirmed[0];
    });
    return { appointmentId: confirmed.id, status: "confirmed" as const, externalScheduling: "blocked" as const };
  }),

  cancelAppointment: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), appointmentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appointment = await db.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
    if (!appointment.length) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment is not available in the active scope" });
    if (appointment[0].status !== "requested" && appointment[0].status !== "confirmed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a requested or confirmed internal appointment can be cancelled" });
    const cancelled = await db.transaction(async tx => {
      const updated = await tx.update(healthcareAppointments).set({ status: "cancelled" }).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), or(eq(healthcareAppointments.status, "requested"), eq(healthcareAppointments.status, "confirmed"))));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment cancellation could not be completed" });
      const cancelled = await tx.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
      if (!cancelled.length || cancelled[0].status !== "cancelled") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment cancellation could not be completed" });
      await writeAppointmentStatusAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, appointmentId: input.appointmentId, action: "healthcare_appointment_cancelled" });
      return cancelled[0];
    });
    return { appointmentId: cancelled.id, status: "cancelled" as const, externalScheduling: "blocked" as const };
  }),

  markAppointmentNoShow: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), appointmentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appointment = await db.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
    if (!appointment.length) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment is not available in the active scope" });
    if (appointment[0].status !== "confirmed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a confirmed internal appointment can be marked as no-show" });
    const noShow = await db.transaction(async tx => {
      const updated = await tx.update(healthcareAppointments).set({ status: "no_show" }).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), eq(healthcareAppointments.status, "confirmed")));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment no-show update could not be completed" });
      const noShow = await tx.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
      if (!noShow.length || noShow[0].status !== "no_show") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment no-show update could not be completed" });
      await writeAppointmentStatusAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, appointmentId: input.appointmentId, action: "healthcare_appointment_no_show" });
      return noShow[0];
    });
    return { appointmentId: noShow.id, status: "no_show" as const, externalScheduling: "blocked" as const };
  }),

  checkInAppointment: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), appointmentId: z.number().int().positive(), encounterType: z.enum(["primary_care", "outpatient", "emergency", "inpatient", "day_surgery", "telehealth", "follow_up"]).default("outpatient"), attendingUserId: z.number().int().positive().optional(), chiefComplaint: z.string().trim().min(1).max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appointment = await db.select({ id: healthcareAppointments.id, status: healthcareAppointments.status, patientId: healthcareAppointments.patientId, facilityId: healthcareAppointments.facilityId, clinicianUserId: healthcareAppointments.clinicianUserId }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
    if (!appointment.length) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment is not available in the active scope" });
    if (appointment[0].status !== "confirmed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a confirmed internal appointment can be checked in" });
    const attendingUserId = input.attendingUserId ?? appointment[0].clinicianUserId ?? ctx.user.id;
    if (input.attendingUserId !== undefined) await assertProviderInBranch(db, input.branchId, input.attendingUserId);
    const chiefComplaintEncrypted = input.chiefComplaint ? encryptPatientValue(input.chiefComplaint) : null;
    const checkedIn = await db.transaction(async tx => {
      const updated = await tx.update(healthcareAppointments).set({ status: "checked_in" }).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), eq(healthcareAppointments.status, "confirmed")));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment check-in could not be completed" });
      const inserted = await tx.insert(healthcareEncounters).values({ organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, patientId: appointment[0].patientId, facilityId: appointment[0].facilityId, appointmentId: input.appointmentId, encounterType: input.encounterType, status: "arrived", attendingUserId, chiefComplaintEncrypted, startedAt: new Date(), createdByUserId: ctx.user.id });
      const encounterId = Number(inserted[0].insertId);
      await writeAppointmentStatusAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, appointmentId: input.appointmentId, action: "healthcare_appointment_checked_in" });
      await writeClinicalAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_encounter_created", entityType: "healthcare_encounter", entityId: encounterId });
      return { encounterId };
    });
    return { appointmentId: input.appointmentId, status: "checked_in" as const, encounterId: checkedIn.encounterId, encounterStatus: "arrived" as const, attendingUserId, externalScheduling: "blocked" as const };
  }),

  completeAppointment: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), appointmentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertAppointmentWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appointment = await db.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
    if (!appointment.length) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment is not available in the active scope" });
    if (appointment[0].status !== "checked_in") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a checked-in internal appointment can be completed" });
    const completed = await db.transaction(async tx => {
      const updated = await tx.update(healthcareAppointments).set({ status: "completed" }).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId), eq(healthcareAppointments.status, "checked_in")));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment completion could not be completed" });
      const completed = await tx.select({ id: healthcareAppointments.id, status: healthcareAppointments.status }).from(healthcareAppointments).where(and(eq(healthcareAppointments.id, input.appointmentId), eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId))).limit(1);
      if (!completed.length || completed[0].status !== "completed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Appointment completion could not be completed" });
      await writeAppointmentStatusAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, appointmentId: input.appointmentId, action: "healthcare_appointment_completed" });
      return completed[0];
    });
    return { appointmentId: completed.id, status: "completed" as const, externalScheduling: "blocked" as const };
  }),

  encounters: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), status: z.enum(["scheduled", "arrived", "in_progress", "referred", "admitted", "discharged", "cancelled"]).optional() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: healthcareEncounters.id, patientId: healthcareEncounters.patientId, facilityId: healthcareEncounters.facilityId, appointmentId: healthcareEncounters.appointmentId, encounterType: healthcareEncounters.encounterType, status: healthcareEncounters.status, attendingUserId: healthcareEncounters.attendingUserId, startedAt: healthcareEncounters.startedAt, endedAt: healthcareEncounters.endedAt, createdAt: healthcareEncounters.createdAt }).from(healthcareEncounters).where(and(eq(healthcareEncounters.organizationId, input.organizationId), eq(healthcareEncounters.jurisdictionId, input.jurisdictionId), eq(healthcareEncounters.branchId, input.branchId), input.status ? eq(healthcareEncounters.status, input.status) : undefined)).orderBy(desc(healthcareEncounters.createdAt)).limit(200);
  }),

  claims: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), status: claimStatus.optional() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: insuranceClaims.id, patientId: insuranceClaims.patientId, memberId: insuranceClaims.memberId, claimNumber: insuranceClaims.claimNumber, payerCode: insuranceClaims.payerCode, status: insuranceClaims.status, credentialGate: insuranceClaims.credentialGate, totalAmount: insuranceClaims.totalAmount, approvedAmount: insuranceClaims.approvedAmount, externalReference: insuranceClaims.externalReference, createdAt: insuranceClaims.createdAt, updatedAt: insuranceClaims.updatedAt }).from(insuranceClaims).where(and(eq(insuranceClaims.organizationId, input.organizationId), eq(insuranceClaims.jurisdictionId, input.jurisdictionId), eq(insuranceClaims.branchId, input.branchId), input.status ? eq(insuranceClaims.status, input.status) : undefined)).orderBy(desc(insuranceClaims.updatedAt)).limit(200);
  }),

  claimLines: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), claimId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const claim = (await db.select({ id: insuranceClaims.id }).from(insuranceClaims).where(and(eq(insuranceClaims.id, input.claimId), eq(insuranceClaims.organizationId, input.organizationId), eq(insuranceClaims.jurisdictionId, input.jurisdictionId), eq(insuranceClaims.branchId, input.branchId))).limit(1))[0];
    if (!claim) throw new TRPCError({ code: "NOT_FOUND", message: "Insurance claim not found in scope" });
    return db.select({ id: insuranceClaimLines.id, claimId: insuranceClaimLines.claimId, serviceCode: insuranceClaimLines.serviceCode, description: insuranceClaimLines.description, quantity: insuranceClaimLines.quantity, requestedAmount: insuranceClaimLines.requestedAmount, approvedAmount: insuranceClaimLines.approvedAmount, adjudicationStatus: insuranceClaimLines.adjudicationStatus }).from(insuranceClaimLines).where(eq(insuranceClaimLines.claimId, input.claimId)).orderBy(insuranceClaimLines.id).limit(500);
  }),

  createClaim: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), patientId: z.number().int().positive(), memberId: z.number().int().positive().optional(), encounterId: z.number().int().positive().optional(), payerCode: z.string().regex(/^[A-Z0-9._-]{2,80}$/i), claimNumber: z.string().min(3).max(120), idempotencyKey: z.string().min(8).max(180), totalAmount: z.string().regex(/^\d+(\.\d{1,2})?$/) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const existing = await db.select({ id: insuranceClaims.id }).from(insuranceClaims).where(eq(insuranceClaims.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing.length) return { claimId: existing[0].id, reused: true, externalSubmission: "blocked" as const };
    const inserted = await db.insert(insuranceClaims).values({ ...input, credentialGate: "not_configured", status: "draft", createdByUserId: ctx.user.id });
    return { claimId: Number(inserted[0].insertId), reused: false, externalSubmission: "blocked" as const };
  }),

  /**
   * Scoped patient registry list/search. Decrypted fullName is produced
   * server-side only, after assertPatientRegistrar (org role + branch
   * membership + Egypt jurisdiction); ciphertext/hash columns are never
   * returned. Name search uses the HMAC blind index (migration 0066) so
   * it covers the whole branch, not just the latest 1000 patients;
   * candidates are decrypt-verified. Exact national ID / Egyptian mobile
   * search uses the keyed lookup hash. `truncated` is true when more
   * verified matches exist than `limit`, or the legacy backfill cap was
   * hit. Every list/search is audit-logged (count only, never the term).
   */
  patients: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), search: z.string().trim().max(120).optional(), limit: z.number().int().min(1).max(200).default(200) })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertPatientRegistrar(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const scope = and(eq(healthcarePatients.organizationId, input.organizationId), eq(healthcarePatients.jurisdictionId, input.jurisdictionId), eq(healthcarePatients.branchId, input.branchId), eq(healthcarePatients.active, 1));
    const search = input.search?.trim() ?? "";
    const digits = normalizeDigits(search).replace(/[\s-]/g, "");
    const mobile = search ? normalizeEgyptianMobile(search) : null;
    const hashFilter = /^\d{14}$/.test(digits)
      ? inArray(healthcarePatients.nationalIdHash, patientLookupHashes("nationalId", digits))
      : mobile ? inArray(healthcarePatients.phoneHash, patientLookupHashes("phone", mobile)) : undefined;
    let truncated = false;
    let candidateIds: number[] | undefined;
    if (search && !hashFilter) {
      const backfillComplete = await backfillPatientNameTokens(db, input);
      if (!backfillComplete) truncated = true;
      let intersection: Set<number> | undefined;
      for (const token of patientSearchTokens(search)) {
        const ids = await patientCandidateIdsForToken(db, input, token);
        intersection = intersection === undefined
          ? ids
          : new Set([...intersection].filter(id => ids.has(id)));
        if (!intersection.size) break;
      }
      candidateIds = [...(intersection ?? new Set<number>())];
    }
    // Fetch one extra verified row so `truncated` reflects the limit.
    const fetchLimit = candidateIds === undefined ? input.limit + 1 : Math.min(candidateIds.length, 5000);
    if (candidateIds !== undefined && candidateIds.length > fetchLimit) truncated = true;
    const rows = candidateIds !== undefined && candidateIds.length === 0
      ? []
      : await db.select({ id: healthcarePatients.id, branchId: healthcarePatients.branchId, localMedicalRecordNumber: healthcarePatients.localMedicalRecordNumber, fullNameEncrypted: healthcarePatients.fullNameEncrypted, sex: healthcarePatients.sex, consentStatus: healthcarePatients.consentStatus, active: healthcarePatients.active, createdAt: healthcarePatients.createdAt }).from(healthcarePatients).where(and(scope, hashFilter, candidateIds === undefined ? undefined : inArray(healthcarePatients.id, candidateIds.slice(0, fetchLimit)))).orderBy(desc(healthcarePatients.updatedAt)).limit(fetchLimit);
    const verified = rows
      .map(row => ({ id: row.id, branchId: row.branchId, localMedicalRecordNumber: row.localMedicalRecordNumber, fullName: decryptPatientValue(row.fullNameEncrypted), sex: row.sex, consentStatus: row.consentStatus, active: row.active, createdAt: row.createdAt }))
      .filter(patient => !search || hashFilter || matchesPatientSearch(patient.fullName, patient.localMedicalRecordNumber, search));
    if (verified.length > input.limit) truncated = true;
    const patients = verified.slice(0, input.limit);
    await writeHealthcareAudit(db, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_patients_listed", entityType: "healthcare_patient", entityId: `count:${patients.length}`, requestId: `healthcare-patients-listed:${ctx.user.id}:${Date.now()}` });
    return { patients, truncated, limit: input.limit };
  }),
  createPatient: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), localMedicalRecordNumber: z.string().max(80), fullName: z.string().max(200), dateOfBirth: z.string().max(40).optional(), sex: z.enum(["female", "male", "intersex", "unknown"]).default("unknown"), nationalId: z.string().max(40).optional(), phone: z.string().max(40).optional(), consentStatus: z.enum(["pending", "granted"]).default("pending") })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertPatientRegistrar(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const validation = validatePatientRegistration(input);
    if (!validation.ok) {
      const code = Object.values(validation.errors)[0];
      throw new TRPCError({ code: "BAD_REQUEST", message: `patient_registration_invalid:${code}` });
    }
    const value = validation.value;
    const duplicateMrn = await db.select({ id: healthcarePatients.id }).from(healthcarePatients).where(and(eq(healthcarePatients.organizationId, input.organizationId), eq(healthcarePatients.branchId, input.branchId), eq(healthcarePatients.localMedicalRecordNumber, value.localMedicalRecordNumber))).limit(1);
    if (duplicateMrn.length) throw new TRPCError({ code: "CONFLICT", message: "medical_record_number_exists" });
    if (value.nationalId) {
      const duplicateNationalId = await db.select({ id: healthcarePatients.id }).from(healthcarePatients).where(and(eq(healthcarePatients.organizationId, input.organizationId), inArray(healthcarePatients.nationalIdHash, patientLookupHashes("nationalId", value.nationalId)))).limit(1);
      if (duplicateNationalId.length) throw new TRPCError({ code: "CONFLICT", message: "national_id_already_registered" });
    }
    try {
      const patientId = await db.transaction(async tx => {
        const inserted = await tx.insert(healthcarePatients).values({ organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, localMedicalRecordNumber: value.localMedicalRecordNumber, fullNameEncrypted: encryptPatientValue(value.fullName), dateOfBirthEncrypted: value.dateOfBirth ? encryptPatientValue(value.dateOfBirth) : null, sex: value.sex, consentStatus: value.consentStatus, nationalIdHash: value.nationalId ? patientLookupHash("nationalId", value.nationalId) : null, phoneHash: value.phone ? patientLookupHash("phone", value.phone) : null, createdByUserId: ctx.user.id });
        const id = Number(inserted[0].insertId);
        const nameTokens = patientNameBlindIndexTokens(value.fullName);
        if (nameTokens.length) {
          await tx.insert(healthcarePatientNameTokens).values(nameTokens.map(tokenHash => ({ patientId: id, organizationId: input.organizationId, branchId: input.branchId, tokenHash })));
        }
        await writeHealthcareAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_patient_registered", entityType: "healthcare_patient", entityId: String(id), requestId: `healthcare-patient:${id}` });
        return id;
      });
      return { patientId, localMedicalRecordNumber: value.localMedicalRecordNumber, fullName: value.fullName, sensitiveFields: "encrypted" as const };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "medical_record_number_exists" });
      throw error;
    }
  }),

  /** Explicit admin/registrar trigger for the lazy patient name blind
   * index backfill (migration 0066), so a branch can be fully indexed
   * on demand instead of only during searches. Idempotent. */
  backfillPatientNameIndex: protectedProcedure.input(z.object({
    organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertPatientRegistrar(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const complete = await backfillPatientNameTokens(db, input);
    await writeClinicalAudit(db, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_patient_name_index_backfilled", entityType: "healthcare_patient", entityId: 0 });
    return { complete };
  }),

  referrals: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: healthcareReferrals.id, patientId: healthcareReferrals.patientId, encounterId: healthcareReferrals.encounterId, fromBranchId: healthcareReferrals.fromBranchId, toBranchId: healthcareReferrals.toBranchId, specialty: healthcareReferrals.specialty, status: healthcareReferrals.status, createdAt: healthcareReferrals.createdAt, updatedAt: healthcareReferrals.updatedAt }).from(healthcareReferrals).where(and(eq(healthcareReferrals.organizationId, input.organizationId), eq(healthcareReferrals.jurisdictionId, input.jurisdictionId), eq(healthcareReferrals.fromBranchId, input.branchId))).orderBy(desc(healthcareReferrals.updatedAt)).limit(200);
  }),

  members: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId);
    return db.select({ id: insuranceMembers.id, patientId: insuranceMembers.patientId, payerCode: insuranceMembers.payerCode, eligibilityStatus: insuranceMembers.eligibilityStatus, sourceStatus: insuranceMembers.sourceStatus, lastVerifiedAt: insuranceMembers.lastVerifiedAt, createdAt: insuranceMembers.createdAt }).from(insuranceMembers).where(and(eq(insuranceMembers.organizationId, input.organizationId), eq(insuranceMembers.jurisdictionId, input.jurisdictionId))).orderBy(desc(insuranceMembers.updatedAt)).limit(200);
  }),


  /** Insurance members CRUD (internal record; eligibility is not verified
   * with any payer — sourceStatus stays internal, external NOT_CONFIGURED).
   * The member reference itself is never stored: only a keyed HMAC hash. */
  createMember: protectedProcedure.input(z.object({
    organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(),
    patientId: z.number().int().positive(), payerCode: z.string().regex(/^[A-Z0-9._-]{2,80}$/i),
    memberReference: z.string().trim().min(2).max(120),
    eligibilityStatus: z.enum(["unknown", "pending", "active", "inactive", "expired", "blocked"]).default("unknown"),
    coverageStart: z.date().optional(), coverageEnd: z.date().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    if (input.coverageStart && input.coverageEnd && input.coverageEnd <= input.coverageStart) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Coverage end must be after coverage start" });
    }
    const patient = (await db.select({ id: healthcarePatients.id }).from(healthcarePatients)
      .where(and(eq(healthcarePatients.id, input.patientId), eq(healthcarePatients.organizationId, input.organizationId), eq(healthcarePatients.jurisdictionId, input.jurisdictionId))).limit(1))[0];
    if (!patient) throw new TRPCError({ code: "NOT_FOUND", message: "Patient is not available in the active scope" });
    const payerCode = input.payerCode.toUpperCase();
    let memberReferenceHash: string;
    try { memberReferenceHash = insuranceMemberReferenceHash(payerCode, input.memberReference); }
    catch { throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical encryption key is not configured" }); }
    try {
      const inserted = await db.insert(insuranceMembers).values({
        organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, patientId: input.patientId,
        payerCode, memberReferenceHash, eligibilityStatus: input.eligibilityStatus,
        coverageStart: input.coverageStart, coverageEnd: input.coverageEnd,
        sourceStatus: "internal", createdByUserId: ctx.user.id,
      });
      return { memberId: Number(inserted[0].insertId), externalEligibility: "NOT_CONFIGURED" as const };
    } catch (error) {
      const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "This member reference already exists for the payer" });
      throw error;
    }
  }),

  updateMember: protectedProcedure.input(z.object({
    organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(),
    memberId: z.number().int().positive(),
    eligibilityStatus: z.enum(["unknown", "pending", "active", "inactive", "expired", "blocked"]).optional(),
    coverageStart: z.date().nullable().optional(), coverageEnd: z.date().nullable().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const member = (await db.select().from(insuranceMembers)
      .where(and(eq(insuranceMembers.id, input.memberId), eq(insuranceMembers.organizationId, input.organizationId), eq(insuranceMembers.jurisdictionId, input.jurisdictionId))).limit(1))[0];
    if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Insurance member not found in scope" });
    const coverageStart = input.coverageStart === undefined ? member.coverageStart : input.coverageStart;
    const coverageEnd = input.coverageEnd === undefined ? member.coverageEnd : input.coverageEnd;
    if (coverageStart && coverageEnd && new Date(coverageEnd) <= new Date(coverageStart)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Coverage end must be after coverage start" });
    }
    await db.update(insuranceMembers).set({
      ...(input.eligibilityStatus ? { eligibilityStatus: input.eligibilityStatus } : {}),
      coverageStart, coverageEnd,
    }).where(and(eq(insuranceMembers.id, member.id), eq(insuranceMembers.organizationId, input.organizationId)));
    return { memberId: member.id, externalEligibility: "NOT_CONFIGURED" as const };
  }),

  /** Deactivate = eligibility blocked + coverage ended now; row is kept
   * because claims reference it (no hard delete of insurance history). */
  deactivateMember: protectedProcedure.input(z.object({
    organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(),
    memberId: z.number().int().positive(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const member = (await db.select({ id: insuranceMembers.id }).from(insuranceMembers)
      .where(and(eq(insuranceMembers.id, input.memberId), eq(insuranceMembers.organizationId, input.organizationId), eq(insuranceMembers.jurisdictionId, input.jurisdictionId))).limit(1))[0];
    if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Insurance member not found in scope" });
    await db.update(insuranceMembers).set({ eligibilityStatus: "blocked", coverageEnd: new Date() })
      .where(and(eq(insuranceMembers.id, member.id), eq(insuranceMembers.organizationId, input.organizationId)));
    return { memberId: member.id, eligibilityStatus: "blocked" as const };
  }),

  createBed: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), facilityId: z.number().int().positive(), wardCode: z.string().min(1).max(80), bedCode: z.string().min(1).max(80) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const inserted = await db.insert(healthcareBeds).values({ ...input, status: "available" });
    return { bedId: Number(inserted[0].insertId) };
  }),

  createAdmission: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), patientId: z.number().int().positive(), encounterId: z.number().int().positive(), bedId: z.number().int().positive().optional(), admissionType: z.enum(["planned", "emergency", "observation", "transfer"]) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const inserted = await db.insert(healthcareAdmissions).values({ ...input, status: "requested", createdByUserId: ctx.user.id });
    return { admissionId: Number(inserted[0].insertId), externalAdmission: "blocked" as const };
  }),

  createClinicalOrder: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), patientId: z.number().int().positive().optional(), encounterId: z.number().int().positive(), orderType: z.enum(["lab", "radiology", "medication", "procedure", "referral"]), serviceCode: z.string().trim().min(1).max(120) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertClinicalWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId, canPlaceClinicalOrder, "Clinical ordering permission denied");
    const encounter = await loadOpenEncounterInScope(db, input);
    if (input.patientId !== undefined && input.patientId !== encounter.patientId) throw new TRPCError({ code: "NOT_FOUND", message: "Patient does not match the encounter in the active scope" });
    const orderId = await db.transaction(async tx => {
      const inserted = await tx.insert(healthcareClinicalOrders).values({ organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, patientId: encounter.patientId, encounterId: input.encounterId, orderType: input.orderType, serviceCode: input.serviceCode, status: "requested", orderedByUserId: ctx.user.id });
      const insertedId = Number(inserted[0].insertId);
      await writeClinicalAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_clinical_order_created", entityType: "healthcare_clinical_order", entityId: insertedId });
      return insertedId;
    });
    return { orderId, patientId: encounter.patientId, status: "requested" as const, externalOrder: "blocked" as const };
  }),

  recordClinicalOrderResult: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), orderId: z.number().int().positive(), result: z.string().trim().min(1).max(10000) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertClinicalWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId, canRecordClinicalResult, "Clinical result permission denied");
    const order = await db.select({ id: healthcareClinicalOrders.id, orderType: healthcareClinicalOrders.orderType, status: healthcareClinicalOrders.status }).from(healthcareClinicalOrders).where(and(eq(healthcareClinicalOrders.id, input.orderId), eq(healthcareClinicalOrders.organizationId, input.organizationId), eq(healthcareClinicalOrders.jurisdictionId, input.jurisdictionId), eq(healthcareClinicalOrders.branchId, input.branchId))).limit(1);
    if (!order.length) throw new TRPCError({ code: "NOT_FOUND", message: "Clinical order is not available in the active scope" });
    if (!isResultableOrderType(order[0].orderType)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only lab and radiology orders accept result entry" });
    if (!canRecordResultForOrderStatus(order[0].status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an outstanding clinical order can be resulted" });
    const resultEncrypted = encryptPatientValue(input.result);
    await db.transaction(async tx => {
      const updated = await tx.update(healthcareClinicalOrders).set({ status: "resulted", resultEncrypted, resultedByUserId: ctx.user.id, resultedAt: new Date() }).where(and(eq(healthcareClinicalOrders.id, input.orderId), eq(healthcareClinicalOrders.organizationId, input.organizationId), eq(healthcareClinicalOrders.jurisdictionId, input.jurisdictionId), eq(healthcareClinicalOrders.branchId, input.branchId), or(eq(healthcareClinicalOrders.status, "requested"), eq(healthcareClinicalOrders.status, "scheduled"), eq(healthcareClinicalOrders.status, "in_progress"))));
      if (updated[0].affectedRows !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical result could not be recorded" });
      await writeClinicalAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_clinical_order_resulted", entityType: "healthcare_clinical_order", entityId: input.orderId });
    });
    return { orderId: input.orderId, status: "resulted" as const, resultedByUserId: ctx.user.id, externalOrder: "blocked" as const };
  }),

  createReferral: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), encounterId: z.number().int().positive(), toBranchId: z.number().int().positive().optional(), specialty: z.string().trim().min(2).max(120), reason: z.string().trim().min(1).max(5000).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertClinicalWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId, canCreateReferral, "Referral permission denied");
    if (!isValidReferralTargetBranch(input.branchId, input.toBranchId)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Referral target branch must differ from the originating branch" });
    const encounter = await loadOpenEncounterInScope(db, input);
    if (input.toBranchId !== undefined) {
      const target = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, input.toBranchId), eq(branches.organizationId, input.organizationId), eq(branches.active, 1))).limit(1);
      if (!target.length) throw new TRPCError({ code: "NOT_FOUND", message: "Referral target branch is not available in the active organization scope" });
    }
    const reasonEncrypted = input.reason ? encryptPatientValue(input.reason) : null;
    const referralId = await db.transaction(async tx => {
      const inserted = await tx.insert(healthcareReferrals).values({ organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, fromBranchId: input.branchId, toBranchId: input.toBranchId ?? null, patientId: encounter.patientId, encounterId: input.encounterId, specialty: input.specialty, reasonEncrypted, status: "requested", createdByUserId: ctx.user.id });
      const insertedId = Number(inserted[0].insertId);
      await writeClinicalAudit(tx, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_referral_created", entityType: "healthcare_referral", entityId: insertedId });
      return insertedId;
    });
    return { referralId, patientId: encounter.patientId, status: "requested" as const, externalReferral: "blocked" as const };
  }),

  createPayerContract: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), payerCode: z.string().min(2).max(80), contractReference: z.string().min(2).max(120) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId);
    const inserted = await db.insert(insurancePayerContracts).values({ ...input, status: "draft", credentialGate: "not_configured", createdByUserId: ctx.user.id });
    return { contractId: Number(inserted[0].insertId), externalContract: "blocked" as const };
  }),

  createPreauthorization: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), patientId: z.number().int().positive(), encounterId: z.number().int().positive().optional(), payerCode: z.string().min(2).max(80), requestNumber: z.string().min(2).max(120), idempotencyKey: z.string().min(8).max(180), requestedAmount: z.string().regex(/^\d+(\.\d{1,2})?$/) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const existing = await db.select({ id: insurancePreauthorizations.id }).from(insurancePreauthorizations).where(eq(insurancePreauthorizations.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing.length) return { preauthorizationId: existing[0].id, reused: true, externalSubmission: "blocked" as const };
    const inserted = await db.insert(insurancePreauthorizations).values({ ...input, status: "draft", credentialGate: "not_configured", createdByUserId: ctx.user.id });
    return { preauthorizationId: Number(inserted[0].insertId), reused: false, externalSubmission: "blocked" as const };
  }),

  createRemittance: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), payerCode: z.string().min(2).max(80), remittanceReference: z.string().min(2).max(120), amount: z.string().regex(/^\d+(\.\d{1,2})?$/) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const inserted = await db.insert(insuranceRemittances).values({ ...input, status: "draft", credentialGate: "not_configured", createdByUserId: ctx.user.id });
    return { remittanceId: Number(inserted[0].insertId), externalSubmission: "blocked" as const };
  }),

  createAppeal: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), claimId: z.number().int().positive(), reason: z.string().min(3).max(5000) })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const claim = (await db.select({ id: insuranceClaims.id, status: insuranceClaims.status }).from(insuranceClaims)
      .where(and(eq(insuranceClaims.id, input.claimId), eq(insuranceClaims.organizationId, input.organizationId), eq(insuranceClaims.jurisdictionId, input.jurisdictionId), eq(insuranceClaims.branchId, input.branchId))).limit(1))[0];
    if (!claim) throw new TRPCError({ code: "NOT_FOUND", message: "Insurance claim not found in scope" });
    if (!canAppealClaim(claim.status)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Claim in status ${claim.status} cannot be appealed; only rejected/partially_approved/approved claims can` });
    }
    const appealId = await db.transaction(async tx => {
      const inserted = await tx.insert(insuranceAppeals).values({ organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, claimId: input.claimId, reasonEncrypted: encryptPatientValue(input.reason), status: "draft", credentialGate: "not_configured", createdByUserId: ctx.user.id });
      // Wired to the claims system of record: the claim itself moves to
      // "appealed" (allowed from rejected/partially_approved/approved).
      await tx.update(insuranceClaims).set({ status: "appealed" })
        .where(and(eq(insuranceClaims.id, claim.id), eq(insuranceClaims.status, claim.status)));
      return Number(inserted[0].insertId);
    });
    return { appealId, claimStatus: "appealed" as const, externalSubmission: "NOT_CONFIGURED" as const };
  }),

  /** Internal appeal workflow. "submitted" = submitted for internal
   * review only; nothing is sent to a payer (NOT_CONFIGURED). Accepting
   * an appeal returns the claim to under_review for re-adjudication. */
  transitionAppeal: protectedProcedure.input(z.object({
    organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(),
    appealId: z.number().int().positive(),
    toStatus: z.enum(["submitted", "under_review", "accepted", "rejected", "withdrawn"]),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const appeal = (await db.select().from(insuranceAppeals)
      .where(and(eq(insuranceAppeals.id, input.appealId), eq(insuranceAppeals.organizationId, input.organizationId), eq(insuranceAppeals.jurisdictionId, input.jurisdictionId), eq(insuranceAppeals.branchId, input.branchId))).limit(1))[0];
    if (!appeal) throw new TRPCError({ code: "NOT_FOUND", message: "Appeal not found in scope" });
    if (!canTransitionAppeal(appeal.status, input.toStatus)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Appeal cannot move from ${appeal.status} to ${input.toStatus}` });
    }
    await db.transaction(async tx => {
      await tx.update(insuranceAppeals).set({ status: input.toStatus })
        .where(and(eq(insuranceAppeals.id, appeal.id), eq(insuranceAppeals.status, appeal.status)));
      if (input.toStatus === "accepted") {
        await tx.update(insuranceClaims).set({ status: "under_review" })
          .where(and(eq(insuranceClaims.id, appeal.claimId), eq(insuranceClaims.status, "appealed")));
      }
    });
    return { appealId: appeal.id, status: input.toStatus, externalSubmission: "NOT_CONFIGURED" as const };
  }),

  beds: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select().from(healthcareBeds).where(and(eq(healthcareBeds.organizationId, input.organizationId), eq(healthcareBeds.jurisdictionId, input.jurisdictionId), eq(healthcareBeds.branchId, input.branchId))).orderBy(healthcareBeds.wardCode, healthcareBeds.bedCode).limit(500);
  }),

  admissions: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select().from(healthcareAdmissions).where(and(eq(healthcareAdmissions.organizationId, input.organizationId), eq(healthcareAdmissions.jurisdictionId, input.jurisdictionId), eq(healthcareAdmissions.branchId, input.branchId))).orderBy(desc(healthcareAdmissions.updatedAt)).limit(200);
  }),

  clinicalOrders: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), encounterId: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: healthcareClinicalOrders.id, patientId: healthcareClinicalOrders.patientId, encounterId: healthcareClinicalOrders.encounterId, orderType: healthcareClinicalOrders.orderType, serviceCode: healthcareClinicalOrders.serviceCode, status: healthcareClinicalOrders.status, orderedByUserId: healthcareClinicalOrders.orderedByUserId, resultedByUserId: healthcareClinicalOrders.resultedByUserId, resultedAt: healthcareClinicalOrders.resultedAt, createdAt: healthcareClinicalOrders.createdAt }).from(healthcareClinicalOrders).where(and(eq(healthcareClinicalOrders.organizationId, input.organizationId), eq(healthcareClinicalOrders.jurisdictionId, input.jurisdictionId), eq(healthcareClinicalOrders.branchId, input.branchId), input.encounterId ? eq(healthcareClinicalOrders.encounterId, input.encounterId) : undefined)).orderBy(desc(healthcareClinicalOrders.updatedAt)).limit(200);
  }),

  /**
   * Decrypted lab/radiology result for one resulted order. The clinicalOrders
   * list never returns the encrypted result; this scoped, role-gated query is
   * the only read path, and every successful view is audit-logged.
   */
  clinicalOrderResult: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), orderId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertClinicalWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId, canViewClinicalResult, "Clinical result view permission denied");
    const order = await db.select({ id: healthcareClinicalOrders.id, orderType: healthcareClinicalOrders.orderType, serviceCode: healthcareClinicalOrders.serviceCode, status: healthcareClinicalOrders.status, resultEncrypted: healthcareClinicalOrders.resultEncrypted, resultedAt: healthcareClinicalOrders.resultedAt, resultedByUserId: healthcareClinicalOrders.resultedByUserId }).from(healthcareClinicalOrders).where(and(eq(healthcareClinicalOrders.id, input.orderId), eq(healthcareClinicalOrders.organizationId, input.organizationId), eq(healthcareClinicalOrders.jurisdictionId, input.jurisdictionId), eq(healthcareClinicalOrders.branchId, input.branchId))).limit(1);
    if (!order.length) throw new TRPCError({ code: "NOT_FOUND", message: "Clinical order is not available in the active scope" });
    if (!isResultableOrderType(order[0].orderType)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only lab and radiology orders have viewable results" });
    if (!canViewResultForOrderStatus(order[0].status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical result is not available until the order is resulted" });
    if (!order[0].resultEncrypted) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical result is unavailable" });
    const result = decryptPatientValue(order[0].resultEncrypted);
    if (result === null) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical result is unavailable" });
    await writeClinicalAudit(db, { userId: ctx.user.id, organizationId: input.organizationId, jurisdictionId: input.jurisdictionId, branchId: input.branchId, action: "healthcare_clinical_order_result_viewed", entityType: "healthcare_clinical_order", entityId: input.orderId });
    return { orderId: order[0].id, orderType: order[0].orderType, serviceCode: order[0].serviceCode, status: order[0].status, result, resultedAt: order[0].resultedAt, resultedByUserId: order[0].resultedByUserId };
  }),

  payerContracts: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId);
    return db.select({ id: insurancePayerContracts.id, payerCode: insurancePayerContracts.payerCode, contractReference: insurancePayerContracts.contractReference, status: insurancePayerContracts.status, credentialGate: insurancePayerContracts.credentialGate, effectiveFrom: insurancePayerContracts.effectiveFrom, effectiveTo: insurancePayerContracts.effectiveTo }).from(insurancePayerContracts).where(and(eq(insurancePayerContracts.organizationId, input.organizationId), eq(insurancePayerContracts.jurisdictionId, input.jurisdictionId))).orderBy(desc(insurancePayerContracts.updatedAt)).limit(200);
  }),

  preauthorizations: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: insurancePreauthorizations.id, patientId: insurancePreauthorizations.patientId, payerCode: insurancePreauthorizations.payerCode, requestNumber: insurancePreauthorizations.requestNumber, status: insurancePreauthorizations.status, credentialGate: insurancePreauthorizations.credentialGate, requestedAmount: insurancePreauthorizations.requestedAmount, approvedAmount: insurancePreauthorizations.approvedAmount }).from(insurancePreauthorizations).where(and(eq(insurancePreauthorizations.organizationId, input.organizationId), eq(insurancePreauthorizations.jurisdictionId, input.jurisdictionId), eq(insurancePreauthorizations.branchId, input.branchId))).orderBy(desc(insurancePreauthorizations.updatedAt)).limit(200);
  }),

  remittances: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: insuranceRemittances.id, payerCode: insuranceRemittances.payerCode, remittanceReference: insuranceRemittances.remittanceReference, status: insuranceRemittances.status, credentialGate: insuranceRemittances.credentialGate, amount: insuranceRemittances.amount }).from(insuranceRemittances).where(and(eq(insuranceRemittances.organizationId, input.organizationId), eq(insuranceRemittances.jurisdictionId, input.jurisdictionId), eq(insuranceRemittances.branchId, input.branchId))).orderBy(desc(insuranceRemittances.updatedAt)).limit(200);
  }),

  appeals: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: insuranceAppeals.id, claimId: insuranceAppeals.claimId, status: insuranceAppeals.status, credentialGate: insuranceAppeals.credentialGate, externalReference: insuranceAppeals.externalReference, createdAt: insuranceAppeals.createdAt }).from(insuranceAppeals).where(and(eq(insuranceAppeals.organizationId, input.organizationId), eq(insuranceAppeals.jurisdictionId, input.jurisdictionId), eq(insuranceAppeals.branchId, input.branchId))).orderBy(desc(insuranceAppeals.updatedAt)).limit(200);
  }),

  billingAccounts: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select({ id: hospitalBillingAccounts.id, facilityId: hospitalBillingAccounts.facilityId, patientId: hospitalBillingAccounts.patientId, encounterId: hospitalBillingAccounts.encounterId, payerType: hospitalBillingAccounts.payerType, packageCode: hospitalBillingAccounts.packageCode, status: hospitalBillingAccounts.status, approvalStatus: hospitalBillingAccounts.approvalStatus, depositAmount: hospitalBillingAccounts.depositAmount, billedAmount: hospitalBillingAccounts.billedAmount, paidAmount: hospitalBillingAccounts.paidAmount, externalInvoiceGate: hospitalBillingAccounts.externalInvoiceGate }).from(hospitalBillingAccounts).where(and(eq(hospitalBillingAccounts.organizationId, input.organizationId), eq(hospitalBillingAccounts.jurisdictionId, input.jurisdictionId), eq(hospitalBillingAccounts.branchId, input.branchId))).orderBy(desc(hospitalBillingAccounts.updatedAt)).limit(200);
  }),

  clinicOperationsSummary: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const scopedAppointments = and(eq(healthcareAppointments.organizationId, input.organizationId), eq(healthcareAppointments.jurisdictionId, input.jurisdictionId), eq(healthcareAppointments.branchId, input.branchId));
    const scopedBillingAccounts = and(eq(hospitalBillingAccounts.organizationId, input.organizationId), eq(hospitalBillingAccounts.jurisdictionId, input.jurisdictionId), eq(hospitalBillingAccounts.branchId, input.branchId));
    const [appointments, requestedAppointments, confirmedAppointments, cancelledAppointments, noShowAppointments, checkedInAppointments, completedAppointments, billingAccounts, pendingBillingAccounts] = await Promise.all([
      db.select({ total: count() }).from(healthcareAppointments).where(scopedAppointments),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "requested"))),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "confirmed"))),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "cancelled"))),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "no_show"))),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "checked_in"))),
      db.select({ total: count() }).from(healthcareAppointments).where(and(scopedAppointments, eq(healthcareAppointments.status, "completed"))),
      db.select({ total: count() }).from(hospitalBillingAccounts).where(scopedBillingAccounts),
      db.select({ total: count() }).from(hospitalBillingAccounts).where(and(scopedBillingAccounts, eq(hospitalBillingAccounts.approvalStatus, "pending"))),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      appointments: {
        total: Number(appointments[0]?.total ?? 0),
        requested: Number(requestedAppointments[0]?.total ?? 0),
        confirmed: Number(confirmedAppointments[0]?.total ?? 0),
        cancelled: Number(cancelledAppointments[0]?.total ?? 0),
        noShow: Number(noShowAppointments[0]?.total ?? 0),
        checkedIn: Number(checkedInAppointments[0]?.total ?? 0),
        completed: Number(completedAppointments[0]?.total ?? 0),
      },
      billingAccounts: { total: Number(billingAccounts[0]?.total ?? 0), pendingApproval: Number(pendingBillingAccounts[0]?.total ?? 0) },
      externalOperations: "blocked" as const,
    };
  }),

  createBillingAccount: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), facilityId: z.number().int().positive(), patientId: z.number().int().positive(), encounterId: z.number().int().positive().optional(), payerType: z.enum(["self_pay", "insurance", "government", "employer"]), packageCode: z.string().max(120).optional(), depositAmount: z.string().regex(/^\\d+(\\.\\d{1,2})?$/).optional(), billedAmount: z.string().regex(/^\\d+(\\.\\d{1,2})?$/).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertBillingWriter(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    await assertBillingReferencesInScope(db, input);
    const inserted = await db.insert(hospitalBillingAccounts).values({ ...input, depositAmount: input.depositAmount ?? "0", billedAmount: input.billedAmount ?? "0", createdByUserId: ctx.user.id, externalInvoiceGate: "not_configured" });
    return { billingAccountId: Number(inserted[0].insertId), externalInvoiceSubmission: "blocked" as const };
  }),

  transitionBillingAccount: protectedProcedure.input(z.object({ billingAccountId: z.number().int().positive(), toStatus: z.enum(["draft", "pending_approval", "approved", "partially_paid", "paid", "disputed", "cancelled"]), approvalStatus: z.enum(["not_required", "pending", "approved", "rejected"]).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    const row = (await db.select().from(hospitalBillingAccounts).where(eq(hospitalBillingAccounts.id, input.billingAccountId)).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Hospital billing account not found" });
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, row.organizationId, row.jurisdictionId, row.branchId);
    if (["approved", "paid"].includes(input.toStatus) && ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Authorized approval is required" });
    await db.update(hospitalBillingAccounts).set({ status: input.toStatus, approvalStatus: input.approvalStatus ?? row.approvalStatus }).where(and(eq(hospitalBillingAccounts.id, row.id), eq(hospitalBillingAccounts.organizationId, row.organizationId), eq(hospitalBillingAccounts.branchId, row.branchId)));
    return { success: true, status: input.toStatus, externalInvoiceSubmission: "blocked" as const };
  }),

  transitionClaim: protectedProcedure.input(z.object({ claimId: z.number().int().positive(), toStatus: claimStatus, externalReference: z.string().max(160).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    const row = (await db.select().from(insuranceClaims).where(eq(insuranceClaims.id, input.claimId)).limit(1))[0];
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Insurance claim not found" });
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, row.organizationId, row.jurisdictionId, row.branchId);
    if (!canTransitionClaim(row.status, input.toStatus)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Claim cannot move from ${row.status} to ${input.toStatus}` });
    if (EXTERNAL_CLAIM_STATUSES.includes(input.toStatus) && row.credentialGate !== "production_ready") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Official payer credentials and acceptance evidence are required before external claim states (NOT_CONFIGURED)" });
    await db.update(insuranceClaims).set({ status: input.toStatus, externalReference: input.externalReference }).where(and(eq(insuranceClaims.id, row.id), eq(insuranceClaims.organizationId, row.organizationId), eq(insuranceClaims.branchId, row.branchId)));
    return { success: true, status: input.toStatus, externalSubmission: "blocked" as const };
  }),

  gaharProfiles: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    return db.select().from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).orderBy(desc(gaharReadinessProfiles.updatedAt)).limit(100);
  }),

  createGaharProfile: protectedProcedure.input(z.object({ organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), facilityId: z.number().int().positive(), facilityType: z.enum(["government_hospital", "private_hospital", "primary_care", "laboratory", "radiology", "rehabilitation", "mental_health", "extended_care"]), standardFamily: z.string().min(2).max(160), standardVersion: z.string().min(1).max(80), effectiveFrom: z.date().optional(), reviewDueAt: z.date().optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const inserted = await db.insert(gaharReadinessProfiles).values({ ...input, ownerUserId: ctx.user.id, status: "draft", officialSubmissionGate: "not_authorized" });
    return { profileId: Number(inserted[0].insertId), officialSubmission: "blocked" as const };
  }),

  gaharCriteria: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const profile = (await db.select({ id: gaharReadinessProfiles.id }).from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.id, input.profileId), eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).limit(1))[0];
    if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "GAHAR readiness profile not found" });
    return db.select().from(gaharCriteria).where(eq(gaharCriteria.profileId, input.profileId)).orderBy(gaharCriteria.domainCode, gaharCriteria.criterionCode).limit(500);
  }),

  createGaharCriterion: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), orientation: z.enum(["patient_centered", "organization_centered"]), domainCode: z.string().min(1).max(80), criterionCode: z.string().min(1).max(120), title: z.string().min(2).max(240), requirementSummary: z.string().min(2).max(5000), reviewCycleDays: z.number().int().min(1).max(3650).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const profile = (await db.select({ id: gaharReadinessProfiles.id }).from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.id, input.profileId), eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).limit(1))[0];
    if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "GAHAR readiness profile not found" });
    const inserted = await db.insert(gaharCriteria).values({ profileId: input.profileId, orientation: input.orientation, domainCode: input.domainCode, criterionCode: input.criterionCode, title: input.title, requirementSummary: input.requirementSummary, reviewCycleDays: input.reviewCycleDays ?? 365, status: "not_started" });
    return { criterionId: Number(inserted[0].insertId) };
  }),

  gaharEvidence: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const profile = (await db.select({ id: gaharReadinessProfiles.id }).from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.id, input.profileId), eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).limit(1))[0];
    if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "GAHAR readiness profile not found" });
    return db.select({ id: gaharEvidence.id, criterionId: gaharEvidence.criterionId, evidenceType: gaharEvidence.evidenceType, title: gaharEvidence.title, referenceKey: gaharEvidence.referenceKey, verificationStatus: gaharEvidence.verificationStatus, validUntil: gaharEvidence.validUntil }).from(gaharEvidence).where(eq(gaharEvidence.profileId, input.profileId)).orderBy(desc(gaharEvidence.updatedAt)).limit(500);
  }),

  createGaharCorrectiveAction: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), criterionId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive(), title: z.string().min(2).max(240), riskLevel: z.enum(["low", "moderate", "high", "critical"]), ownerUserId: z.number().int().positive(), dueAt: z.date().optional(), resolution: z.string().max(5000).optional() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const profile = (await db.select({ id: gaharReadinessProfiles.id }).from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.id, input.profileId), eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).limit(1))[0];
    if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "GAHAR readiness profile not found" });
    const inserted = await db.insert(gaharCorrectiveActions).values({ profileId: input.profileId, criterionId: input.criterionId, title: input.title, riskLevel: input.riskLevel, ownerUserId: input.ownerUserId, dueAt: input.dueAt, resolutionEncrypted: input.resolution ? encryptPatientValue(input.resolution) : undefined, createdByUserId: ctx.user.id });
    return { actionId: Number(inserted[0].insertId), officialAccreditation: "not_claimed" as const };
  }),

  gaharQualityIndicators: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    const profile = (await db.select({ id: gaharReadinessProfiles.id }).from(gaharReadinessProfiles).where(and(eq(gaharReadinessProfiles.id, input.profileId), eq(gaharReadinessProfiles.organizationId, input.organizationId), eq(gaharReadinessProfiles.jurisdictionId, input.jurisdictionId), eq(gaharReadinessProfiles.branchId, input.branchId))).limit(1))[0];
    if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "GAHAR readiness profile not found" });
    return db.select().from(gaharQualityIndicators).where(eq(gaharQualityIndicators.profileId, input.profileId)).orderBy(desc(gaharQualityIndicators.periodEnd)).limit(500);
  }),

  submitGaharOfficial: protectedProcedure.input(z.object({ profileId: z.number().int().positive(), organizationId: z.number().int().positive(), jurisdictionId: z.number().int().positive(), branchId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertEgyptScope(db, ctx.user.id, ctx.user.role, input.organizationId, input.jurisdictionId, input.branchId);
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "GAHAR official submission remains blocked until written authorization, endpoint specification, test environment, credentials, and acceptance evidence are provided" });
  }),
});
