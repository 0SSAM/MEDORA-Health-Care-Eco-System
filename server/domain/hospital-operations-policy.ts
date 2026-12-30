/**
 * Hospital operations policy (migration 0068): pure rules for emergency
 * triage, inpatient vital-sign observations, medication administration
 * records (MAR), facility assets/maintenance, cold-chain temperature
 * logs, medical-waste logs and staff credential expiry.
 *
 * Safety boundary: this module records and flags; it never diagnoses,
 * prescribes, or decides treatment. Vital-sign "abnormal" flags use the
 * simple, documented adult thresholds below purely so a clinician can
 * review sooner — they are NOT a clinical score (no NEWS2/ESI clinical
 * decision is computed) and the triage priority is entered by the
 * triage clinician, never derived by the system.
 */

/* ---------------- roles ---------------- */

/** Global platform roles that may use the hospital-operations modules. */
export function canUseHospitalOps(globalRole: string): boolean {
  return ["admin", "manager", "pharmacist"].includes(globalRole);
}

/**
 * Organization roles allowed to write clinical records (triage, vitals,
 * MAR). Branch-scoped staff (nurses/technicians) are included; auditors
 * and compliance reviewers are read-only elsewhere and excluded here.
 */
export const HOSPITAL_CLINICAL_WRITER_ORG_ROLES = [
  "owner", "org_admin", "clinical_lead", "operations_manager", "staff",
] as const;

/** Organization roles allowed to write facility records (assets etc.). */
export const HOSPITAL_FACILITY_WRITER_ORG_ROLES = [
  "owner", "org_admin", "operations_manager", "staff",
] as const;

/** Organization roles allowed to manage staff credentials/training. */
export const HOSPITAL_CREDENTIAL_WRITER_ORG_ROLES = [
  "owner", "org_admin", "operations_manager", "compliance_officer",
] as const;

export function orgRoleAllowed(allowed: readonly string[], organizationRole: string | null | undefined): boolean {
  return !!organizationRole && allowed.includes(organizationRole);
}

/* ---------------- emergency triage ---------------- */

export const TRIAGE_STATUSES = [
  "waiting", "in_treatment", "admitted", "discharged", "transferred", "left_without_being_seen",
] as const;
export type TriageStatus = (typeof TRIAGE_STATUSES)[number];

const TRIAGE_TRANSITIONS: Record<TriageStatus, readonly TriageStatus[]> = {
  waiting: ["in_treatment", "transferred", "left_without_being_seen"],
  in_treatment: ["admitted", "discharged", "transferred", "left_without_being_seen"],
  admitted: [],
  discharged: [],
  transferred: [],
  left_without_being_seen: [],
};

export function canTransitionTriage(from: string, to: string): boolean {
  return (TRIAGE_TRANSITIONS[from as TriageStatus] ?? []).includes(to as TriageStatus);
}

export function isTriageOpen(status: string): boolean {
  return status === "waiting" || status === "in_treatment";
}

/** ESI-style priority entered by the triage clinician: 1 = most urgent. */
export function isValidTriagePriority(priority: number): boolean {
  return Number.isInteger(priority) && priority >= 1 && priority <= 5;
}

/**
 * Default maximum waiting minutes per priority before the queue flags a
 * breach for clinician review. Operational defaults only — a facility
 * must confirm its own targets; the flag never reorders care by itself.
 */
export const TRIAGE_WAIT_TARGET_MINUTES: Record<number, number> = {
  1: 0, 2: 10, 3: 30, 4: 60, 5: 120,
};

export function triageWaitMinutes(arrivedAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - arrivedAt.getTime()) / 60_000));
}

export function isTriageWaitBreached(priority: number, arrivedAt: Date, now: Date, status: string): boolean {
  if (status !== "waiting") return false;
  const target = TRIAGE_WAIT_TARGET_MINUTES[priority];
  if (target === undefined) return false;
  return triageWaitMinutes(arrivedAt, now) > target;
}

/**
 * Queue order: open cases first, then priority (1 first), then longest
 * waiting (earliest arrival). Closed cases keep arrival order at the end.
 */
export function compareTriageQueue(
  a: { status: string; priority: number; arrivedAt: Date },
  b: { status: string; priority: number; arrivedAt: Date },
): number {
  const openDelta = Number(isTriageOpen(b.status)) - Number(isTriageOpen(a.status));
  if (openDelta !== 0) return openDelta;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.arrivedAt.getTime() - b.arrivedAt.getTime();
}

