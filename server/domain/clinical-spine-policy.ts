/**
 * Phase 4 clinical spine policy: pure rules for the visit/encounter created at
 * appointment check-in, lab/radiology orders placed from an encounter, result
 * entry, and referrals. Persistence, scope checks, encryption, and audit live
 * in the egypt-healthcare router; this module only decides what is permitted.
 */

export type ClinicalOrganizationRole =
  | "owner"
  | "org_admin"
  | "compliance_officer"
  | "clinical_lead"
  | "operations_manager"
  | "staff"
  | "auditor";

export type EncounterStatus =
  | "scheduled"
  | "arrived"
  | "in_progress"
  | "referred"
  | "admitted"
  | "discharged"
  | "cancelled";

export type ClinicalOrderStatus = "requested" | "scheduled" | "in_progress" | "resulted" | "cancelled";

export type ClinicalOrderType = "lab" | "radiology" | "medication" | "procedure" | "referral";

/** Roles that may place clinical orders and create referrals. */
export const CLINICAL_ORDER_WRITER_ROLES: readonly ClinicalOrganizationRole[] = [
  "owner",
  "org_admin",
  "clinical_lead",
];

/**
 * Roles that may record a lab/radiology result. Branch-scoped staff (lab and
 * radiology technicians) are included; auditors and operations roles are not.
 */
export const CLINICAL_RESULT_WRITER_ROLES: readonly ClinicalOrganizationRole[] = [
  "owner",
  "org_admin",
  "clinical_lead",
  "staff",
];

/**
 * Roles that may view a decrypted lab/radiology result. Compliance may review
 * results; auditors and operations roles may not. Every view is audit-logged
 * by the router.
 */
export const CLINICAL_RESULT_VIEWER_ROLES: readonly ClinicalOrganizationRole[] = [
  "owner",
  "org_admin",
  "clinical_lead",
  "compliance_officer",
  "staff",
];

export function canPlaceClinicalOrder(organizationRole: string | null | undefined) {
  return CLINICAL_ORDER_WRITER_ROLES.includes(organizationRole as ClinicalOrganizationRole);
}

export function canRecordClinicalResult(organizationRole: string | null | undefined) {
  return CLINICAL_RESULT_WRITER_ROLES.includes(organizationRole as ClinicalOrganizationRole);
}

export function canViewClinicalResult(organizationRole: string | null | undefined) {
  return CLINICAL_RESULT_VIEWER_ROLES.includes(organizationRole as ClinicalOrganizationRole);
}

/** Referral creation follows the same clinical authority as ordering. */
export function canCreateReferral(organizationRole: string | null | undefined) {
  return canPlaceClinicalOrder(organizationRole);
}

/**
 * Orders and referrals may only be attached to a visit that has started and
 * has not ended: the patient arrived (check-in) or is being seen.
 */
export function isEncounterOpenForClinicalWork(status: EncounterStatus) {
  return status === "arrived" || status === "in_progress";
}

/** A result can be entered once, while the order is still outstanding. */
export function canRecordResultForOrderStatus(status: ClinicalOrderStatus) {
  return status === "requested" || status === "scheduled" || status === "in_progress";
}

/** A stored result may be viewed only once the order has been resulted. */
export function canViewResultForOrderStatus(status: ClinicalOrderStatus) {
  return status === "resulted";
}

/** Only lab and radiology orders accept result entry in this increment. */
export function isResultableOrderType(orderType: ClinicalOrderType) {
  return orderType === "lab" || orderType === "radiology";
}

/** A referral may target another branch, never the branch it originates from. */
export function isValidReferralTargetBranch(fromBranchId: number, toBranchId: number | null | undefined) {
  return toBranchId === null || toBranchId === undefined || toBranchId !== fromBranchId;
}
