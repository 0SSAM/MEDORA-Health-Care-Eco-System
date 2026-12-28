import { describe, expect, it } from "vitest";
import {
  canCreateReferral,
  canPlaceClinicalOrder,
  canRecordClinicalResult,
  canRecordResultForOrderStatus,
  canViewClinicalResult,
  canViewResultForOrderStatus,
  isEncounterOpenForClinicalWork,
  isResultableOrderType,
  isValidReferralTargetBranch,
} from "./clinical-spine-policy";

describe("clinical spine policy", () => {
  it("limits ordering and referrals to clinical authority roles", () => {
    for (const role of ["owner", "org_admin", "clinical_lead"]) {
      expect(canPlaceClinicalOrder(role)).toBe(true);
      expect(canCreateReferral(role)).toBe(true);
    }
    for (const role of ["compliance_officer", "operations_manager", "staff", "auditor", null, undefined, ""]) {
      expect(canPlaceClinicalOrder(role)).toBe(false);
      expect(canCreateReferral(role)).toBe(false);
    }
  });

  it("lets branch staff record results but not auditors or operations roles", () => {
    for (const role of ["owner", "org_admin", "clinical_lead", "staff"]) {
      expect(canRecordClinicalResult(role)).toBe(true);
    }
    for (const role of ["compliance_officer", "operations_manager", "auditor", null, undefined]) {
      expect(canRecordClinicalResult(role)).toBe(false);
    }
  });

  it("lets clinical and compliance roles view results but not auditors or operations roles", () => {
    for (const role of ["owner", "org_admin", "clinical_lead", "compliance_officer", "staff"]) {
      expect(canViewClinicalResult(role)).toBe(true);
    }
    for (const role of ["operations_manager", "auditor", null, undefined, ""]) {
      expect(canViewClinicalResult(role)).toBe(false);
    }
  });

  it("only allows viewing a result once the order is resulted", () => {
    expect(canViewResultForOrderStatus("resulted")).toBe(true);
    for (const status of ["requested", "scheduled", "in_progress", "cancelled"] as const) {
      expect(canViewResultForOrderStatus(status)).toBe(false);
    }
  });

  it("only allows clinical work on arrived or in-progress encounters", () => {
    expect(isEncounterOpenForClinicalWork("arrived")).toBe(true);
    expect(isEncounterOpenForClinicalWork("in_progress")).toBe(true);
    for (const status of ["scheduled", "referred", "admitted", "discharged", "cancelled"] as const) {
      expect(isEncounterOpenForClinicalWork(status)).toBe(false);
    }
  });

  it("accepts a result only while a lab/radiology order is outstanding", () => {
    for (const status of ["requested", "scheduled", "in_progress"] as const) {
      expect(canRecordResultForOrderStatus(status)).toBe(true);
    }
    expect(canRecordResultForOrderStatus("resulted")).toBe(false);
    expect(canRecordResultForOrderStatus("cancelled")).toBe(false);
    expect(isResultableOrderType("lab")).toBe(true);
    expect(isResultableOrderType("radiology")).toBe(true);
    for (const orderType of ["medication", "procedure", "referral"] as const) {
      expect(isResultableOrderType(orderType)).toBe(false);
    }
  });

  it("rejects a referral targeted at its own branch", () => {
    expect(isValidReferralTargetBranch(3, 4)).toBe(true);
    expect(isValidReferralTargetBranch(3, null)).toBe(true);
    expect(isValidReferralTargetBranch(3, undefined)).toBe(true);
    expect(isValidReferralTargetBranch(3, 3)).toBe(false);
  });
});