/* ---------------- vital-sign observations ---------------- */

export interface VitalSigns {
  systolicBp?: number | null;
  diastolicBp?: number | null;
  heartRate?: number | null;
  respiratoryRate?: number | null;
  spo2Percent?: number | null;
  temperatureC?: number | null;
  glucoseMgDl?: number | null;
  painScore?: number | null;
}

/**
 * Plausibility ranges for data entry (rejects typos such as SpO2 950).
 * These are entry guards, not clinical thresholds.
 */
export const VITAL_ENTRY_RANGES: Record<keyof VitalSigns, { min: number; max: number }> = {
  systolicBp: { min: 40, max: 300 },
  diastolicBp: { min: 20, max: 200 },
  heartRate: { min: 20, max: 250 },
  respiratoryRate: { min: 4, max: 80 },
  spo2Percent: { min: 50, max: 100 },
  temperatureC: { min: 30, max: 45 },
  glucoseMgDl: { min: 20, max: 1000 },
  painScore: { min: 0, max: 10 },
};

export function validateVitalSigns(vitals: VitalSigns): string | null {
  const present = (Object.keys(VITAL_ENTRY_RANGES) as Array<keyof VitalSigns>)
    .filter(key => vitals[key] !== undefined && vitals[key] !== null);
  if (!present.length) return "at_least_one_vital_required";
  for (const key of present) {
    const value = vitals[key] as number;
    const range = VITAL_ENTRY_RANGES[key];
    if (!Number.isFinite(value) || value < range.min || value > range.max) {
      return `vital_out_of_entry_range:${key}`;
    }
  }
  if (vitals.systolicBp != null && vitals.diastolicBp != null && vitals.diastolicBp >= vitals.systolicBp) {
    return "diastolic_must_be_below_systolic";
  }
  if (vitals.painScore != null && !Number.isInteger(vitals.painScore)) return "pain_score_must_be_integer";
  return null;
}

/**
 * Simple documented adult review thresholds. A flag means "show this to
 * a clinician promptly", nothing more; pediatric/pregnancy ranges differ
 * and facilities must apply their own clinical judgement and protocols.
 */
export function abnormalVitalFlags(vitals: VitalSigns): string[] {
  const flags: string[] = [];
  if (vitals.systolicBp != null && (vitals.systolicBp < 90 || vitals.systolicBp > 180)) flags.push("systolic_bp");
  if (vitals.diastolicBp != null && (vitals.diastolicBp < 50 || vitals.diastolicBp > 110)) flags.push("diastolic_bp");
  if (vitals.heartRate != null && (vitals.heartRate < 50 || vitals.heartRate > 120)) flags.push("heart_rate");
  if (vitals.respiratoryRate != null && (vitals.respiratoryRate < 10 || vitals.respiratoryRate > 24)) flags.push("respiratory_rate");
  if (vitals.spo2Percent != null && vitals.spo2Percent < 94) flags.push("spo2");
  if (vitals.temperatureC != null && (vitals.temperatureC < 35.5 || vitals.temperatureC > 38.5)) flags.push("temperature");
  if (vitals.glucoseMgDl != null && (vitals.glucoseMgDl < 70 || vitals.glucoseMgDl > 250)) flags.push("glucose");
  if (vitals.painScore != null && vitals.painScore >= 7) flags.push("pain");
  return flags;
}

/* ---------------- medication administration record (MAR) ---------------- */

export const MAR_STATUSES = ["scheduled", "given", "held", "refused", "missed", "cancelled"] as const;
export type MarStatus = (typeof MAR_STATUSES)[number];

const MAR_TRANSITIONS: Record<MarStatus, readonly MarStatus[]> = {
  scheduled: ["given", "held", "refused", "missed", "cancelled"],
  given: [],
  held: [],
  refused: [],
  missed: [],
  cancelled: [],
};

export function canTransitionMar(from: string, to: string): boolean {
  return (MAR_TRANSITIONS[from as MarStatus] ?? []).includes(to as MarStatus);
}

/**
 * Five-rights confirmation required before a dose can be recorded as
 * given: right patient, medication, dose, route and time. The system
 * records the administering clinician's confirmation; it does not check
 * the prescription itself.
 */
export interface FiveRights {
  rightPatient: boolean;
  rightMedication: boolean;
  rightDose: boolean;
  rightRoute: boolean;
  rightTime: boolean;
}

