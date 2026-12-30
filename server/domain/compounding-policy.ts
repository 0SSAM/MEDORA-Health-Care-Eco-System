/**
 * Compounding policy: BOM preparation lifecycle, sterile-preparation
 * tracking rules and component quantity math.
 *
 * BOMs live in the enterprise ERP tables (erp_boms / erp_bom_lines,
 * migration 0047). A preparation is one physical batch made from an
 * approved BOM: planned -> in_preparation (stock deducted FEFO at this
 * step) -> pending_check -> released (checker != preparer) ->
 * dispensed / expired. Rejection after deduction does NOT silently
 * restock: deducted components are consumed by the failed batch and the
 * allocation rows remain the audit trail.
 */

export const PREPARATION_STATUSES = [
  "planned", "in_preparation", "pending_check", "released",
  "rejected", "dispensed", "expired", "cancelled",
] as const;
export type PreparationStatus = (typeof PREPARATION_STATUSES)[number];

const TRANSITIONS: Record<PreparationStatus, readonly PreparationStatus[]> = {
  planned: ["in_preparation", "cancelled"],
  in_preparation: ["pending_check", "rejected"],
  pending_check: ["released", "rejected"],
  released: ["dispensed", "expired"],
  rejected: [],
  dispensed: [],
  expired: [],
  cancelled: [],
};

export function allowedPreparationTransitions(from: string): readonly PreparationStatus[] {
  return TRANSITIONS[from as PreparationStatus] ?? [];
}
export function canTransitionPreparation(from: string, to: string): boolean {
  return allowedPreparationTransitions(from).includes(to as PreparationStatus);
}

/** Roles allowed to create/prepare/check compounding batches. */
export function canCompound(role: string): boolean {
  return ["admin", "manager", "pharmacist"].includes(role);
}

/** Required component quantity for `batchCount` batches incl. scrap %. */
export function requiredComponentQuantity(lineQuantity: number, scrapPercent: number, batchCount: number): number {
  if (!Number.isFinite(lineQuantity) || lineQuantity <= 0) throw new Error("BOM line quantity must be positive");
  if (!Number.isFinite(scrapPercent) || scrapPercent < 0 || scrapPercent > 100) throw new Error("Scrap percent out of range");
  if (!Number.isFinite(batchCount) || batchCount <= 0) throw new Error("Batch count must be positive");
  return Math.round(lineQuantity * batchCount * (1 + scrapPercent / 100) * 1000) / 1000;
}

/**
 * Beyond-use date (BUD) must be in the future at planning time. No
 * regulatory BUD limit is invented here: the pharmacist sets the BUD per
 * the applicable standard; the system only enforces sanity + expiry
 * flagging after it passes.
 */
export function validateBeyondUseDate(bud: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(bud.getTime())) return "beyond_use_date_invalid";
  if (bud.getTime() <= now.getTime()) return "beyond_use_date_must_be_future";
  return null;
}

export function isPastBeyondUseDate(bud: Date, now: Date = new Date()): boolean {
  return bud.getTime() <= now.getTime();
}

/**
 * Release gate: a checker different from the preparer is always
 * required (sterile or not) — four-eyes principle for compounded
 * batches. Returns an error code or null when release may proceed.
 */
export function releaseGate(input: {
  status: string;
  preparedByUserId: number | null;
  checkerUserId: number;
  beyondUseDate: Date;
  now?: Date;
}): string | null {
  if (input.status !== "pending_check") return "preparation_not_pending_check";
  if (!input.preparedByUserId) return "preparer_not_recorded";
  if (input.preparedByUserId === input.checkerUserId) return "checker_must_differ_from_preparer";
  if (isPastBeyondUseDate(input.beyondUseDate, input.now)) return "beyond_use_date_passed";
  return null;
}

/** Appeal lifecycle (internal only; external submission NOT_CONFIGURED). */
export const APPEAL_STATUSES = ["draft", "submitted", "under_review", "accepted", "rejected", "withdrawn"] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];
const APPEAL_TRANSITIONS: Record<AppealStatus, readonly AppealStatus[]> = {
  // "submitted" here means submitted internally for review; it is NOT a
  // payer submission (credential gate stays not_configured).
  draft: ["submitted", "withdrawn"],
  submitted: ["under_review", "withdrawn"],
  under_review: ["accepted", "rejected", "withdrawn"],
  accepted: [],
  rejected: [],
  withdrawn: [],
};
export function canTransitionAppeal(from: string, to: string): boolean {
  return (APPEAL_TRANSITIONS[from as AppealStatus] ?? []).includes(to as AppealStatus);
}
/** Only decided/denied claims can be appealed. */
export function canAppealClaim(claimStatus: string): boolean {
  return ["rejected", "partially_approved", "approved"].includes(claimStatus);
}
