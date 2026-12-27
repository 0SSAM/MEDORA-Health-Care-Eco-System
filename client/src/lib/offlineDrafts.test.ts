import { describe, expect, it } from "vitest";
import { buildCallCentreDraft, buildCustomerCareDraft } from "./offlineDrafts";
import { canQueueOfflineDraft } from "./offlineQueue";

describe("offline draft builders", () => {
  it("builds a queueable customer-care draft (contact fields, encrypted at rest)", () => {
    const draft = buildCustomerCareDraft({
      fullName: "  Ahmed Samy ",
      phone: "01001234567",
      consentStatus: "granted",
      chronicCareEnabled: false,
      notes: "prefers evening calls",
      branchId: 3,
    });
    expect(draft.payload.fullName).toBe("Ahmed Samy");
    expect(canQueueOfflineDraft(draft)).toBe(true);
  });

  it("builds a queueable call-centre draft and omits empty optionals", () => {
    const draft = buildCallCentreDraft({
      subject: "Delivery follow-up",
      channel: "whatsapp",
      direction: "outbound",
      priority: "high",
      branchId: 3,
    });
    expect(draft.payload).not.toHaveProperty("customerId");
    expect(canQueueOfflineDraft(draft)).toBe(true);
  });

  it("rejects incomplete drafts before queueing", () => {
    expect(() => buildCustomerCareDraft({ fullName: "A", phone: "01001234567", consentStatus: "pending", chronicCareEnabled: false, branchId: 1 })).toThrow();
    expect(() => buildCallCentreDraft({ subject: "x", channel: "phone", direction: "inbound", priority: "normal", branchId: 0 })).toThrow();
  });
});
