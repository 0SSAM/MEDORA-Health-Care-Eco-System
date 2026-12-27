import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyWebhookSignature } from "../channels/whatsapp";
import { sendTemplateMessage, WhatsAppNotConfiguredError } from "./client";
import {
  containsClinicalDetail,
  dueReminderOffsets,
  getTemplate,
  isOptInMessage,
  isOptOutMessage,
  maskPhone,
  normalizePhone,
  readWhatsAppConfig,
  reminderIdempotencyKey,
  renderTemplate,
  templateParameters,
  waMeLink,
  whatsappConfigStatus,
} from "./policy";

describe("whatsapp config (env-gated, off by default)", () => {
  it("is unconfigured with empty env and reports missing names only", () => {
    const status = whatsappConfigStatus(readWhatsAppConfig({} as NodeJS.ProcessEnv));
    expect(status.configured).toBe(false);
    expect(status.sendingReady).toBe(false);
    expect(status.missing).toEqual([
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_VERIFY_TOKEN",
      "WHATSAPP_APP_SECRET",
    ]);
    expect(JSON.stringify(status)).not.toContain("token-value");
  });

  it("accepts the legacy verify-token env name and parses reminder offsets", () => {
    const config = readWhatsAppConfig({
      WHATSAPP_ACCESS_TOKEN: "a",
      WHATSAPP_PHONE_NUMBER_ID: "123",
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: "v",
      WHATSAPP_APP_SECRET: "s",
      WHATSAPP_REMINDER_OFFSETS_HOURS: "48,24,2,2",
    } as NodeJS.ProcessEnv);
    expect(whatsappConfigStatus(config).configured).toBe(true);
    expect(config.reminderOffsetsHours).toEqual([48, 24, 2]);
  });
});

describe("phone normalization / masking / wa.me fallback", () => {
  it("normalizes Egyptian local and international numbers", () => {
    expect(normalizePhone("0100 123 4567")).toBe("201001234567");
    expect(normalizePhone("+20 100 123 4567")).toBe("201001234567");
    expect(normalizePhone("00201001234567")).toBe("201001234567");
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
  it("masks numbers for display", () => {
    expect(maskPhone("201001234567")).toBe("201***67");
  });
  it("builds wa.me click-to-chat links without any Meta config", () => {
    expect(waMeLink("01001234567", "مرحبًا")).toBe(
      `https://wa.me/201001234567?text=${encodeURIComponent("مرحبًا")}`,
    );
    expect(waMeLink("bad")).toBeNull();
  });
});

describe("opt-in / opt-out keywords", () => {
  it("recognizes Arabic and English opt-out", () => {
    for (const body of ["STOP", "stop.", "إلغاء", "الغاء", "إيقاف"]) {
      expect(isOptOutMessage(body), body).toBe(true);
    }
    expect(isOptOutMessage("شكرا")).toBe(false);
  });
  it("recognizes opt-in", () => {
    for (const body of ["START", "اشتراك", "موافق"]) expect(isOptInMessage(body), body).toBe(true);
    expect(isOptInMessage("إلغاء")).toBe(false);
  });
});

describe("templates: Arabic, no clinical details", () => {
  const reminder = getTemplate("appointment_reminder")!;
  it("renders the Arabic reminder with variables", () => {
    const body = renderTemplate(reminder, {
      patientName: "أحمد",
      facilityName: "ميدورا",
      date: "الأحد",
      time: "10:00",
    });
    expect(body).toContain("أحمد");
    expect(body).toContain("إلغاء");
    expect(templateParameters(reminder, {
      patientName: "أحمد", facilityName: "ميدورا", date: "الأحد", time: "10:00",
    })).toEqual(["أحمد", "ميدورا", "الأحد", "10:00"]);
  });
  it("rejects missing variables", () => {
    expect(() => renderTemplate(reminder, { patientName: "أحمد" })).toThrow(/missing-template-variable/);
  });
  it("rejects clinical details in parameters", () => {
    expect(containsClinicalDetail("نتيجة تحليل الدم")).toBe(true);
    expect(() =>
      renderTemplate(getTemplate("general_announcement")!, {
        patientName: "أحمد",
        facilityName: "ميدورا",
        announcement: "تشخيص حالتك جاهز",
      }),
    ).toThrow(/clinical-detail/);
  });
  it("ships confirmation, reminder, reschedule and announcement templates", () => {
    for (const key of ["appointment_confirmation", "appointment_reminder", "appointment_reschedule", "general_announcement"]) {
      expect(getTemplate(key)?.metaName).toMatch(/^medora_/);
    }
  });
});

describe("reminder scheduling + idempotency", () => {
  const scheduled = new Date("2026-12-30T10:00:00Z");
  it("marks offsets due only inside their window", () => {
    expect(dueReminderOffsets(scheduled, [24, 2], new Date("2026-12-28T10:00:00Z"))).toEqual([]);
    expect(dueReminderOffsets(scheduled, [24, 2], new Date("2026-12-29T11:00:00Z"))).toEqual([24]);
    expect(dueReminderOffsets(scheduled, [24, 2], new Date("2026-12-30T09:00:00Z"))).toEqual([24, 2]);
    expect(dueReminderOffsets(scheduled, [24, 2], new Date("2026-12-30T10:30:00Z"))).toEqual([]);
  });
  it("catch-up after sleep still sends both, once each", () => {
    // Service slept through both send times and woke 1h before the visit.
    expect(dueReminderOffsets(scheduled, [24, 2], new Date("2026-12-30T09:30:00Z"))).toEqual([24, 2]);
    expect(reminderIdempotencyKey(42, 24)).toBe("wa-reminder:appt:42:h24");
    expect(reminderIdempotencyKey(42, 24)).toBe(reminderIdempotencyKey(42, 24));
    expect(reminderIdempotencyKey(42, 2)).not.toBe(reminderIdempotencyKey(42, 24));
  });
});

describe("webhook signature verification", () => {
  const secret = "app-secret";
  const raw = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [] }));
  const good = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  it("accepts a valid Meta signature", () => {
    expect(verifyWebhookSignature(secret, raw, good)).toBe(true);
  });
  it("rejects tampered body, wrong secret, and missing/malformed headers", () => {
    expect(verifyWebhookSignature(secret, Buffer.from("{}"), good)).toBe(false);
    expect(verifyWebhookSignature("other", raw, good)).toBe(false);
    expect(verifyWebhookSignature(secret, raw, undefined)).toBe(false);
    expect(verifyWebhookSignature(secret, raw, "sha256=xyz")).toBe(false);
    expect(verifyWebhookSignature("", raw, good)).toBe(false);
  });
});

