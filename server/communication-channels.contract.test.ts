import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";

describe("communication channels contract", () => {
  it("ships the secure WhatsApp module and Twilio channel", () => {
    for (const f of [
      "server/whatsapp/policy.ts",
      "server/whatsapp/client.ts",
      "server/whatsapp/service.ts",
      "server/whatsapp/webhook.ts",
      "server/routers/whatsapp.ts",
      "server/channels/twilio.ts",
      "server/channels/webhooks.ts",
    ]) {
      expect(existsSync(f), `${f} missing`).toBe(true);
    }
  });

  it("does not ship the legacy unauthenticated channel router", () => {
    // The old router stored provider secrets in the database and had no
    // membership/role authorization; it must never come back.
    expect(existsSync("server/routers/communicationChannels.ts")).toBe(false);
    expect(existsSync("server/channels/channel-tables.sql")).toBe(false);
  });

  it("registers webhook routes and the reminder scheduler in the server entry", () => {
    const index = readFileSync("server/_core/index.ts", "utf-8");
    expect(index).toContain("webhookRouter");
    expect(index).toContain("/api/channels");
    expect(index).toContain("whatsappWebhookRouter");
    expect(index).toContain("/api/whatsapp");
    expect(index).toContain("startWhatsAppScheduler");
  });

  it("documents required provider secrets in .env.example", () => {
    const env = readFileSync(".env.example", "utf-8");
    for (const key of ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"]) {
      expect(env, `${key} missing from .env.example`).toContain(key);
    }
  });

  it("requires signature verification before provider callback mutations", () => {
    const whatsapp = readFileSync("server/whatsapp/webhook.ts", "utf-8");
    expect(whatsapp).toContain("verifyWebhookSignature");
    expect(whatsapp).toContain("Webhook signature verification failed");
    const twilio = readFileSync("server/channels/webhooks.ts", "utf-8");
    expect(twilio).toContain("verifyTwilioRequest");
    expect(twilio).toContain("Webhook signature verification failed");
  });

  it("mounts the WhatsApp router in the app router", () => {
    const routers = readFileSync("server/routers.ts", "utf-8");
    expect(routers).toContain("whatsapp: whatsappRouter");
  });
});
