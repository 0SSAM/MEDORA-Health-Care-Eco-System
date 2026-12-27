/**
 * client.ts — Meta WhatsApp Cloud API sender (env-gated).
 * Credentials come only from environment variables; nothing is read from or
 * written to the database. When unconfigured every send fails closed with a
 * clear error instead of silently pretending to deliver.
 */
import type { WhatsAppConfig } from "./policy";

export interface SendResult {
  platformMessageId: string | null;
}

export class WhatsAppNotConfiguredError extends Error {
  constructor() {
    super("whatsapp-not-configured");
    this.name = "WhatsAppNotConfiguredError";
  }
}

type FetchLike = typeof fetch;

async function postMessage(
  config: WhatsAppConfig,
  payload: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<SendResult> {
  if (!config.accessToken || !config.phoneNumberId) throw new WhatsAppNotConfiguredError();
  const url = `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
    error?: { message?: string; code?: number };
  };
  if (!res.ok) {
    // Sanitized: status + Meta error code only, never the token or body.
    throw new Error(`whatsapp-api-${res.status}${data.error?.code ? `-${data.error.code}` : ""}`);
  }
  return { platformMessageId: data.messages?.[0]?.id ?? null };
}

export async function sendTemplateMessage(
  config: WhatsAppConfig,
  input: { to: string; metaTemplateName: string; languageCode: string; parameters: string[] },
  fetchImpl: FetchLike = fetch,
): Promise<SendResult> {
  return postMessage(
    config,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.to,
      type: "template",
      template: {
        name: input.metaTemplateName,
        language: { code: input.languageCode },
        components: input.parameters.length
          ? [{ type: "body", parameters: input.parameters.map((text) => ({ type: "text", text })) }]
          : undefined,
      },
    },
    fetchImpl,
  );
}

/**
 * Free-text send. Meta only allows this inside the 24-hour customer-service
 * window after the patient messages first; outside it the API rejects, which
 * surfaces as a queued-message failure rather than a silent drop.
 */
export async function sendTextMessage(
  config: WhatsAppConfig,
  input: { to: string; body: string },
  fetchImpl: FetchLike = fetch,
): Promise<SendResult> {
  return postMessage(
    config,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.to,
      type: "text",
      text: { body: input.body, preview_url: false },
    },
    fetchImpl,
  );
}