describe("Meta client", () => {
  it("fails closed when unconfigured", async () => {
    const config = readWhatsAppConfig({} as NodeJS.ProcessEnv);
    await expect(
      sendTemplateMessage(config, { to: "201001234567", metaTemplateName: "x", languageCode: "ar", parameters: [] }),
    ).rejects.toBeInstanceOf(WhatsAppNotConfiguredError);
  });
  it("posts the template payload with bearer auth and returns the message id", async () => {
    const config = readWhatsAppConfig({
      WHATSAPP_ACCESS_TOKEN: "tok",
      WHATSAPP_PHONE_NUMBER_ID: "999",
    } as NodeJS.ProcessEnv);
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.1" }] }),
    })) as unknown as typeof fetch;
    const result = await sendTemplateMessage(
      config,
      { to: "201001234567", metaTemplateName: "medora_appointment_reminder", languageCode: "ar", parameters: ["أحمد"] },
      fetchImpl,
    );
    expect(result.platformMessageId).toBe("wamid.1");
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toContain("/999/messages");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body).template.name).toBe("medora_appointment_reminder");
  });
  it("sanitizes API errors (no token/body leakage)", async () => {
    const config = readWhatsAppConfig({
      WHATSAPP_ACCESS_TOKEN: "super-secret-token",
      WHATSAPP_PHONE_NUMBER_ID: "999",
    } as NodeJS.ProcessEnv);
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { code: 190, message: "bad token super-secret-token" } }),
    })) as unknown as typeof fetch;
    await expect(
      sendTemplateMessage(config, { to: "201001234567", metaTemplateName: "x", languageCode: "ar", parameters: [] }, fetchImpl),
    ).rejects.toThrow("whatsapp-api-401-190");
  });
});

describe("authorization contract", () => {
  it("router verifies membership and manager role, never returns secrets", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("server/routers/whatsapp.ts", "utf-8");
    expect(source).toContain("organizationMemberships");
    expect(source).toContain("MANAGER_ROLES");
    expect(source).not.toContain("accessToken:");
    expect(source).not.toContain("appSecret:");
    // Status goes through the missing-names-only helper.
    expect(source).toContain("whatsappConfigStatus");
  });
});
