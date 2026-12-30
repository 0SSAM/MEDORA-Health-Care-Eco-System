import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import {
  auditLogs, branches, branchUsers, clinicalVitalObservations, coldChainTemperatureLogs,
  coldChainUnits, emergencyTriageCases, employeeProfiles, facilityAssets,
  facilityMaintenanceTickets, healthcareEncounters, healthcarePatients,
  medicalWasteLogs, medicationAdministrationRecords, organizationMemberships, staffCredentials,
} from "../../drizzle/schema";
import { hashAuditRecord } from "../domain/internal-auth";
import { decryptPatientValue, encryptPatientValue as encryptOrThrow } from "../domain/patient-registration";
import {
  abnormalVitalFlags, canTransitionAsset, canTransitionMaintenanceTicket, canTransitionMar,
  canTransitionMedicalWaste, canTransitionTriage, canUseHospitalOps, compareTriageQueue,
  credentialExpiryState, dueState, fiveRightsComplete, isColdChainExcursion, isMarOverdue,
  isTriageWaitBreached, orgRoleAllowed, triageWaitMinutes, validateColdChainRange, validateVitalSigns,
  HOSPITAL_CLINICAL_WRITER_ORG_ROLES, HOSPITAL_CREDENTIAL_WRITER_ORG_ROLES,
  HOSPITAL_FACILITY_WRITER_ORG_ROLES,
} from "../domain/hospital-operations-policy";

/**
 * Hospital operations (migration 0068): emergency triage queue, vital-sign
 * flowsheet, medication administration records, facility assets +
 * maintenance, cold-chain temperature logs, medical-waste logs and the
 * staff credential/training expiry register.
 *
 * Every procedure is gated by global role (admin/manager/pharmacist) AND
 * organization role AND branch membership (global admin bypasses
 * membership, never the org/branch existence check). Clinical free text
 * is AES-256-GCM encrypted; audit rows carry only action + entity id,
 * never PHI. State transitions are conditional updates (concurrency
 * guard) and creates are idempotency-keyed.
 */

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Area = "clinical" | "facility" | "credentials";

const AREA_ORG_ROLES: Record<Area, readonly string[]> = {
  clinical: HOSPITAL_CLINICAL_WRITER_ORG_ROLES,
  facility: HOSPITAL_FACILITY_WRITER_ORG_ROLES,
  credentials: HOSPITAL_CREDENTIAL_WRITER_ORG_ROLES,
};

function dbOrThrow(db: Awaited<ReturnType<typeof getDb>>): Db {
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

function encryptClinical(value: string): string {
  try {
    return encryptOrThrow(value);
  } catch {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Clinical encryption key is not configured" });
  }
}

async function assertHospitalScope(
  db: Db, user: { id: number; role: string }, area: Area, organizationId: number, branchId: number,
) {
  if (!canUseHospitalOps(user.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Hospital operations require admin, manager or pharmacist role" });
  }
  const branch = await db.select({ id: branches.id }).from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId))).limit(1);
  if (!branch.length) throw new TRPCError({ code: "NOT_FOUND", message: "Branch is outside the organization scope" });
  if (user.role === "admin") return;
  const membership = await db.select({ organizationRole: organizationMemberships.organizationRole })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.organizationId, organizationId),
      eq(organizationMemberships.userId, user.id), eq(organizationMemberships.active, 1))).limit(1);
  if (!membership.length || !orgRoleAllowed(AREA_ORG_ROLES[area], membership[0].organizationRole)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Organization role is not permitted for this hospital module" });
  }
  const branchMembership = await db.select({ id: branchUsers.id }).from(branchUsers)
    .where(and(eq(branchUsers.branchId, branchId), eq(branchUsers.userId, user.id), eq(branchUsers.active, 1))).limit(1);
  if (!branchMembership.length) throw new TRPCError({ code: "FORBIDDEN", message: "Branch access denied" });
}

type AuditWriter = Pick<Db, "select" | "insert">;
async function writeAudit(db: AuditWriter, input: {
  userId: number; organizationId: number; branchId: number; action: string; entityType: string; entityId: number;
}) {
  const previous = await db.select({ recordHash: auditLogs.recordHash }).from(auditLogs)
    .where(and(eq(auditLogs.organizationId, input.organizationId), eq(auditLogs.branchId, input.branchId)))
    .orderBy(desc(auditLogs.id)).limit(1);
  const previousHash = previous[0]?.recordHash ?? null;
  const recordHash = hashAuditRecord({
    previousHash, eventType: input.action, userId: input.userId,
    organizationId: input.organizationId, branchId: input.branchId,
    requestId: `${input.entityType}:${input.entityId}`, createdAt: new Date().toISOString(),
  });
  await db.insert(auditLogs).values({
    userId: input.userId, organizationId: input.organizationId, branchId: input.branchId,
    action: input.action, entityType: input.entityType, entityId: String(input.entityId),
    previousHash, recordHash,
  });
}

const scope = z.object({
  organizationId: z.number().int().positive(),
  branchId: z.number().int().positive(),
});
const idempotencyKey = z.string().min(8).max(180);

function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
}

async function assertPatientInScope(db: Db, organizationId: number, branchId: number, patientId: number) {
  const patient = await db.select({ id: healthcarePatients.id }).from(healthcarePatients)
    .where(and(eq(healthcarePatients.id, patientId), eq(healthcarePatients.organizationId, organizationId),
      eq(healthcarePatients.branchId, branchId), eq(healthcarePatients.active, 1))).limit(1);
  if (!patient.length) throw new TRPCError({ code: "NOT_FOUND", message: "Patient is not available in the active branch scope" });
}

