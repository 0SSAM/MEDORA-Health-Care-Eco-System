import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const twilio = readFileSync(join(process.cwd(), "server/channels/webhooks.ts"), "utf8");
const whatsappService = readFileSync(join(process.cwd(), "server/whatsapp/service.ts"), "utf8");
const whatsappRouter = readFileSync(join(process.cwd(), "server/routers/whatsapp.ts"), "utf8");

describe("provider webhook tenant boundary contract", () => {
  it("scopes WhatsApp delivery-status updates to the configured organization", () => {
    expect(whatsappService).toContain("WHERE organizationId=${input.organizationId} AND platformMessageId=${input.platformMessageId}");
  });

  it("scopes inbound customer lookup to the receiving organization", () => {
    expect(whatsappService).toContain("FROM customer_profiles WHERE organizationId=${input.organizationId}");
  });

  it("scopes Twilio ticket selection and updates to the organization", () => {
    expect(twilio).toContain("FROM call_tickets WHERE organizationId=? AND subject LIKE ? ORDER BY id DESC LIMIT 1");
    expect(twilio).toContain("UPDATE call_tickets SET status=? WHERE organizationId=? AND id=?");
  });

  it("does not leave provider identifiers as the only write boundary", () => {
    expect(twilio).not.toContain("UPDATE call_tickets SET status=? WHERE id=?");
    expect(whatsappService).not.toContain("WHERE platformMessageId=${input.platformMessageId}\n      AND status");
  });

  it("verifies membership and managing role on WhatsApp procedures", () => {
    expect(whatsappRouter).toContain("organizationMemberships");
    expect(whatsappRouter).toContain("MANAGER_ROLES");
    expect(whatsappRouter).toContain("assertScope");
  });

  it("never stores WhatsApp phone numbers or bodies in plaintext columns", () => {
    expect(whatsappService).toContain("phoneEncrypted");
    expect(whatsappService).toContain("paramsEncrypted");
    expect(whatsappService).not.toContain("channel_messages");
  });
});
