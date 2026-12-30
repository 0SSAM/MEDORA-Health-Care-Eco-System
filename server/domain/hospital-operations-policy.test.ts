import { describe, expect, it } from "vitest";
import {
  abnormalVitalFlags, canTransitionAsset, canTransitionMaintenanceTicket, canTransitionMar,
  canTransitionMedicalWaste, canTransitionTriage, canUseHospitalOps, compareTriageQueue,
  credentialExpiryState, dueState, fiveRightsComplete, isColdChainExcursion, isMarOverdue,
  isTriageWaitBreached, orgRoleAllowed, HOSPITAL_CLINICAL_WRITER_ORG_ROLES,
  validateColdChainRange, validateVitalSigns,
} from "./hospital-operations-policy";

const now = new Date("2026-12-31T12:00:00Z");

describe("hospital operations roles", () => {
  it("gates global roles and organization roles separately", () => {
    expect(canUseHospitalOps("pharmacist")).toBe(true);
    expect(canUseHospitalOps("cashier")).toBe(false);
    expect(canUseHospitalOps("user")).toBe(false);
    expect(orgRoleAllowed(HOSPITAL_CLINICAL_WRITER_ORG_ROLES, "staff")).toBe(true);
    expect(orgRoleAllowed(HOSPITAL_CLINICAL_WRITER_ORG_ROLES, "auditor")).toBe(false);
    expect(orgRoleAllowed(HOSPITAL_CLINICAL_WRITER_ORG_ROLES, null)).toBe(false);
  });
});

describe("emergency triage lifecycle and queue", () => {
  it("allows only the documented status flow", () => {
    expect(canTransitionTriage("waiting", "in_treatment")).toBe(true);
    expect(canTransitionTriage("waiting", "discharged")).toBe(false);
    expect(canTransitionTriage("in_treatment", "admitted")).toBe(true);
    expect(canTransitionTriage("discharged", "waiting")).toBe(false);
    expect(canTransitionTriage("waiting", "left_without_being_seen")).toBe(true);
  });

  it("orders the queue by priority then longest wait, closed last", () => {
    const rows = [
      { status: "waiting", priority: 3, arrivedAt: new Date(now.getTime() - 90 * 60_000) },
      { status: "waiting", priority: 1, arrivedAt: new Date(now.getTime() - 5 * 60_000) },
      { status: "discharged", priority: 1, arrivedAt: new Date(now.getTime() - 300 * 60_000) },
      { status: "waiting", priority: 3, arrivedAt: new Date(now.getTime() - 120 * 60_000) },
    ];
    const sorted = [...rows].sort(compareTriageQueue);
    expect(sorted.map(r => r.priority)).toEqual([1, 3, 3, 1]);
    expect(sorted[1].arrivedAt.getTime()).toBeLessThan(sorted[2].arrivedAt.getTime());
    expect(sorted[3].status).toBe("discharged");
  });

  it("flags wait breaches only while waiting, per priority target", () => {
    expect(isTriageWaitBreached(2, new Date(now.getTime() - 11 * 60_000), now, "waiting")).toBe(true);
    expect(isTriageWaitBreached(2, new Date(now.getTime() - 9 * 60_000), now, "waiting")).toBe(false);
    expect(isTriageWaitBreached(1, new Date(now.getTime() - 60_000), now, "waiting")).toBe(true);
    expect(isTriageWaitBreached(1, new Date(now.getTime() - 60_000), now, "in_treatment")).toBe(false);
    expect(isTriageWaitBreached(5, new Date(now.getTime() - 60 * 60_000), now, "waiting")).toBe(false);
  });
});