async function assertEncounterInScope(
  db: Db, organizationId: number, branchId: number, encounterId: number, patientId?: number,
) {
  const encounter = await db.select({ id: healthcareEncounters.id, patientId: healthcareEncounters.patientId })
    .from(healthcareEncounters)
    .where(and(eq(healthcareEncounters.id, encounterId), eq(healthcareEncounters.organizationId, organizationId),
      eq(healthcareEncounters.branchId, branchId))).limit(1);
  if (!encounter.length) throw new TRPCError({ code: "NOT_FOUND", message: "Encounter is not available in the active branch scope" });
  if (patientId !== undefined && encounter[0].patientId !== patientId) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Encounter belongs to a different patient" });
  }
  return encounter[0];
}

export const hospitalOperationsRouter = router({
  /** Operational counters for the three workspaces (no PHI). */
  summary: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const now = new Date();
    const [triage, mar, excursions, tickets, assets, credentials] = await Promise.all([
      db.select({ status: emergencyTriageCases.status, priority: emergencyTriageCases.priority, arrivedAt: emergencyTriageCases.arrivedAt })
        .from(emergencyTriageCases)
        .where(and(eq(emergencyTriageCases.organizationId, input.organizationId), eq(emergencyTriageCases.branchId, input.branchId),
          sql`${emergencyTriageCases.status} IN ('waiting','in_treatment')`)),
      db.select({ scheduledAt: medicationAdministrationRecords.scheduledAt }).from(medicationAdministrationRecords)
        .where(and(eq(medicationAdministrationRecords.organizationId, input.organizationId),
          eq(medicationAdministrationRecords.branchId, input.branchId),
          eq(medicationAdministrationRecords.status, "scheduled"))),
      db.select({ id: coldChainTemperatureLogs.id }).from(coldChainTemperatureLogs)
        .where(and(eq(coldChainTemperatureLogs.organizationId, input.organizationId),
          eq(coldChainTemperatureLogs.branchId, input.branchId),
          eq(coldChainTemperatureLogs.excursion, 1), isNull(coldChainTemperatureLogs.acknowledgedAt))),
      db.select({ id: facilityMaintenanceTickets.id }).from(facilityMaintenanceTickets)
        .where(and(eq(facilityMaintenanceTickets.organizationId, input.organizationId),
          eq(facilityMaintenanceTickets.branchId, input.branchId),
          sql`${facilityMaintenanceTickets.status} IN ('open','in_progress')`)),
      db.select({ calibrationDueAt: facilityAssets.calibrationDueAt, maintenanceDueAt: facilityAssets.maintenanceDueAt, status: facilityAssets.status })
        .from(facilityAssets)
        .where(and(eq(facilityAssets.organizationId, input.organizationId), eq(facilityAssets.branchId, input.branchId), eq(facilityAssets.active, 1))),
      db.select({ expiresAt: staffCredentials.expiresAt }).from(staffCredentials)
        .where(and(eq(staffCredentials.organizationId, input.organizationId),
          or(eq(staffCredentials.branchId, input.branchId), isNull(staffCredentials.branchId)),
          eq(staffCredentials.active, 1))),
    ]);
    return {
      triageWaiting: triage.filter(row => row.status === "waiting").length,
      triageInTreatment: triage.filter(row => row.status === "in_treatment").length,
      triageWaitBreached: triage.filter(row => isTriageWaitBreached(row.priority, new Date(row.arrivedAt), now, row.status)).length,
      marScheduled: mar.length,
      marOverdue: mar.filter(row => isMarOverdue("scheduled", new Date(row.scheduledAt), now)).length,
      coldChainExcursionsUnacknowledged: excursions.length,
      maintenanceTicketsOpen: tickets.length,
      assetsDueOrOverdue: assets.filter(row => row.status !== "retired"
        && (dueState(row.calibrationDueAt ? new Date(row.calibrationDueAt) : null, now) === "overdue"
          || dueState(row.maintenanceDueAt ? new Date(row.maintenanceDueAt) : null, now) === "overdue")).length,
      credentialsExpiredOrExpiring: credentials.filter(row =>
        ["overdue", "due_soon"].includes(credentialExpiryState(row.expiresAt ? new Date(row.expiresAt) : null, now))).length,
    };
  }),

  /* ---------------- emergency triage ---------------- */

  triageQueue: protectedProcedure.input(scope.extend({
    includeClosed: z.boolean().default(false),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const rows = await db.select().from(emergencyTriageCases)
      .where(and(eq(emergencyTriageCases.organizationId, input.organizationId),
        eq(emergencyTriageCases.branchId, input.branchId),
        input.includeClosed ? undefined : sql`${emergencyTriageCases.status} IN ('waiting','in_treatment')`))
      .orderBy(asc(emergencyTriageCases.priority), asc(emergencyTriageCases.arrivedAt)).limit(300);
    const now = new Date();
    return rows
      .map(row => ({
        id: row.id, patientId: row.patientId, encounterId: row.encounterId,
        priority: row.priority, arrivalMode: row.arrivalMode, status: row.status,
        chiefComplaint: decryptPatientValue(row.chiefComplaintEncrypted),
        dispositionNote: decryptPatientValue(row.dispositionNoteEncrypted),
        arrivedAt: row.arrivedAt, treatmentStartedAt: row.treatmentStartedAt, closedAt: row.closedAt,
        waitMinutes: triageWaitMinutes(new Date(row.arrivedAt), now),
        waitBreached: isTriageWaitBreached(row.priority, new Date(row.arrivedAt), now, row.status),
      }))
      .sort((a, b) => compareTriageQueue(
        { status: a.status, priority: a.priority, arrivedAt: new Date(a.arrivedAt) },
        { status: b.status, priority: b.priority, arrivedAt: new Date(b.arrivedAt) },
      ));
  }),

  registerTriage: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
    encounterId: z.number().int().positive().optional(),
    priority: z.number().int().min(1).max(5),
    chiefComplaint: z.string().trim().min(2).max(1000),
    arrivalMode: z.enum(["walk_in", "ambulance", "referral", "transfer", "other"]).default("walk_in"),
    arrivedAt: z.date().optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.patientId) await assertPatientInScope(db, input.organizationId, input.branchId, input.patientId);
    if (input.encounterId) {
      const encounter = await assertEncounterInScope(db, input.organizationId, input.branchId, input.encounterId, input.patientId);
      if (!input.patientId) input = { ...input, patientId: encounter.patientId };
    }
    const existing = (await db.select({ id: emergencyTriageCases.id, organizationId: emergencyTriageCases.organizationId, branchId: emergencyTriageCases.branchId, status: emergencyTriageCases.status })
      .from(emergencyTriageCases).where(eq(emergencyTriageCases.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { triageCaseId: existing.id, status: existing.status, reused: true };
    }
    const chiefComplaintEncrypted = encryptClinical(input.chiefComplaint);
    const triageCaseId = await db.transaction(async tx => {
      const inserted = await tx.insert(emergencyTriageCases).values({
        organizationId: input.organizationId, branchId: input.branchId,
        patientId: input.patientId ?? null, encounterId: input.encounterId ?? null,
        priority: input.priority, chiefComplaintEncrypted, arrivalMode: input.arrivalMode,
        status: "waiting", arrivedAt: input.arrivedAt ?? new Date(),
        idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "emergency_triage_registered", entityType: "emergency_triage_case", entityId: id });
      return id;
    });
    return { triageCaseId, status: "waiting" as const, reused: false };
  }),

  transitionTriage: protectedProcedure.input(scope.extend({
    triageCaseId: z.number().int().positive(),
    toStatus: z.enum(["in_treatment", "admitted", "discharged", "transferred", "left_without_being_seen"]),
    dispositionNote: z.string().trim().min(2).max(1000).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const row = (await tx.select().from(emergencyTriageCases)
        .where(and(eq(emergencyTriageCases.id, input.triageCaseId),
          eq(emergencyTriageCases.organizationId, input.organizationId),
          eq(emergencyTriageCases.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Triage case not found in scope" });
      if (!canTransitionTriage(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Triage case cannot move from ${row.status} to ${input.toStatus}` });
      }
      const now = new Date();
      const updated = await tx.update(emergencyTriageCases).set({
        status: input.toStatus,
        ...(input.toStatus === "in_treatment" ? { treatmentStartedAt: now } : { closedAt: now }),
        ...(input.dispositionNote ? { dispositionNoteEncrypted: encryptClinical(input.dispositionNote) } : {}),
      }).where(and(eq(emergencyTriageCases.id, row.id), eq(emergencyTriageCases.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Triage case changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `emergency_triage_${input.toStatus}`, entityType: "emergency_triage_case", entityId: row.id });
      return { triageCaseId: row.id, status: input.toStatus };
    });
  }),

  /* ---------------- vital-sign observations ---------------- */

  recordVitals: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    encounterId: z.number().int().positive().optional(),
    triageCaseId: z.number().int().positive().optional(),
    systolicBp: z.number().int().optional(),
    diastolicBp: z.number().int().optional(),
    heartRate: z.number().int().optional(),
    respiratoryRate: z.number().int().optional(),
    spo2Percent: z.number().finite().optional(),
    temperatureC: z.number().finite().optional(),
    glucoseMgDl: z.number().int().optional(),
    painScore: z.number().int().optional(),
    observedAt: z.date().optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    const vitals = {
      systolicBp: input.systolicBp, diastolicBp: input.diastolicBp, heartRate: input.heartRate,
      respiratoryRate: input.respiratoryRate, spo2Percent: input.spo2Percent,
      temperatureC: input.temperatureC, glucoseMgDl: input.glucoseMgDl, painScore: input.painScore,
    };
    const validationError = validateVitalSigns(vitals);
    if (validationError) throw new TRPCError({ code: "BAD_REQUEST", message: validationError });
    await assertPatientInScope(db, input.organizationId, input.branchId, input.patientId);
    if (input.encounterId) await assertEncounterInScope(db, input.organizationId, input.branchId, input.encounterId, input.patientId);
    if (input.triageCaseId) {
      const triage = await db.select({ id: emergencyTriageCases.id, patientId: emergencyTriageCases.patientId })
        .from(emergencyTriageCases)
        .where(and(eq(emergencyTriageCases.id, input.triageCaseId),
          eq(emergencyTriageCases.organizationId, input.organizationId),
          eq(emergencyTriageCases.branchId, input.branchId))).limit(1);
      if (!triage.length) throw new TRPCError({ code: "NOT_FOUND", message: "Triage case not found in scope" });
      if (triage[0].patientId && triage[0].patientId !== input.patientId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Triage case belongs to a different patient" });
      }
    }
    const existing = (await db.select({ id: clinicalVitalObservations.id, organizationId: clinicalVitalObservations.organizationId, branchId: clinicalVitalObservations.branchId })
      .from(clinicalVitalObservations).where(eq(clinicalVitalObservations.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { observationId: existing.id, abnormalFlags: abnormalVitalFlags(vitals), reused: true };
    }
    const flags = abnormalVitalFlags(vitals);
    const observationId = await db.transaction(async tx => {
      const inserted = await tx.insert(clinicalVitalObservations).values({
        organizationId: input.organizationId, branchId: input.branchId, patientId: input.patientId,
        encounterId: input.encounterId ?? null, triageCaseId: input.triageCaseId ?? null,
        systolicBp: input.systolicBp ?? null, diastolicBp: input.diastolicBp ?? null,
        heartRate: input.heartRate ?? null, respiratoryRate: input.respiratoryRate ?? null,
        spo2Percent: input.spo2Percent?.toFixed(1) ?? null,
        temperatureC: input.temperatureC?.toFixed(1) ?? null,
        glucoseMgDl: input.glucoseMgDl ?? null, painScore: input.painScore ?? null,
        abnormalFlagsJson: JSON.stringify(flags),
        observedAt: input.observedAt ?? new Date(),
        recordedByUserId: ctx.user.id, idempotencyKey: input.idempotencyKey,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "clinical_vitals_recorded", entityType: "clinical_vital_observation", entityId: id });
      return id;
    });
    return { observationId, abnormalFlags: flags, reused: false };
  }),

  vitalsTrend: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    limit: z.number().int().min(1).max(200).default(50),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatientInScope(db, input.organizationId, input.branchId, input.patientId);
    const rows = await db.select().from(clinicalVitalObservations)
      .where(and(eq(clinicalVitalObservations.organizationId, input.organizationId),
        eq(clinicalVitalObservations.branchId, input.branchId),
        eq(clinicalVitalObservations.patientId, input.patientId)))
      .orderBy(desc(clinicalVitalObservations.observedAt), desc(clinicalVitalObservations.id))
      .limit(input.limit);
    return rows.map(row => ({
      ...row,
      abnormalFlags: row.abnormalFlagsJson ? JSON.parse(row.abnormalFlagsJson) as string[] : [],
    }));
  }),

  /* ---------------- medication administration record ---------------- */

  scheduleMarDose: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive(),
    encounterId: z.number().int().positive().optional(),
    medicationName: z.string().trim().min(2).max(220),
    dose: z.string().trim().min(1).max(120),
    route: z.enum(["oral", "iv", "im", "sc", "inhaled", "topical", "rectal", "other"]),
    scheduledAt: z.date(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    await assertPatientInScope(db, input.organizationId, input.branchId, input.patientId);
    if (input.encounterId) await assertEncounterInScope(db, input.organizationId, input.branchId, input.encounterId, input.patientId);
    const existing = (await db.select({ id: medicationAdministrationRecords.id, organizationId: medicationAdministrationRecords.organizationId, branchId: medicationAdministrationRecords.branchId, status: medicationAdministrationRecords.status })
      .from(medicationAdministrationRecords).where(eq(medicationAdministrationRecords.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { marRecordId: existing.id, status: existing.status, reused: true };
    }
    const marRecordId = await db.transaction(async tx => {
      const inserted = await tx.insert(medicationAdministrationRecords).values({
        organizationId: input.organizationId, branchId: input.branchId, patientId: input.patientId,
        encounterId: input.encounterId ?? null, medicationName: input.medicationName,
        dose: input.dose, route: input.route, scheduledAt: input.scheduledAt,
        status: "scheduled", idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "mar_dose_scheduled", entityType: "medication_administration_record", entityId: id });
      return id;
    });
    return { marRecordId, status: "scheduled" as const, reused: false };
  }),

  marList: protectedProcedure.input(scope.extend({
    patientId: z.number().int().positive().optional(),
    onlyScheduled: z.boolean().default(true),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.patientId) await assertPatientInScope(db, input.organizationId, input.branchId, input.patientId);
    const rows = await db.select().from(medicationAdministrationRecords)
      .where(and(eq(medicationAdministrationRecords.organizationId, input.organizationId),
        eq(medicationAdministrationRecords.branchId, input.branchId),
        input.patientId ? eq(medicationAdministrationRecords.patientId, input.patientId) : undefined,
        input.onlyScheduled ? eq(medicationAdministrationRecords.status, "scheduled") : undefined))
      .orderBy(asc(medicationAdministrationRecords.scheduledAt), asc(medicationAdministrationRecords.id))
      .limit(300);
    const now = new Date();
    return rows.map(row => ({
      id: row.id, patientId: row.patientId, encounterId: row.encounterId,
      medicationName: row.medicationName, dose: row.dose, route: row.route,
      scheduledAt: row.scheduledAt, status: row.status,
      fiveRightsConfirmed: row.fiveRightsConfirmed === 1,
      administeredByUserId: row.administeredByUserId, administeredAt: row.administeredAt,
      outcomeNote: decryptPatientValue(row.outcomeNoteEncrypted),
      overdue: isMarOverdue(row.status, new Date(row.scheduledAt), now),
    }));
  }),

  resolveMarDose: protectedProcedure.input(scope.extend({
    marRecordId: z.number().int().positive(),
    toStatus: z.enum(["given", "held", "refused", "missed", "cancelled"]),
    fiveRights: z.object({
      rightPatient: z.boolean(), rightMedication: z.boolean(), rightDose: z.boolean(),
      rightRoute: z.boolean(), rightTime: z.boolean(),
    }).optional(),
    outcomeNote: z.string().trim().min(2).max(1000).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "clinical", input.organizationId, input.branchId);
    if (input.toStatus === "given" && !fiveRightsComplete(input.fiveRights)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "five_rights_confirmation_required" });
    }
    if (["held", "refused", "missed"].includes(input.toStatus) && !input.outcomeNote) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "outcome_note_required_for_held_refused_missed" });
    }
    return db.transaction(async tx => {
      const row = (await tx.select().from(medicationAdministrationRecords)
        .where(and(eq(medicationAdministrationRecords.id, input.marRecordId),
          eq(medicationAdministrationRecords.organizationId, input.organizationId),
          eq(medicationAdministrationRecords.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "MAR record not found in scope" });
      if (!canTransitionMar(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `MAR dose cannot move from ${row.status} to ${input.toStatus}` });
      }
      const now = new Date();
      const updated = await tx.update(medicationAdministrationRecords).set({
        status: input.toStatus,
        fiveRightsConfirmed: input.toStatus === "given" ? 1 : row.fiveRightsConfirmed,
        administeredByUserId: ctx.user.id,
        administeredAt: input.toStatus === "given" ? now : row.administeredAt,
        ...(input.outcomeNote ? { outcomeNoteEncrypted: encryptClinical(input.outcomeNote) } : {}),
      }).where(and(eq(medicationAdministrationRecords.id, row.id),
        eq(medicationAdministrationRecords.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "MAR record changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `mar_dose_${input.toStatus}`, entityType: "medication_administration_record", entityId: row.id });
      return { marRecordId: row.id, status: input.toStatus, administeredByUserId: ctx.user.id };
    });
  }),

  /* ---------------- facility assets & maintenance ---------------- */

  assets: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    const rows = await db.select().from(facilityAssets)
      .where(and(eq(facilityAssets.organizationId, input.organizationId),
        eq(facilityAssets.branchId, input.branchId), eq(facilityAssets.active, 1)))
      .orderBy(asc(facilityAssets.assetTag)).limit(300);
    const now = new Date();
    return rows.map(row => ({
      ...row,
      calibrationState: dueState(row.calibrationDueAt ? new Date(row.calibrationDueAt) : null, now),
      maintenanceState: dueState(row.maintenanceDueAt ? new Date(row.maintenanceDueAt) : null, now),
    }));
  }),

  createAsset: protectedProcedure.input(scope.extend({
    assetTag: z.string().trim().min(2).max(80),
    nameAr: z.string().trim().min(2).max(220),
    nameEn: z.string().trim().max(220).optional(),
    category: z.enum(["biomedical", "facility", "it", "vehicle", "furniture", "other"]).default("biomedical"),
    location: z.string().trim().max(220).optional(),
    manufacturer: z.string().trim().max(160).optional(),
    model: z.string().trim().max(160).optional(),
    serialNumber: z.string().trim().max(160).optional(),
    calibrationDueAt: z.date().optional(),
    maintenanceDueAt: z.date().optional(),
    purchaseCost: z.number().finite().min(0).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    try {
      const assetId = await db.transaction(async tx => {
        const inserted = await tx.insert(facilityAssets).values({
          organizationId: input.organizationId, branchId: input.branchId, assetTag: input.assetTag,
          nameAr: input.nameAr, nameEn: input.nameEn ?? null, category: input.category,
          location: input.location ?? null, manufacturer: input.manufacturer ?? null,
          model: input.model ?? null, serialNumber: input.serialNumber ?? null,
          status: "in_service", calibrationDueAt: input.calibrationDueAt ?? null,
          maintenanceDueAt: input.maintenanceDueAt ?? null,
          purchaseCost: input.purchaseCost?.toFixed(2) ?? null, createdByUserId: ctx.user.id,
        });
        const id = Number(inserted[0].insertId);
        await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "facility_asset_created", entityType: "facility_asset", entityId: id });
        return id;
      });
      return { assetId, status: "in_service" as const };
    } catch (error) {
      const code = (error as { code?: string; cause?: { code?: string } })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
      if (code === "ER_DUP_ENTRY") throw new TRPCError({ code: "CONFLICT", message: "Asset tag already exists in this branch" });
      throw error;
    }
  }),

  transitionAsset: protectedProcedure.input(scope.extend({
    assetId: z.number().int().positive(),
    toStatus: z.enum(["in_service", "under_maintenance", "out_of_service", "retired"]),
    calibrationDueAt: z.date().optional(),
    maintenanceDueAt: z.date().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const row = (await tx.select().from(facilityAssets)
        .where(and(eq(facilityAssets.id, input.assetId), eq(facilityAssets.organizationId, input.organizationId),
          eq(facilityAssets.branchId, input.branchId), eq(facilityAssets.active, 1))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Asset not found in scope" });
      if (row.status !== input.toStatus && !canTransitionAsset(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Asset cannot move from ${row.status} to ${input.toStatus}` });
      }
      const updated = await tx.update(facilityAssets).set({
        status: input.toStatus,
        ...(input.calibrationDueAt ? { calibrationDueAt: input.calibrationDueAt } : {}),
        ...(input.maintenanceDueAt ? { maintenanceDueAt: input.maintenanceDueAt } : {}),
      }).where(and(eq(facilityAssets.id, row.id), eq(facilityAssets.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Asset changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `facility_asset_${input.toStatus}`, entityType: "facility_asset", entityId: row.id });
      return { assetId: row.id, status: input.toStatus };
    });
  }),

  maintenanceTickets: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.select().from(facilityMaintenanceTickets)
      .where(and(eq(facilityMaintenanceTickets.organizationId, input.organizationId),
        eq(facilityMaintenanceTickets.branchId, input.branchId)))
      .orderBy(desc(facilityMaintenanceTickets.id)).limit(300);
  }),

  createMaintenanceTicket: protectedProcedure.input(scope.extend({
    assetId: z.number().int().positive().optional(),
    title: z.string().trim().min(3).max(240),
    description: z.string().trim().max(2000).optional(),
    priority: z.enum(["low", "normal", "high", "critical"]).default("normal"),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    if (input.assetId) {
      const asset = await db.select({ id: facilityAssets.id }).from(facilityAssets)
        .where(and(eq(facilityAssets.id, input.assetId), eq(facilityAssets.organizationId, input.organizationId),
          eq(facilityAssets.branchId, input.branchId))).limit(1);
      if (!asset.length) throw new TRPCError({ code: "NOT_FOUND", message: "Asset not found in scope" });
    }
    const existing = (await db.select({ id: facilityMaintenanceTickets.id, organizationId: facilityMaintenanceTickets.organizationId, branchId: facilityMaintenanceTickets.branchId, status: facilityMaintenanceTickets.status })
      .from(facilityMaintenanceTickets).where(eq(facilityMaintenanceTickets.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { ticketId: existing.id, status: existing.status, reused: true };
    }
    const ticketId = await db.transaction(async tx => {
      const inserted = await tx.insert(facilityMaintenanceTickets).values({
        organizationId: input.organizationId, branchId: input.branchId, assetId: input.assetId ?? null,
        title: input.title, description: input.description ?? null, priority: input.priority,
        status: "open", idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "facility_maintenance_ticket_opened", entityType: "facility_maintenance_ticket", entityId: id });
      return id;
    });
    return { ticketId, status: "open" as const, reused: false };
  }),

  transitionMaintenanceTicket: protectedProcedure.input(scope.extend({
    ticketId: z.number().int().positive(),
    toStatus: z.enum(["in_progress", "resolved", "closed", "cancelled"]),
    resolutionNote: z.string().trim().min(2).max(2000).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    if (input.toStatus === "resolved" && !input.resolutionNote) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "resolution_note_required" });
    }
    return db.transaction(async tx => {
      const row = (await tx.select().from(facilityMaintenanceTickets)
        .where(and(eq(facilityMaintenanceTickets.id, input.ticketId),
          eq(facilityMaintenanceTickets.organizationId, input.organizationId),
          eq(facilityMaintenanceTickets.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Maintenance ticket not found in scope" });
      if (!canTransitionMaintenanceTicket(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Ticket cannot move from ${row.status} to ${input.toStatus}` });
      }
      const updated = await tx.update(facilityMaintenanceTickets).set({
        status: input.toStatus,
        assignedToUserId: input.toStatus === "in_progress" ? ctx.user.id : row.assignedToUserId,
        ...(input.resolutionNote ? { resolutionNote: input.resolutionNote } : {}),
        ...(input.toStatus === "resolved" ? { resolvedAt: new Date() } : {}),
      }).where(and(eq(facilityMaintenanceTickets.id, row.id),
        eq(facilityMaintenanceTickets.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Ticket changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `facility_maintenance_ticket_${input.toStatus}`, entityType: "facility_maintenance_ticket", entityId: row.id });
      return { ticketId: row.id, status: input.toStatus };
    });
  }),

  /* ---------------- cold chain ---------------- */

  coldChainUnits: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.select().from(coldChainUnits)
      .where(and(eq(coldChainUnits.organizationId, input.organizationId),
        eq(coldChainUnits.branchId, input.branchId), eq(coldChainUnits.active, 1)))
      .orderBy(asc(coldChainUnits.id)).limit(200);
  }),

  createColdChainUnit: protectedProcedure.input(scope.extend({
    assetId: z.number().int().positive().optional(),
    nameAr: z.string().trim().min(2).max(220),
    location: z.string().trim().max(220).optional(),
    minTemperatureC: z.number().finite(),
    maxTemperatureC: z.number().finite(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    const rangeError = validateColdChainRange(input.minTemperatureC, input.maxTemperatureC);
    if (rangeError) throw new TRPCError({ code: "BAD_REQUEST", message: rangeError });
    if (input.assetId) {
      const asset = await db.select({ id: facilityAssets.id }).from(facilityAssets)
        .where(and(eq(facilityAssets.id, input.assetId), eq(facilityAssets.organizationId, input.organizationId),
          eq(facilityAssets.branchId, input.branchId))).limit(1);
      if (!asset.length) throw new TRPCError({ code: "NOT_FOUND", message: "Asset not found in scope" });
    }
    const unitId = await db.transaction(async tx => {
      const inserted = await tx.insert(coldChainUnits).values({
        organizationId: input.organizationId, branchId: input.branchId, assetId: input.assetId ?? null,
        nameAr: input.nameAr, location: input.location ?? null,
        minTemperatureC: input.minTemperatureC.toFixed(1), maxTemperatureC: input.maxTemperatureC.toFixed(1),
        createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "cold_chain_unit_created", entityType: "cold_chain_unit", entityId: id });
      return id;
    });
    return { unitId };
  }),

  recordTemperature: protectedProcedure.input(scope.extend({
    unitId: z.number().int().positive(),
    temperatureC: z.number().finite().min(-100).max(60),
    recordedAt: z.date().optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    const unit = (await db.select().from(coldChainUnits)
      .where(and(eq(coldChainUnits.id, input.unitId), eq(coldChainUnits.organizationId, input.organizationId),
        eq(coldChainUnits.branchId, input.branchId), eq(coldChainUnits.active, 1))).limit(1))[0];
    if (!unit) throw new TRPCError({ code: "NOT_FOUND", message: "Cold-chain unit not found in scope" });
    const existing = (await db.select({ id: coldChainTemperatureLogs.id, organizationId: coldChainTemperatureLogs.organizationId, branchId: coldChainTemperatureLogs.branchId, excursion: coldChainTemperatureLogs.excursion })
      .from(coldChainTemperatureLogs).where(eq(coldChainTemperatureLogs.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { logId: existing.id, excursion: existing.excursion === 1, reused: true };
    }
    const excursion = isColdChainExcursion(input.temperatureC, Number(unit.minTemperatureC), Number(unit.maxTemperatureC));
    const logId = await db.transaction(async tx => {
      const inserted = await tx.insert(coldChainTemperatureLogs).values({
        organizationId: input.organizationId, branchId: input.branchId, unitId: input.unitId,
        temperatureC: input.temperatureC.toFixed(1), excursion: excursion ? 1 : 0,
        recordedAt: input.recordedAt ?? new Date(), recordedByUserId: ctx.user.id,
        idempotencyKey: input.idempotencyKey,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: excursion ? "cold_chain_excursion_recorded" : "cold_chain_temperature_recorded", entityType: "cold_chain_temperature_log", entityId: id });
      return id;
    });
    return { logId, excursion, reused: false };
  }),

  coldChainLogs: protectedProcedure.input(scope.extend({
    unitId: z.number().int().positive().optional(),
    onlyUnacknowledgedExcursions: z.boolean().default(false),
  })).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.select().from(coldChainTemperatureLogs)
      .where(and(eq(coldChainTemperatureLogs.organizationId, input.organizationId),
        eq(coldChainTemperatureLogs.branchId, input.branchId),
        input.unitId ? eq(coldChainTemperatureLogs.unitId, input.unitId) : undefined,
        input.onlyUnacknowledgedExcursions
          ? and(eq(coldChainTemperatureLogs.excursion, 1), isNull(coldChainTemperatureLogs.acknowledgedAt))
          : undefined))
      .orderBy(desc(coldChainTemperatureLogs.recordedAt), desc(coldChainTemperatureLogs.id)).limit(300);
  }),

  acknowledgeExcursion: protectedProcedure.input(scope.extend({
    logId: z.number().int().positive(),
    correctiveAction: z.string().trim().min(3).max(2000),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const row = (await tx.select().from(coldChainTemperatureLogs)
        .where(and(eq(coldChainTemperatureLogs.id, input.logId),
          eq(coldChainTemperatureLogs.organizationId, input.organizationId),
          eq(coldChainTemperatureLogs.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Temperature log not found in scope" });
      if (row.excursion !== 1) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only excursion logs need acknowledgement" });
      if (row.acknowledgedAt) return { logId: row.id, acknowledged: true, reused: true };
      const updated = await tx.update(coldChainTemperatureLogs).set({
        acknowledgedByUserId: ctx.user.id, acknowledgedAt: new Date(),
        correctiveAction: input.correctiveAction,
      }).where(and(eq(coldChainTemperatureLogs.id, row.id), isNull(coldChainTemperatureLogs.acknowledgedAt))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Excursion was acknowledged concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "cold_chain_excursion_acknowledged", entityType: "cold_chain_temperature_log", entityId: row.id });
      return { logId: row.id, acknowledged: true, reused: false };
    });
  }),

  /* ---------------- medical waste ---------------- */

  wasteLogs: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.select().from(medicalWasteLogs)
      .where(and(eq(medicalWasteLogs.organizationId, input.organizationId),
        eq(medicalWasteLogs.branchId, input.branchId)))
      .orderBy(desc(medicalWasteLogs.id)).limit(300);
  }),

  createWasteLog: protectedProcedure.input(scope.extend({
    category: z.enum(["infectious", "sharps", "pharmaceutical", "chemical", "pathological", "general"]),
    weightKg: z.number().finite().positive().max(100000),
    sourceDepartment: z.string().trim().max(160).optional(),
    contractorName: z.string().trim().max(220).optional(),
    manifestReference: z.string().trim().max(160).optional(),
    idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    const existing = (await db.select({ id: medicalWasteLogs.id, organizationId: medicalWasteLogs.organizationId, branchId: medicalWasteLogs.branchId, status: medicalWasteLogs.status })
      .from(medicalWasteLogs).where(eq(medicalWasteLogs.idempotencyKey, input.idempotencyKey)).limit(1))[0];
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.branchId !== input.branchId) {
        throw new TRPCError({ code: "CONFLICT", message: "Idempotency key already used in another scope" });
      }
      return { wasteLogId: existing.id, status: existing.status, reused: true };
    }
    const wasteLogId = await db.transaction(async tx => {
      const inserted = await tx.insert(medicalWasteLogs).values({
        organizationId: input.organizationId, branchId: input.branchId, category: input.category,
        weightKg: input.weightKg.toFixed(3), sourceDepartment: input.sourceDepartment ?? null,
        contractorName: input.contractorName ?? null, manifestReference: input.manifestReference ?? null,
        status: "stored", idempotencyKey: input.idempotencyKey, createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "medical_waste_logged", entityType: "medical_waste_log", entityId: id });
      return id;
    });
    return { wasteLogId, status: "stored" as const, reused: false };
  }),

  transitionWasteLog: protectedProcedure.input(scope.extend({
    wasteLogId: z.number().int().positive(),
    toStatus: z.enum(["ready_for_pickup", "collected", "disposed"]),
    contractorName: z.string().trim().max(220).optional(),
    manifestReference: z.string().trim().max(160).optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "facility", input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const row = (await tx.select().from(medicalWasteLogs)
        .where(and(eq(medicalWasteLogs.id, input.wasteLogId),
          eq(medicalWasteLogs.organizationId, input.organizationId),
          eq(medicalWasteLogs.branchId, input.branchId))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Medical waste log not found in scope" });
      if (!canTransitionMedicalWaste(row.status, input.toStatus)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Waste log cannot move from ${row.status} to ${input.toStatus}` });
      }
      const contractorName = input.contractorName ?? row.contractorName;
      if (input.toStatus === "collected" && !contractorName) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "contractor_required_for_collection" });
      }
      const updated = await tx.update(medicalWasteLogs).set({
        status: input.toStatus,
        contractorName,
        manifestReference: input.manifestReference ?? row.manifestReference,
        ...(input.toStatus === "collected" ? { collectedAt: new Date() } : {}),
      }).where(and(eq(medicalWasteLogs.id, row.id), eq(medicalWasteLogs.status, row.status))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Waste log changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: `medical_waste_${input.toStatus}`, entityType: "medical_waste_log", entityId: row.id });
      return { wasteLogId: row.id, status: input.toStatus };
    });
  }),

  /* ---------------- staff credentials / training expiry ---------------- */

  credentials: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "credentials", input.organizationId, input.branchId);
    const rows = await db.select().from(staffCredentials)
      .where(and(eq(staffCredentials.organizationId, input.organizationId),
        or(eq(staffCredentials.branchId, input.branchId), isNull(staffCredentials.branchId)),
        eq(staffCredentials.active, 1)))
      .orderBy(asc(staffCredentials.expiresAt), asc(staffCredentials.id)).limit(300);
    const now = new Date();
    return rows.map(row => ({
      ...row,
      expiryState: credentialExpiryState(row.expiresAt ? new Date(row.expiresAt) : null, now),
    }));
  }),

  createCredential: protectedProcedure.input(scope.extend({
    employeeProfileId: z.number().int().positive().optional(),
    staffName: z.string().trim().min(2).max(220),
    credentialType: z.enum(["professional_license", "board_certification", "bls", "acls", "infection_control_training", "fire_safety_training", "other_training", "other"]),
    credentialNumber: z.string().trim().max(80).optional(),
    issuedAt: z.date().optional(),
    expiresAt: z.date().optional(),
    organizationWide: z.boolean().default(false),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "credentials", input.organizationId, input.branchId);
    if (input.issuedAt && input.expiresAt && input.expiresAt <= input.issuedAt) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "expiry_must_be_after_issue" });
    }
    if (input.employeeProfileId) {
      const employee = await db.select({ id: employeeProfiles.id }).from(employeeProfiles)
        .where(and(eq(employeeProfiles.id, input.employeeProfileId),
          eq(employeeProfiles.organizationId, input.organizationId))).limit(1);
      if (!employee.length) throw new TRPCError({ code: "NOT_FOUND", message: "Employee profile not found in organization scope" });
    }
    // Only a masked tail is stored; the full credential number never is.
    const masked = input.credentialNumber
      ? `***${input.credentialNumber.replace(/\s/g, "").slice(-4)}`
      : null;
    const credentialId = await db.transaction(async tx => {
      const inserted = await tx.insert(staffCredentials).values({
        organizationId: input.organizationId,
        branchId: input.organizationWide ? null : input.branchId,
        employeeProfileId: input.employeeProfileId ?? null, staffName: input.staffName,
        credentialType: input.credentialType, credentialNumberMasked: masked,
        issuedAt: input.issuedAt ?? null, expiresAt: input.expiresAt ?? null,
        createdByUserId: ctx.user.id,
      });
      const id = Number(inserted[0].insertId);
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "staff_credential_recorded", entityType: "staff_credential", entityId: id });
      return id;
    });
    return { credentialId, credentialNumberMasked: masked };
  }),

  deactivateCredential: protectedProcedure.input(scope.extend({
    credentialId: z.number().int().positive(),
  })).mutation(async ({ ctx, input }) => {
    const db = dbOrThrow(await getDb());
    await assertHospitalScope(db, ctx.user, "credentials", input.organizationId, input.branchId);
    return db.transaction(async tx => {
      const row = (await tx.select().from(staffCredentials)
        .where(and(eq(staffCredentials.id, input.credentialId),
          eq(staffCredentials.organizationId, input.organizationId),
          or(eq(staffCredentials.branchId, input.branchId), isNull(staffCredentials.branchId)),
          eq(staffCredentials.active, 1))).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Credential not found in scope" });
      const updated = await tx.update(staffCredentials).set({ active: 0 })
        .where(and(eq(staffCredentials.id, row.id), eq(staffCredentials.active, 1))).execute();
      if (affectedRows(updated) !== 1) throw new TRPCError({ code: "CONFLICT", message: "Credential changed concurrently" });
      await writeAudit(tx as AuditWriter, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId, action: "staff_credential_deactivated", entityType: "staff_credential", entityId: row.id });
      return { credentialId: row.id, active: false };
    });
  }),
});
