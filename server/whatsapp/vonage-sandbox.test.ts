import { describe, expect, it, vi } from "vitest";
import {
  createWhatsAppSender,
  resolveVonageSandboxUrl,
  sendTemplateMessage,
  sendTextMessage,
  VONAGE_SANDBOX_DEFAULT_URL,
  WhatsAppNotConfiguredError,
} from "./client";
import {
  getTemplate,
  readWhatsAppConfig,
  renderTemplateParameters,
  whatsappConfigStatus,
} from "./policy";

// Fake credentials only — every fetch below is mocked, nothing is sent.
const vonageEnv = {
  WHATSAPP_PROVIDER: "vonage_sandbox",
  VONAGE_API_KEY: "test-api-key",
  VONAGE_API_SECRET: "test-api-secret",
  VONAGE_WHATSAPP_SANDBOX_FROM: "14157386102",
} as NodeJS.ProcessEnv;

function okFetch(body: unknown = { message_uuid: "uuid-1" }) {
  return vi.fn(async () => ({ ok: true, status: 202, json: async () => body })) as unknown as typeof fetch;
}

describe("vonage sandbox config (env-gated, fail-closed)", () => {
  it("is sending-ready with key/secret/from, without leaking secrets in status", () => {
    const status = whatsappConfigStatus(readWhatsAppConfig(vonageEnv));
    expect(status.provider).toBe("vonage_sandbox");
    expect(status.sandbox).toBe(true);
    expect(status.sendingReady).toBe(true);
    expect(status.configured).toBe(true);
    // Honest limits: no inbound webhook, no approved templates.
    expect(status.webhookReady).toBe(false);
    expect(status.templatesSupported).toBe(false);
    expect(status.limitations).toContain("sandbox-joined-recipients-only");
    expect(status.missing).toEqual([]);
    expect(JSON.stringify(status)).not.toContain("test-api-secret");
    expect(JSON.stringify(status)).not.toContain("test-api-key");
  });

  it("reports each missing Vonage variable by name only", () => {
    const status = whatsappConfigStatus(
      readWhatsAppConfig({ WHATSAPP_PROVIDER: "vonage_sandbox" } as NodeJS.ProcessEnv),
    );
    expect(status.sendingReady).toBe(false);
    expect(status.missing).toEqual(["VONAGE_API_KEY", "VONAGE_API_SECRET", "VONAGE_WHATSAPP_SANDBOX_FROM"]);
  });

  it("normalizes the sandbox sender number to digits", () => {
    const config = readWhatsAppConfig({ ...vonageEnv, VONAGE_WHATSAPP_SANDBOX_FROM: "+1 415-738-6102" });
    expect(config.vonageFrom).toBe("14157386102");
    expect(whatsappConfigStatus(config).sendingReady).toBe(true);
  });

  it("defaults to Meta when WHATSAPP_PROVIDER is unset (legacy behavior)", () => {
    const status = whatsappConfigStatus(readWhatsAppConfig({} as NodeJS.ProcessEnv));
    expect(status.provider).toBe("meta");
    expect(status.sandbox).toBe(false);
    expect(status.templatesSupported).toBe(true);
    expect(status.missing).toContain("WHATSAPP_ACCESS_TOKEN");
  });

  it("fails closed on an unknown provider instead of guessing a sender", async () => {
    const config = readWhatsAppConfig({ ...vonageEnv, WHATSAPP_PROVIDER: "vonage-sandbx" });
    const status = whatsappConfigStatus(config);
    expect(status.provider).toBe("unknown");
    expect(status.sendingReady).toBe(false);
    expect(status.missing).toEqual(["WHATSAPP_PROVIDER"]);
    const fetchImpl = okFetch();
    await expect(sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, fetchImpl)).rejects.toBeInstanceOf(
      WhatsAppNotConfiguredError,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("vonage sandbox URL resolution", () => {
  it("defaults to the Vonage Messages sandbox endpoint", () => {
    expect(resolveVonageSandboxUrl("")).toBe(VONAGE_SANDBOX_DEFAULT_URL);
    expect(VONAGE_SANDBOX_DEFAULT_URL).toBe("https://messages-sandbox.nexmo.com/v1/messages");
  });
  it("accepts full, versioned-base, and bare-base URLs", () => {
    expect(resolveVonageSandboxUrl("https://messages-sandbox.nexmo.com/v1/messages")).toBe(
      "https://messages-sandbox.nexmo.com/v1/messages",
    );
    expect(resolveVonageSandboxUrl("https://messages-sandbox.nexmo.com/v1/messages/")).toBe(
      "https://messages-sandbox.nexmo.com/v1/messages",
    );
    expect(resolveVonageSandboxUrl("https://messages-sandbox.nexmo.com/v1")).toBe(
      "https://messages-sandbox.nexmo.com/v1/messages",
    );
    expect(resolveVonageSandboxUrl("https://messages-sandbox.nexmo.com")).toBe(
      "https://messages-sandbox.nexmo.com/v1/messages",
    );
  });
  it("rejects non-HTTPS, credentialed, and unparseable URLs", () => {
    expect(resolveVonageSandboxUrl("http://messages-sandbox.nexmo.com/v1/messages")).toBeNull();
    expect(resolveVonageSandboxUrl("https://user:pass@example.com/v1/messages")).toBeNull();
    expect(resolveVonageSandboxUrl("not a url")).toBeNull();
  });
});

describe("vonage sandbox sender (mocked fetch, no real send)", () => {
  it("posts plain text with basic auth and the Messages API body shape", async () => {
    const config = readWhatsAppConfig(vonageEnv);
    const fetchImpl = okFetch();
    const result = await sendTextMessage(config, { to: "201001234567", body: "مرحبًا، تذكير بموعدك" }, fetchImpl);
    expect(result.platformMessageId).toBe("uuid-1");
    const [url, init] = (fetchImpl as any).mock.calls[0];
    expect(url).toBe("https://messages-sandbox.nexmo.com/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from("test-api-key:test-api-secret").toString("base64")}`,
    );
    expect(JSON.parse(init.body)).toEqual({
      from: "14157386102",
      to: "201001234567",
      message_type: "text",
      text: "مرحبًا، تذكير بموعدك",
      channel: "whatsapp",
    });
  });

  it("honors VONAGE_WHATSAPP_SANDBOX_URL as base or full URL", async () => {
    for (const [envUrl, expected] of [
      ["https://messages-sandbox.nexmo.com/v1", "https://messages-sandbox.nexmo.com/v1/messages"],
      ["https://messages-sandbox.nexmo.com/v1/messages", "https://messages-sandbox.nexmo.com/v1/messages"],
    ] as const) {
      const config = readWhatsAppConfig({ ...vonageEnv, VONAGE_WHATSAPP_SANDBOX_URL: envUrl });
      const fetchImpl = okFetch();
      await sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, fetchImpl);
      expect((fetchImpl as any).mock.calls[0][0]).toBe(expected);
    }
  });

  it("renders a template to plain Arabic text (sandbox has no templates)", async () => {
    const template = getTemplate("appointment_reminder")!;
    const renderedText = renderTemplateParameters(template, ["أحمد", "ميدورا", "الأحد", "10:00"]);
    expect(renderedText).toContain("أحمد");
    expect(renderedText).not.toContain("{{");
    const config = readWhatsAppConfig(vonageEnv);
    const fetchImpl = okFetch();
    await sendTemplateMessage(
      config,
      {
        to: "201001234567",
        metaTemplateName: template.metaName,
        languageCode: template.languageCode,
        parameters: ["أحمد", "ميدورا", "الأحد", "10:00"],
        renderedText,
      },
      fetchImpl,
    );
    const body = JSON.parse((fetchImpl as any).mock.calls[0][1].body);
    expect(body.message_type).toBe("text");
    expect(body.text).toBe(renderedText);
    expect(body.template).toBeUndefined();
  });

  it("refuses a template send without rendered text, without calling fetch", async () => {
    const config = readWhatsAppConfig(vonageEnv);
    const fetchImpl = okFetch();
    await expect(
      sendTemplateMessage(
        config,
        { to: "201001234567", metaTemplateName: "medora_appointment_reminder", languageCode: "ar", parameters: [] },
        fetchImpl,
      ),
    ).rejects.toThrow("vonage-sandbox-template-text-required");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed when key, secret, or from is missing", async () => {
    for (const drop of ["VONAGE_API_KEY", "VONAGE_API_SECRET", "VONAGE_WHATSAPP_SANDBOX_FROM"] as const) {
      const env = { ...vonageEnv, [drop]: "" };
      const fetchImpl = okFetch();
      await expect(
        sendTextMessage(readWhatsAppConfig(env), { to: "201001234567", body: "مرحبًا" }, fetchImpl),
      ).rejects.toBeInstanceOf(WhatsAppNotConfiguredError);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("keeps the no-clinical-detail guard on the plain-text path", async () => {
    const config = readWhatsAppConfig(vonageEnv);
    const fetchImpl = okFetch();
    await expect(
      sendTextMessage(config, { to: "201001234567", body: "تشخيص حالتك جاهز" }, fetchImpl),
    ).rejects.toThrow(/clinical-detail/);
    expect(() =>
      renderTemplateParameters(getTemplate("general_announcement")!, ["أحمد", "ميدورا", "نتيجة تحليل الدم"]),
    ).toThrow(/clinical-detail/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sanitizes API and network errors (no secret/body leakage)", async () => {
    const config = readWhatsAppConfig(vonageEnv);
    const rejected = vi.fn(async () => ({
      ok: false,
      status: 422,
      json: async () => ({ title: "not joined", detail: "test-api-secret 201001234567" }),
    })) as unknown as typeof fetch;
    const err = await sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, rejected).catch((e) => e);
    expect(err.message).toBe("vonage-whatsapp-api-422-not-joined");
    expect(err.message).not.toContain("201001234567");
    expect(err.message).not.toContain("test-api-secret");

    const network = vi.fn(async () => {
      throw new Error("fetch failed https://messages-sandbox.nexmo.com test-api-secret");
    }) as unknown as typeof fetch;
    await expect(sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, network)).rejects.toThrow(
      "vonage-whatsapp-network-error",
    );
  });

  it("fails closed on an invalid sandbox URL without calling fetch", async () => {
    const config = readWhatsAppConfig({ ...vonageEnv, VONAGE_WHATSAPP_SANDBOX_URL: "http://evil.example.com" });
    const fetchImpl = okFetch();
    await expect(sendTextMessage(config, { to: "201001234567", body: "مرحبًا" }, fetchImpl)).rejects.toThrow(
      "vonage-sandbox-url-invalid",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("exposes the provider through the sender abstraction", () => {
    expect(createWhatsAppSender(readWhatsAppConfig(vonageEnv)).provider).toBe("vonage_sandbox");
    expect(createWhatsAppSender(readWhatsAppConfig({} as NodeJS.ProcessEnv)).provider).toBe("meta");
  });
});

describe("vonage sandbox wiring contract", () => {
  it("outbox gate is provider-aware, audit names the provider, secrets stay server-side", async () => {
    const { readFileSync } = await import("node:fs");
    const service = readFileSync("server/whatsapp/service.ts", "utf-8");
    expect(service).toContain("whatsappConfigStatus(config).sendingReady");
    expect(service).toContain("renderTemplateParameters(template, parameters)");
    expect(service).toContain("whatsapp_message_sent_vonage_sandbox");
    // Opt-in + idempotency/retry machinery is shared, not bypassed.
    expect(service).toContain("patient-not-opted-in");
    expect(service).toContain("MAX_SEND_ATTEMPTS");
    const router = readFileSync("server/routers/whatsapp.ts", "utf-8");
    expect(router).not.toContain("vonageApiSecret:");
    expect(router).not.toContain("vonageApiKey:");
    const page = readFileSync("client/src/pages/WhatsAppCenter.tsx", "utf-8");
    expect(page).toContain("Vonage WhatsApp Sandbox");
    expect(page).toContain("24 ساعة");
  });
});