export function fiveRightsComplete(rights: FiveRights | null | undefined): boolean {
  return !!rights && rights.rightPatient && rights.rightMedication && rights.rightDose
    && rights.rightRoute && rights.rightTime;
}

/** A scheduled dose is overdue once its due time has passed (grace 0). */
export function isMarOverdue(status: string, scheduledAt: Date, now: Date): boolean {
  return status === "scheduled" && scheduledAt.getTime() < now.getTime();
}

/* ---------------- facility assets & maintenance ---------------- */

export const ASSET_STATUSES = ["in_service", "under_maintenance", "out_of_service", "retired"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

const ASSET_TRANSITIONS: Record<AssetStatus, readonly AssetStatus[]> = {
  in_service: ["under_maintenance", "out_of_service", "retired"],
  under_maintenance: ["in_service", "out_of_service", "retired"],
  out_of_service: ["under_maintenance", "in_service", "retired"],
  retired: [],
};

export function canTransitionAsset(from: string, to: string): boolean {
  return (ASSET_TRANSITIONS[from as AssetStatus] ?? []).includes(to as AssetStatus);
}

export const MAINTENANCE_TICKET_STATUSES = ["open", "in_progress", "resolved", "closed", "cancelled"] as const;
export type MaintenanceTicketStatus = (typeof MAINTENANCE_TICKET_STATUSES)[number];

const TICKET_TRANSITIONS: Record<MaintenanceTicketStatus, readonly MaintenanceTicketStatus[]> = {
  open: ["in_progress", "cancelled"],
  in_progress: ["resolved", "cancelled"],
  resolved: ["closed", "in_progress"],
  closed: [],
  cancelled: [],
};

export function canTransitionMaintenanceTicket(from: string, to: string): boolean {
  return (TICKET_TRANSITIONS[from as MaintenanceTicketStatus] ?? []).includes(to as MaintenanceTicketStatus);
}

/** Due-date state for calibration / preventive maintenance / credentials. */
export type DueState = "overdue" | "due_soon" | "ok" | "not_scheduled";

export function dueState(dueAt: Date | null | undefined, now: Date, soonDays = 30): DueState {
  if (!dueAt) return "not_scheduled";
  const diffMs = dueAt.getTime() - now.getTime();
  if (diffMs < 0) return "overdue";
  if (diffMs <= soonDays * 86_400_000) return "due_soon";
  return "ok";
}

/* ---------------- cold chain ---------------- */

export function validateColdChainRange(minC: number, maxC: number): string | null {
  if (!Number.isFinite(minC) || !Number.isFinite(maxC)) return "cold_chain_range_invalid";
  if (minC < -100 || maxC > 60) return "cold_chain_range_out_of_entry_bounds";
  if (minC >= maxC) return "cold_chain_min_must_be_below_max";
  return null;
}

/** Excursion = recorded temperature outside the unit's configured range. */
export function isColdChainExcursion(temperatureC: number, minC: number, maxC: number): boolean {
  return temperatureC < minC || temperatureC > maxC;
}

/* ---------------- medical waste ---------------- */

export const MEDICAL_WASTE_CATEGORIES = [
  "infectious", "sharps", "pharmaceutical", "chemical", "pathological", "general",
] as const;
export type MedicalWasteCategory = (typeof MEDICAL_WASTE_CATEGORIES)[number];

export const MEDICAL_WASTE_STATUSES = ["stored", "ready_for_pickup", "collected", "disposed"] as const;
export type MedicalWasteStatus = (typeof MEDICAL_WASTE_STATUSES)[number];

const WASTE_TRANSITIONS: Record<MedicalWasteStatus, readonly MedicalWasteStatus[]> = {
  stored: ["ready_for_pickup", "collected"],
  ready_for_pickup: ["collected"],
  collected: ["disposed"],
  disposed: [],
};

export function canTransitionMedicalWaste(from: string, to: string): boolean {
  return (WASTE_TRANSITIONS[from as MedicalWasteStatus] ?? []).includes(to as MedicalWasteStatus);
}

/* ---------------- staff credentials / training ---------------- */

export const CREDENTIAL_TYPES = [
  "professional_license", "board_certification", "bls", "acls", "infection_control_training",
  "fire_safety_training", "other_training", "other",
] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export function credentialExpiryState(expiresAt: Date | null | undefined, now: Date): DueState {
  return dueState(expiresAt, now, 60);
}
