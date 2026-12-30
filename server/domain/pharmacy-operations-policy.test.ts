import { describe, expect, it } from "vitest";
import {
  adherencePercent, assessDispenseSafety, canTransitionDispensingQueue,
  canTransitionRecall, canTransitionWardRequest, controlledBalance,
  expiryBucket, pharmacyCountryDefaults, refillDueDate, refillState,
  screenMedication, stocktakeVariance, substitutionAllowed, threeWayMatch,
} from "./pharmacy-operations-policy";

describe("pharmacy operations policy", () => {
  it("country defaults cover EG/SA/OM incl. OMR 3 decimals", () => {
    expect(pharmacyCountryDefaults("EG")?.currencyCode).toBe("EGP");
    expect(pharmacyCountryDefaults("SA")?.timezone).toBe("Asia/Riyadh");
    expect(pharmacyCountryDefaults("OM")?.currencyDecimals).toBe(3);
    expect(pharmacyCountryDefaults("XX")).toBeNull();
  });

  it("blocks Rx-only without evidence; pharmacist override needs reason", () => {
    const base = { scheduleClass: "rx" as const, requiresPrescription: true, hasPrescriptionEvidence: false, hasPatient: true, actorUserId: 1 };
    expect(assessDispenseSafety({ ...base, actorRole: "cashier", overrideReason: "patient known" }).allowed).toBe(false);
    expect(assessDispenseSafety({ ...base, actorRole: "pharmacist" }).allowed).toBe(false);
    expect(assessDispenseSafety({ ...base, actorRole: "pharmacist", overrideReason: "emergency supply documented" }).allowed).toBe(true);
    expect(assessDispenseSafety({ ...base, actorRole: "cashier", hasPrescriptionEvidence: true }).allowed).toBe(true);
  });

  it("controlled needs evidence, patient and a different witness; never overridable", () => {
    const base = { scheduleClass: "narcotic" as const, requiresPrescription: true, hasPrescriptionEvidence: true, hasPatient: true, actorRole: "pharmacist", actorUserId: 1, overrideReason: "documented emergency" };
    expect(assessDispenseSafety(base).allowed).toBe(false);
    expect(assessDispenseSafety({ ...base, witnessUserId: 1 }).allowed).toBe(false);
    expect(assessDispenseSafety({ ...base, witnessUserId: 2 }).allowed).toBe(true);
    expect(assessDispenseSafety({ ...base, witnessUserId: 2, hasPrescriptionEvidence: false }).allowed).toBe(false);
    expect(assessDispenseSafety({ ...base, witnessUserId: 2, hasPatient: false }).allowed).toBe(false);
  });

  it("screening fires only active verified rules and blocks major findings", () => {
    const context = { allergyCodes: ["penicillin"], conditionCodes: [], currentIngredientCodes: ["warfarin"], currentTherapeuticGroups: ["nsaid"], pregnancyStatus: "unknown", renalImpairment: false, hepaticImpairment: false };
    const candidate = { ingredientCodes: ["penicillin", "aspirin"], therapeuticGroup: "nsaid" };
    const rules = [
      { ruleType: "allergy" as const, leftCode: "penicillin", severity: "contraindicated" as const, messageAr: "حساسية", active: true, verified: true },
      { ruleType: "interaction" as const, leftCode: "aspirin", rightCode: "warfarin", severity: "major" as const, messageAr: "تفاعل", active: true, verified: true },
      { ruleType: "duplicate_therapy" as const, leftCode: "nsaid", severity: "warning" as const, messageAr: "تكرار", active: true, verified: false },
    ];
    const result = screenMedication(rules, context, candidate);
    expect(result.findings).toHaveLength(2);
    expect(result.blocking).toBe(true);
    expect(screenMedication([], context, candidate).configured).toBe(false);
  });

  it("refill due/adherence/stocktake/controlled/expiry math", () => {
    const last = new Date("2026-12-01T00:00:00Z");
    expect(refillDueDate(last, 30).toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(refillState({ nextDueAt: new Date("2026-12-31T00:00:00Z"), refillsAuthorized: 2, refillsUsed: 2, status: "active", now: last })).toBe("exhausted");
    expect(adherencePercent(90, 100)).toBe(90);
    expect(adherencePercent(120, 100)).toBe(100);
    expect(stocktakeVariance(10, 8)).toEqual({ variance: -2, requiresReason: true, direction: "short" });
    expect(controlledBalance(10, -4)).toBe(6);
    expect(() => controlledBalance(1, -2)).toThrow(/negative/);
    expect(expiryBucket(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T00:00:00Z"))).toBe("expired");
  });

  it("state machines and three-way match and substitution", () => {
    expect(canTransitionDispensingQueue("pending_final_check", "ready")).toBe(true);
    expect(canTransitionDispensingQueue("received", "picked_up")).toBe(false);
    expect(canTransitionRecall("open", "quarantined")).toBe(true);
    expect(canTransitionWardRequest("approved", "issued")).toBe(true);
    expect(threeWayMatch({ purchaseOrderTotal: 100, goodsReceiptValue: 100, invoiceTotal: 100 }).status).toBe("matched");
    expect(threeWayMatch({ purchaseOrderTotal: 100, goodsReceiptValue: 90, invoiceTotal: 100 }).status).toBe("variance");
    expect(threeWayMatch({ purchaseOrderTotal: null, goodsReceiptValue: null, invoiceTotal: 100 }).status).toBe("variance");
    expect(substitutionAllowed({ equivalenceVerified: true, prescriberConsent: false, patientConsent: true, prescriptionAllowsSubstitution: true }).allowed).toBe(true);
    expect(substitutionAllowed({ equivalenceVerified: false, prescriberConsent: true, patientConsent: true, prescriptionAllowsSubstitution: true }).allowed).toBe(false);
  });
});
