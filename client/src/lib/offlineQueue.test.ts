import { describe, expect, it } from "vitest";
import { canQueueOfflineDraft, decryptPayload, encryptPayload, enqueueOfflineDraft, generateDeviceKey, isOfflinePayloadSafe } from "./offlineQueue";

describe("limited offline mode", () => {
  it("allows only non-regulated drafts", () => {
    expect(canQueueOfflineDraft({ regulated: false, payload: { note: "stock reminder" } })).toBe(true);
    expect(isOfflinePayloadSafe({ note: "stock reminder" })).toBe(true);
    expect(isOfflinePayloadSafe({ patientId: "P-1" })).toBe(false);
    expect(isOfflinePayloadSafe({ nested: { diagnosis: "Z00" } })).toBe(false);
    expect(canQueueOfflineDraft({ regulated: true, payload: { total: 10 } })).toBe(false);
  });

  it("fails closed before writing a regulated draft", async () => {
    await expect(enqueueOfflineDraft({
      idempotencyKey: "regulated-1",
      module: "sales",
      payload: { total: 10 },
      regulated: true,
    })).rejects.toThrow("regulated-or-sensitive-offline-draft-blocked");
  });

  it("fails closed for clinical/secret fields even when regulated is false", async () => {
    await expect(enqueueOfflineDraft({
      idempotencyKey: "sensitive-1",
      module: "notes",
      payload: { diagnosis: "Z00" },
      regulated: false,
    })).rejects.toThrow("regulated-or-sensitive-offline-draft-blocked");
    expect(isOfflinePayloadSafe({ nested: { prescriptionId: 5 } })).toBe(false);
    expect(isOfflinePayloadSafe({ token: "abc" })).toBe(false);
  });

  it("allows contact fields because payloads are encrypted at rest", () => {
    expect(canQueueOfflineDraft({ regulated: false, payload: { fullName: "Ahmed", phone: "01001234567", branchId: 1 } })).toBe(true);
  });

  it("encrypts and decrypts payloads with a device key (AES-GCM)", async () => {
    const key = await generateDeviceKey();
    const payload = { fullName: "Ahmed Samy", phone: "01001234567", branchId: 3 };
    const encrypted = await encryptPayload(key, payload);
    expect(encrypted.data).not.toContain("Ahmed");
    expect(encrypted.data).not.toContain("01001234567");
    await expect(decryptPayload(key, encrypted)).resolves.toEqual(payload);
    const otherKey = await generateDeviceKey();
    await expect(decryptPayload(otherKey, encrypted)).rejects.toThrow();
  });
});
