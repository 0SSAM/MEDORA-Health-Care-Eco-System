import { describe, expect, it } from "vitest";
import {
  EXTERNAL_CLAIM_STATUSES,
  allowedClaimTransitions,
  canTransitionClaim,
} from "./insurance-claim-policy";

describe("insurance claim lifecycle", () => {
  it("allows the internal draft path POS claims take", () => {
    expect(canTransitionClaim("draft", "ready")).toBe(true);
    expect(canTransitionClaim("ready", "draft")).toBe(true);
    expect(canTransitionClaim("draft", "cancelled")).toBe(true);
    expect(canTransitionClaim("ready", "cancelled")).toBe(true);
  });

  it("rejects skipping states and leaving terminal states", () => {
    expect(canTransitionClaim("draft", "paid")).toBe(false);
    expect(canTransitionClaim("draft", "submitted")).toBe(false);
    expect(canTransitionClaim("cancelled", "draft")).toBe(false);
    expect(canTransitionClaim("reconciled", "paid")).toBe(false);
    expect(canTransitionClaim("paid", "approved")).toBe(false);
    expect(allowedClaimTransitions("unknown")).toEqual([]);
  });

  it("gates payer-side states as external", () => {
    for (const status of ["submitted", "received", "under_review", "approved", "partially_approved", "paid", "reconciled"]) {
      expect(EXTERNAL_CLAIM_STATUSES).toContain(status);
    }
    for (const status of ["draft", "ready", "cancelled", "appealed", "rejected"]) {
      expect(EXTERNAL_CLAIM_STATUSES).not.toContain(status);
    }
  });
});