describe("vital-sign entry guards and abnormal flags", () => {
  it("rejects empty, implausible and inconsistent entries", () => {
    expect(validateVitalSigns({})).toBe("at_least_one_vital_required");
    expect(validateVitalSigns({ spo2Percent: 950 })).toBe("vital_out_of_entry_range:spo2Percent");
    expect(validateVitalSigns({ systolicBp: 100, diastolicBp: 110 })).toBe("diastolic_must_be_below_systolic");
    expect(validateVitalSigns({ painScore: 4.5 })).toBe("pain_score_must_be_integer");
    expect(validateVitalSigns({ heartRate: 80, spo2Percent: 98 })).toBeNull();
  });

  it("flags documented adult review thresholds and nothing else", () => {
    expect(abnormalVitalFlags({ systolicBp: 120, diastolicBp: 80, heartRate: 72, respiratoryRate: 16, spo2Percent: 98, temperatureC: 36.8, glucoseMgDl: 110, painScore: 2 })).toEqual([]);
    expect(abnormalVitalFlags({ spo2Percent: 90, heartRate: 130, temperatureC: 39.2 })).toEqual(["heart_rate", "spo2", "temperature"]);
    expect(abnormalVitalFlags({ glucoseMgDl: 60, painScore: 8 })).toEqual(["glucose", "pain"]);
    // Boundary values are not flagged.
    expect(abnormalVitalFlags({ spo2Percent: 94, heartRate: 120, systolicBp: 180 })).toEqual([]);
  });
});

describe("MAR lifecycle, five rights and overdue", () => {
  it("scheduled doses resolve exactly once", () => {
    expect(canTransitionMar("scheduled", "given")).toBe(true);
    expect(canTransitionMar("scheduled", "held")).toBe(true);
    expect(canTransitionMar("given", "missed")).toBe(false);
    expect(canTransitionMar("held", "given")).toBe(false);
  });

  it("requires all five rights before recording given", () => {
    const all = { rightPatient: true, rightMedication: true, rightDose: true, rightRoute: true, rightTime: true };
    expect(fiveRightsComplete(all)).toBe(true);
    expect(fiveRightsComplete({ ...all, rightTime: false })).toBe(false);
    expect(fiveRightsComplete(null)).toBe(false);
  });

  it("flags overdue scheduled doses only", () => {
    expect(isMarOverdue("scheduled", new Date(now.getTime() - 60_000), now)).toBe(true);
    expect(isMarOverdue("scheduled", new Date(now.getTime() + 60_000), now)).toBe(false);
    expect(isMarOverdue("given", new Date(now.getTime() - 60_000), now)).toBe(false);
  });
});

describe("facility assets, maintenance, cold chain, waste, credentials", () => {
  it("asset and ticket lifecycles", () => {
    expect(canTransitionAsset("in_service", "under_maintenance")).toBe(true);
    expect(canTransitionAsset("retired", "in_service")).toBe(false);
    expect(canTransitionMaintenanceTicket("open", "in_progress")).toBe(true);
    expect(canTransitionMaintenanceTicket("resolved", "in_progress")).toBe(true);
    expect(canTransitionMaintenanceTicket("closed", "open")).toBe(false);
  });

  it("due states for calibration/maintenance/credential expiry", () => {
    expect(dueState(null, now)).toBe("not_scheduled");
    expect(dueState(new Date(now.getTime() - 86_400_000), now)).toBe("overdue");
    expect(dueState(new Date(now.getTime() + 10 * 86_400_000), now)).toBe("due_soon");
    expect(dueState(new Date(now.getTime() + 90 * 86_400_000), now)).toBe("ok");
    expect(credentialExpiryState(new Date(now.getTime() + 45 * 86_400_000), now)).toBe("due_soon");
  });

  it("cold-chain range validation and excursion detection", () => {
    expect(validateColdChainRange(2, 8)).toBeNull();
    expect(validateColdChainRange(8, 2)).toBe("cold_chain_min_must_be_below_max");
    expect(isColdChainExcursion(9.5, 2, 8)).toBe(true);
    expect(isColdChainExcursion(1.5, 2, 8)).toBe(true);
    expect(isColdChainExcursion(8, 2, 8)).toBe(false);
    expect(isColdChainExcursion(5, 2, 8)).toBe(false);
  });

  it("medical waste lifecycle", () => {
    expect(canTransitionMedicalWaste("stored", "ready_for_pickup")).toBe(true);
    expect(canTransitionMedicalWaste("ready_for_pickup", "collected")).toBe(true);
    expect(canTransitionMedicalWaste("stored", "disposed")).toBe(false);
    expect(canTransitionMedicalWaste("disposed", "stored")).toBe(false);
  });
});
