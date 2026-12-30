/**
 * Pure pharmacy-operations policy (0070).
 *
 * Medora ships NO invented clinical knowledge base: screening only applies
 * rules a local pharmacist has entered and verified with a source reference
 * (EG/SA/OM formularies and schedules differ and must be confirmed locally).
 * These helpers decide blocking/warning, refill timing, stocktake variance,
 * controlled-register balances, recall disposition and supplier-invoice
 * three-way matching deterministically so routers stay thin.
 */

export const PHARMACY_TYPES = [
  "independent", "chain_branch", "hospital_inpatient", "hospital_outpatient",
  "specialty", "online", "mail_order", "compounding", "central_fill",
  "long_term_care", "distributor", "veterinary", "other",
] as const;
export type PharmacyType = (typeof PHARMACY_TYPES)[number];

export const PHARMACY_COUNTRIES = {
  EG: { currencyCode: "EGP", currencyDecimals: 2, timezone: "Africa/Cairo", locale: "ar-EG" },
  SA: { currencyCode: "SAR", currencyDecimals: 2, timezone: "Asia/Riyadh", locale: "ar-SA" },
  OM: { currencyCode: "OMR", currencyDecimals: 3, timezone: "Asia/Muscat", locale: "ar-OM" },
} as const;
export type PharmacyCountry = keyof typeof PHARMACY_COUNTRIES;

export function pharmacyCountryDefaults(countryCode: string) {
  const code = countryCode.toUpperCase() as PharmacyCountry;
  return PHARMACY_COUNTRIES[code] ?? null;
}

/** Services each pharmacy type can switch on; configuration, not a claim
 * that a licence for the service exists — the branch profile records the
 * locally verified licence separately. */
export const PHARMACY_TYPE_SERVICES: Record<PharmacyType, readonly string[]> = {
  independent: ["pos", "dispensing", "refills", "counselling", "delivery", "screening", "vaccination", "mtm"],
  chain_branch: ["pos", "dispensing", "refills", "counselling", "delivery", "inter_branch_transfer", "central_procurement", "screening", "vaccination", "mtm"],
  hospital_inpatient: ["ward_stock", "unit_dose", "iv_compounding", "clinical_pharmacy", "formulary", "controlled_register", "antimicrobial_stewardship_record"],
  hospital_outpatient: ["dispensing", "refills", "counselling", "specialty", "insurance", "mtm", "vaccination"],
  specialty: ["dispensing", "prior_authorization", "cold_chain", "adherence", "mtm", "delivery"],
  online: ["e_prescription_intake", "dispensing", "delivery", "telepharmacy", "refills"],
  mail_order: ["dispensing", "refills", "delivery", "adherence", "cold_chain"],
  compounding: ["sterile_compounding", "non_sterile_compounding", "quality_check", "labelling"],
  central_fill: ["central_dispensing", "inter_branch_transfer", "blister_packaging", "delivery"],
  long_term_care: ["blister_packaging", "refill_synchronization", "medication_review", "delivery"],
  distributor: ["procurement", "warehousing", "cold_chain", "inter_branch_transfer", "recall"],
  veterinary: ["dispensing", "compounding", "counselling"],
  other: ["dispensing"],
};

export type ScheduleClass = "otc" | "rx" | "controlled" | "narcotic" | "restricted";

export interface DispenseSafetyInput {
  scheduleClass: ScheduleClass;
  requiresPrescription: boolean;
  hasPrescriptionEvidence: boolean;
  hasPatient: boolean;
  actorRole: string;
  witnessUserId?: number | null;
  actorUserId: number;
  overrideReason?: string | null;
}

export interface DispenseSafetyDecision {
  allowed: boolean;
  requiresOverride: boolean;
  reason: string;
}

/**
 * Rx/restricted items need prescription evidence (eRx, confirmed intake or
 * a recorded prescription id) or a pharmacist/manager/admin override with a
 * reason. Controlled/narcotic items additionally need an identified patient
 * and a witness different from the dispenser; they are never overridable
 * without prescription evidence.
 */
export function assessDispenseSafety(input: DispenseSafetyInput): DispenseSafetyDecision {
  const controlled = input.scheduleClass === "controlled" || input.scheduleClass === "narcotic";
  const rx = controlled || input.scheduleClass === "rx" || input.scheduleClass === "restricted" || input.requiresPrescription;
  if (controlled) {
    if (!input.hasPrescriptionEvidence) {
      return { allowed: false, requiresOverride: false, reason: "Controlled/narcotic dispensing requires prescription evidence" };
    }
    if (!input.hasPatient) {
      return { allowed: false, requiresOverride: false, reason: "Controlled/narcotic dispensing requires an identified patient" };
    }
    if (!input.witnessUserId || input.witnessUserId === input.actorUserId) {
      return { allowed: false, requiresOverride: false, reason: "Controlled/narcotic dispensing requires a witness different from the dispenser" };
    }
    return { allowed: true, requiresOverride: false, reason: "Controlled requirements satisfied" };
  }
  if (rx && !input.hasPrescriptionEvidence) {
    const canOverride = ["admin", "manager", "pharmacist"].includes(input.actorRole)
      && Boolean(input.overrideReason && input.overrideReason.trim().length >= 5);
    return canOverride
      ? { allowed: true, requiresOverride: true, reason: "Prescription-only item dispensed under recorded pharmacist override" }
      : { allowed: false, requiresOverride: true, reason: "Prescription-only item requires prescription evidence or a pharmacist override with reason" };
  }
  return { allowed: true, requiresOverride: false, reason: "No prescription gate" };
}

