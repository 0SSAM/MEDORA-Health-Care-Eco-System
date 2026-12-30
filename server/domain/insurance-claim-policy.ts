/**
 * Insurance claim lifecycle (P1 consolidation).
 *
 * System of record: `insurance_claims` + `insurance_claim_lines`
 * (egyptHealthcare router), which is also where POS/unified dispensing
 * writes draft claims. `insurance_requests` remains the eligibility /
 * pre-authorization draft surface and `insuranceExecution` only tracks
 * payer-connector readiness; neither submits externally while the
 * credential gate is not production_ready.
 */

export const CLAIM_STATUSES = [
  "draft",
  "ready",
  "submitted",
  "received",
  "under_review",
  "approved",
  "partially_approved",
  "rejected",
  "appealed",
  "paid",
  "reconciled",
  "cancelled",
] as const;

export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

const TRANSITIONS: Record<ClaimStatus, readonly ClaimStatus[]> = {
  draft: ["ready", "cancelled"],
  ready: ["draft", "submitted", "cancelled"],
  submitted: ["received", "rejected"],
  received: ["under_review", "approved", "partially_approved", "rejected"],
  under_review: ["approved", "partially_approved", "rejected"],
  approved: ["paid", "appealed"],
  partially_approved: ["paid", "appealed"],
  rejected: ["appealed", "cancelled"],
  appealed: ["under_review", "approved", "partially_approved", "rejected"],
  paid: ["reconciled"],
  reconciled: [],
  cancelled: [],
};

/** States that assert something happened at the payer; gated on credentials. */
export const EXTERNAL_CLAIM_STATUSES: readonly ClaimStatus[] = [
  "submitted",
  "received",
  "under_review",
  "approved",
  "partially_approved",
  "paid",
  "reconciled",
];

export function allowedClaimTransitions(from: string): readonly ClaimStatus[] {
  return TRANSITIONS[from as ClaimStatus] ?? [];
}

export function canTransitionClaim(from: string, to: string): boolean {
  return allowedClaimTransitions(from).includes(to as ClaimStatus);
}
