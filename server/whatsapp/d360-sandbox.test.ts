import { describe, expect, it, vi } from "vitest";
import {
  createWhatsAppSender,
  D360_SANDBOX_URL,
  sendTemplateMessage,
  sendTextMessage,
  WhatsAppNotConfiguredError,
} from "./client";
import { getTemplate, readWhatsAppConfig, renderTemplateParameters, whatsappConfigStatus } from "./policy";

// Fake key only — every fetch below is mocked, nothing is sent.
const d360Env = {
  WHATSAPP_PROVIDER: "360dialog_sandbox",
  D360_API_KEY: "test-d360-key",
} as NodeJS.ProcessEnv;

function okFetch(body: unknown = { messages: [{ id: "wamid.1" }] }) {
  return vi.fn(async () => ({ ok: true, status: 201, json: async () => body })) as unknown as typeof fetch;
}

describe("360dialog sandbox config (env-gated, fail-closed)", () => {
  it("is sending-ready with D360_API_KEY, without leaking it in status", () => {
    const status = whatsappConfigStatus(readWhatsAppConfig(d360Env));
    expect(status.provider).toBe("360dialog_sandbox");
    expect(status.sandbox).toBe(true);
    expect(status.sendingReady).toBe(true);
    expect(status.webhookReady).toBe(false);
    expect(status.templatesSupported).toBe(false);
    expect(status.limitations).toContain("sandbox-own-number-only");
    expect(status.missing).toEqual([]);
    expect(JSON.stringify(status)).not.toContain("test-d360-key");
  });

  it("reports the missing variable by name only", () => {
    const status = whatsappConfigStatus(
      readWhatsAppConfig({ WHATSAPP_PROVIDER: "360dialog_sandbox" } as NodeJS.ProcessEnv),
    );
    expect(status.sendingReady).toBe(false);
    expect(status.missing).toEqual(["D360_API_KEY"]);
  });
});

describe("360dialog sandbox sender (mocked fetch, no real send)", () => {
  it("posts Meta-format text with the D360-API-KEY header to the sandbox endpoint", async () => {
    const config = readWhatsAppConfig(d360Env);
    const fetchImpl = okFetch();
    const result = await sendTextMessage(config, { to: "201001234567", body: "مرحبًا، تذكير بموعدك" }, fetchImpl);
    expect(result.platformMessageId).toBe("wamid.1");
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe(D360_SANDBOX_URL);
    expect(url).toBe("https://waba-sandbox.360dialog.io/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers["D360-API-KEY"]).toBe("test-d360-key");
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "201001234567",
      type: "text",
      text: { body: "مرحبًا، تذكير بموعدك", preview_url: false },
    });
  });

  it("renders a template to plain Arabic text", async () => {
    const template = getTemplate("appointment_reminder")!;
    const renderedText = renderTemplateParameters(template, ["أحمد", "ميدورا", "الأحد", "10:00"]);
    const fetchImpl = okFetch();
    await sendTemplateMessage(
      readWhatsAppConfig(d360Env),
      { to: "201001234567", metaTemplateName: template.metaName, languageCode: "ar", parameters: [], renderedText },
      fetchImpl,
    );
    const body = JSON.parse((fetchImpl as any).mock.calls[0][1].body);
    expect(body.type).toBe("text");
    expect(body.text.body).toBe(renderedText);
  });

  it("fails closed without key or rendered text, and keeps the clinical guard", async () => {
    const noKey = okFetch();
    await expect(
      sendTextMessage(readWhatsAppConfig({ WHATSAPP_PROVIDER: "360dialog_sandbox" } as NodeJS.ProcessEnv), { to: "201001234567", body: "مرحبًا" }, noKey),
    ).rejects.toBeInstanceOf(WhatsAppNotConfiguredError);
    expect(noKey).not.toHaveBeenCalled();

    const fetchImpl = okFetch();
    await expect(
      sendTemplateMessage(readWhatsAppConfig(d360Env), { to: "201001234567", metaTemplateName: "x", languageCode: "ar", parameters: [] }, fetchImpl),
    ).rejects.toThrow("d360-sandbox-template-text-required");
    await expect(
      sendTextMessage(readWhatsAppConfig(d360Env), { to: "201001234567", body: "تشخيص حالتك جاهز" }, fetchImpl),
    ).rejects.toThrow(/clinical-detail/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sanitizes API and network errors (no key/body leakage)", async () => {
    const config = readWhatsAppConfig(d360Env);
    const rejected = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: { title: "Forbidden", code: 403 }, detail: "test-d360-key 201001234567" }),
    })) as unknown as typeof fetch;
    const err = await sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, rejected).catch((e) => e);
    expect(err.message).toBe("d360-whatsapp-api-403-403");
    expect(err.message).not.toContain("test-d360-key");
    expect(err.message).not.toContain("201001234567");

    const network = vi.fn(async () => {
      throw new Error("fetch failed test-d360-key");
    }) as unknown as typeof fetch;
    await expect(sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, network)).rejects.toThrow(
      "d360-whatsapp-network-error",
    );
  });

  it("exposes the provider through the sender abstraction", () => {
    expect(createWhatsAppSender(readWhatsAppConfig(d360Env)).provider).toBe("360dialog_sandbox");
  });
});