export type ScreeningSeverity = "info" | "warning" | "major" | "contraindicated";
export interface ScreeningRule {
  ruleType: "allergy" | "interaction" | "duplicate_therapy" | "contraindication" | "pregnancy" | "renal" | "hepatic";
  leftCode: string;
  rightCode?: string | null;
  severity: ScreeningSeverity;
  messageAr: string;
  active: boolean;
  verified: boolean;
}
export interface ScreeningContext {
  allergyCodes: readonly string[];
  conditionCodes: readonly string[];
  currentIngredientCodes: readonly string[];
  currentTherapeuticGroups: readonly string[];
  pregnancyStatus: string;
  renalImpairment: boolean;
  hepaticImpairment: boolean;
}
export interface ScreeningCandidate {
  ingredientCodes: readonly string[];
  therapeuticGroup?: string | null;
}
export interface ScreeningFinding {
  ruleType: ScreeningRule["ruleType"];
  severity: ScreeningSeverity;
  messageAr: string;
  blocking: boolean;
}

const norm = (value: string) => value.trim().toLowerCase();
const has = (list: readonly string[], code: string) => list.map(norm).includes(norm(code));

/** Apply only active, locally verified rules. Unverified rules never fire,
 * so an empty rule set honestly means "no screening knowledge configured",
 * not "safe". */
export function screenMedication(
  rules: readonly ScreeningRule[],
  context: ScreeningContext,
  candidate: ScreeningCandidate,
): { findings: ScreeningFinding[]; blocking: boolean; configured: boolean } {
  const usable = rules.filter(rule => rule.active && rule.verified);
  const findings: ScreeningFinding[] = [];
  for (const rule of usable) {
    let hit = false;
    if (rule.ruleType === "allergy") {
      hit = has(context.allergyCodes, rule.leftCode) && has(candidate.ingredientCodes, rule.leftCode);
    } else if (rule.ruleType === "interaction" && rule.rightCode) {
      hit = (has(candidate.ingredientCodes, rule.leftCode) && has(context.currentIngredientCodes, rule.rightCode))
        || (has(candidate.ingredientCodes, rule.rightCode) && has(context.currentIngredientCodes, rule.leftCode));
    } else if (rule.ruleType === "duplicate_therapy") {
      hit = Boolean(candidate.therapeuticGroup)
        && norm(candidate.therapeuticGroup!) === norm(rule.leftCode)
        && has(context.currentTherapeuticGroups, rule.leftCode);
    } else if (rule.ruleType === "contraindication") {
      hit = has(context.conditionCodes, rule.leftCode)
        && (!rule.rightCode || has(candidate.ingredientCodes, rule.rightCode));
    } else if (rule.ruleType === "pregnancy") {
      hit = ["pregnant", "breastfeeding"].includes(context.pregnancyStatus)
        && has(candidate.ingredientCodes, rule.leftCode);
    } else if (rule.ruleType === "renal") {
      hit = context.renalImpairment && has(candidate.ingredientCodes, rule.leftCode);
    } else if (rule.ruleType === "hepatic") {
      hit = context.hepaticImpairment && has(candidate.ingredientCodes, rule.leftCode);
    }
    if (hit) {
      findings.push({
        ruleType: rule.ruleType,
        severity: rule.severity,
        messageAr: rule.messageAr,
        blocking: rule.severity === "contraindicated" || rule.severity === "major",
      });
    }
  }
  return { findings, blocking: findings.some(finding => finding.blocking), configured: usable.length > 0 };
}

export function refillDueDate(lastDispensedAt: Date, daysSupply: number): Date {
  if (!Number.isInteger(daysSupply) || daysSupply <= 0) throw new Error("daysSupply must be a positive integer");
  return new Date(lastDispensedAt.getTime() + daysSupply * 86_400_000);
}

export function refillState(input: {
  nextDueAt: Date;
  refillsAuthorized: number;
  refillsUsed: number;
  status: string;
  now?: Date;
}): "due" | "overdue" | "upcoming" | "exhausted" | "inactive" {
  if (input.status !== "active") return "inactive";
  if (input.refillsUsed >= input.refillsAuthorized && input.refillsAuthorized >= 0 && input.refillsUsed > 0) return "exhausted";
  if (input.refillsAuthorized === 0 && input.refillsUsed > 0) return "exhausted";
  const now = input.now ?? new Date();
  const days = (input.nextDueAt.getTime() - now.getTime()) / 86_400_000;
  if (days < -3) return "overdue";
  if (days <= 3) return "due";
  return "upcoming";
}

