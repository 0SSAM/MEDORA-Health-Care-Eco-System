import { describe, expect, it } from "vitest";
import {
  canAppealClaim, canCompound, canTransitionAppeal, canTransitionPreparation,
  isPastBeyondUseDate, releaseGate, requiredComponentQuantity, validateBeyondUseDate,
} from "./compounding-policy";

describe("compounding preparation lifecycle", () => {
  it("allows the planned -> released -> dispensed path only in order", () => {
    expect(canTransitionPreparation("planned", "in_preparation")).toBe(true);
    expect(canTransitionPreparation("in_preparation", "pending_check")).toBe(true);
    expect(canTransitionPreparation("pending_check", "released")).toBe(true);
    expect(canTransitionPreparation("released", "dispensed")).toBe(true);
    expect(canTransitionPreparation("released", "expired")).toBe(true);
    expect(canTransitionPreparation("planned", "released")).toBe(false);
    expect(canTransitionPreparation("planned", "pending_check")).toBe(false);
    expect(canTransitionPreparation("rejected", "released")).toBe(false);
    expect(canTransitionPreparation("dispensed", "expired")).toBe(false);
    expect(canTransitionPreparation("planned", "cancelled")).toBe(true);
    expect(canTransitionPreparation("in_preparation", "cancelled")).toBe(false);
  });

  it("gates compounding roles", () => {
    expect(canCompound("pharmacist")).toBe(true);
    expect(canCompound("manager")).toBe(true);
    expect(canCompound("admin")).toBe(true);
    expect(canCompound("cashier")).toBe(false);
    expect(canCompound("user")).toBe(false);
  });

  it("computes required component quantity with scrap and batch count", () => {
    expect(requiredComponentQuantity(2, 0, 1)).toBe(2);
    expect(requiredComponentQuantity(2, 10, 3)).toBe(6.6);
    expect(requiredComponentQuantity(0.333, 0, 2)).toBe(0.666);
    expect(() => requiredComponentQuantity(0, 0, 1)).toThrow();
    expect(() => requiredComponentQuantity(1, 101, 1)).toThrow();
    expect(() => requiredComponentQuantity(1, 0, 0)).toThrow();
  });

  it("validates beyond-use date sanity", () => {
    const now = new Date("2026-12-30T00:00:00Z");
    expect(validateBeyondUseDate(new Date("2027-01-15T00:00:00Z"), now)).toBeNull();
    expect(validateBeyondUseDate(new Date("2026-12-29T00:00:00Z"), now)).toBe("beyond_use_date_must_be_future");
    expect(validateBeyondUseDate(new Date("invalid"), now)).toBe("beyond_use_date_invalid");
    expect(isPastBeyondUseDate(new Date("2026-12-29T00:00:00Z"), now)).toBe(true);
  });

  it("enforces four-eyes release and BUD", () => {
    const bud = new Date("2027-01-15T00:00:00Z");
    const now = new Date("2026-12-30T00:00:00Z");
    expect(releaseGate({ status: "pending_check", preparedByUserId: 7, checkerUserId: 8, beyondUseDate: bud, now })).toBeNull();
    expect(releaseGate({ status: "pending_check", preparedByUserId: 7, checkerUserId: 7, beyondUseDate: bud, now })).toBe("checker_must_differ_from_preparer");
    expect(releaseGate({ status: "in_preparation", preparedByUserId: 7, checkerUserId: 8, beyondUseDate: bud, now })).toBe("preparation_not_pending_check");
    expect(releaseGate({ status: "pending_check", preparedByUserId: null, checkerUserId: 8, beyondUseDate: bud, now })).toBe("preparer_not_recorded");
    expect(releaseGate({ status: "pending_check", preparedByUserId: 7, checkerUserId: 8, beyondUseDate: new Date("2026-12-01T00:00:00Z"), now })).toBe("beyond_use_date_passed");
  });
});

describe("insurance appeal lifecycle", () => {
  it("moves draft -> submitted -> under_review -> decided, internal only", () => {
    expect(canTransitionAppeal("draft", "submitted")).toBe(true);
    expect(canTransitionAppeal("submitted", "under_review")).toBe(true);
    expect(canTransitionAppeal("under_review", "accepted")).toBe(true);
    expect(canTransitionAppeal("under_review", "rejected")).toBe(true);
    expect(canTransitionAppeal("draft", "accepted")).toBe(false);
    expect(canTransitionAppeal("accepted", "draft")).toBe(false);
    expect(canTransitionAppeal("draft", "withdrawn")).toBe(true);
  });
  it("only decided claims can be appealed", () => {
    expect(canAppealClaim("rejected")).toBe(true);
    expect(canAppealClaim("partially_approved")).toBe(true);
    expect(canAppealClaim("draft")).toBe(false);
    expect(canAppealClaim("ready")).toBe(false);
    expect(canAppealClaim("paid")).toBe(false);
  });
});