/** Proportion of days covered, capped at 100; null when not measurable. */
export function adherencePercent(daysSupplyTotal: number, periodDays: number): number | null {
  if (!Number.isFinite(daysSupplyTotal) || !Number.isFinite(periodDays) || periodDays <= 0 || daysSupplyTotal < 0) return null;
  return Math.min(100, Math.round((daysSupplyTotal / periodDays) * 100));
}

export function stocktakeVariance(expected: number, counted: number) {
  const variance = Math.round((counted - expected) * 1000) / 1000;
  return { variance, requiresReason: variance !== 0, direction: variance > 0 ? "over" : variance < 0 ? "short" : "exact" } as const;
}

export function controlledBalance(previousBalance: number, quantityDelta: number): number {
  const balance = Math.round((previousBalance + quantityDelta) * 1000) / 1000;
  if (balance < -1e-9) throw new Error("Controlled register balance cannot go negative");
  return Math.max(0, balance);
}

export function canTransitionDispensingQueue(from: string, to: string): boolean {
  const allowed: Record<string, readonly string[]> = {
    received: ["in_preparation", "cancelled"],
    in_preparation: ["pending_final_check", "cancelled"],
    pending_final_check: ["ready", "in_preparation", "cancelled"],
    ready: ["will_call", "out_for_delivery", "picked_up", "cancelled"],
    will_call: ["picked_up", "out_for_delivery", "cancelled"],
    out_for_delivery: ["delivered", "will_call"],
    picked_up: [],
    delivered: [],
    cancelled: [],
  };
  return (allowed[from] ?? []).includes(to);
}

export function canTransitionRecall(from: string, to: string): boolean {
  const allowed: Record<string, readonly string[]> = {
    open: ["quarantined", "cancelled"],
    quarantined: ["notifying", "disposition", "cancelled"],
    notifying: ["disposition", "closed"],
    disposition: ["closed"],
    closed: [],
    cancelled: [],
  };
  return (allowed[from] ?? []).includes(to);
}

export function canTransitionWardRequest(from: string, to: string): boolean {
  const allowed: Record<string, readonly string[]> = {
    requested: ["approved", "rejected", "cancelled"],
    approved: ["preparing", "issued", "cancelled"],
    preparing: ["issued", "cancelled"],
    issued: ["received"],
    received: [],
    rejected: [],
    cancelled: [],
  };
  return (allowed[from] ?? []).includes(to);
}

export function canTransitionServiceBooking(from: string, to: string): boolean {
  const allowed: Record<string, readonly string[]> = {
    requested: ["scheduled", "cancelled"],
    scheduled: ["checked_in", "cancelled", "no_show"],
    checked_in: ["completed", "cancelled"],
    completed: [],
    cancelled: [],
    no_show: ["scheduled"],
  };
  return (allowed[from] ?? []).includes(to);
}

/** Three-way match: PO total vs goods-receipt value vs supplier invoice. */
export function threeWayMatch(input: {
  purchaseOrderTotal: number | null;
  goodsReceiptValue: number | null;
  invoiceTotal: number;
  tolerance?: number;
}) {
  const tolerance = input.tolerance ?? 0.01;
  const references = [input.purchaseOrderTotal, input.goodsReceiptValue].filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  if (!references.length) {
    return { status: "variance" as const, matchedAmount: null, varianceAmount: null, reason: "No purchase order or goods receipt to match against" };
  }
  const matchedAmount = Math.min(...references);
  const varianceAmount = Math.round((input.invoiceTotal - matchedAmount) * 1000) / 1000;
  const within = references.every(reference => Math.abs(input.invoiceTotal - reference) <= tolerance);
  return {
    status: within ? ("matched" as const) : ("variance" as const),
    matchedAmount,
    varianceAmount,
    reason: within ? "Invoice matches purchase order and goods receipt" : "Invoice differs from purchase order / goods receipt value",
  };
}

export function expiryBucket(expiryDate: Date, now = new Date()): "expired" | "within_30_days" | "within_90_days" | "ok" {
  const days = (expiryDate.getTime() - now.getTime()) / 86_400_000;
  if (days < 0) return "expired";
  if (days <= 30) return "within_30_days";
  if (days <= 90) return "within_90_days";
  return "ok";
}

export function substitutionAllowed(input: {
  equivalenceVerified: boolean;
  prescriberConsent: boolean;
  patientConsent: boolean;
  prescriptionAllowsSubstitution: boolean;
}): { allowed: boolean; reason: string } {
  if (!input.equivalenceVerified) return { allowed: false, reason: "Equivalence must be verified by a pharmacist first" };
  if (!input.prescriptionAllowsSubstitution && !input.prescriberConsent) {
    return { allowed: false, reason: "Prescriber consent is required when substitution is not allowed on the prescription" };
  }
  if (!input.patientConsent) return { allowed: false, reason: "Patient consent is required for substitution" };
  return { allowed: true, reason: "Substitution requirements satisfied" };
}
