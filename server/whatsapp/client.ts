/**
 * client.ts — WhatsApp sender adapters (env-gated, provider abstraction).
 *
 * Providers, selected by WHATSAPP_PROVIDER (see policy.ts):
 *  - "meta" (default): Meta WhatsApp Cloud API, approved templates + free
 *    text inside the 24-hour customer-service window.
 *  - "vonage_sandbox": Vonage Messages API sandbox endpoint, plain text
 *    only. The sandbox has no approved templates, so a template message is
 *    rendered to its Arabic plain-text body before sending. It only
 *    delivers to recipients who joined the sandbox (join code sent to the
 *    shared sandbox number) and only inside WhatsApp's 24-hour window;
 *    Vonage rejects anything else and that surfaces as a queued-message
 *    failure/retry, never a silent pretend-delivery. Test/pilot only.
 *
 * Credentials come only from environment variables; nothing is read from or
 * written to the database. When unconfigured (or the provider name is
 * unknown) every send fails closed with a clear error. Errors are sanitized
 * to status codes only — secrets and provider response bodies never leak
 * into errors, logs, or the message queue's lastError.
 */
import { containsClinicalDetail, type WhatsAppConfig, type WhatsAppProvider } from "./policy";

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

export interface TemplateSendInput {
  to: string;
  metaTemplateName: string;
  languageCode: string;
  parameters: string[];
  /**
   * Template body rendered to plain text (policy.renderTemplateParameters).
   * Required by providers without approved templates (Vonage sandbox);
   * ignored by Meta, which sends the approved template by name.
   */
  renderedText?: string;
}

export interface TextSendInput {
  to: string;
  body: string;
}

/** One sending backend. Both methods fail closed when unconfigured. */
export interface WhatsAppSender {
  provider: WhatsAppProvider;
  sendTemplate(input: TemplateSendInput): Promise<SendResult>;
  sendText(input: TextSendInput): Promise<SendResult>;
}

// --- Meta WhatsApp Cloud API --------------------------------------------------

async function postMetaMessage(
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

function metaSender(config: WhatsAppConfig, fetchImpl: FetchLike): WhatsAppSender {
  return {
    provider: "meta",
    sendTemplate: (input) =>
      postMetaMessage(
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
      ),
    // Free text: Meta only allows this inside the 24-hour window after the
    // patient messages first; outside it the API rejects, which surfaces as
    // a queued-message failure rather than a silent drop.
    sendText: (input) =>
      postMetaMessage(
        config,
        {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: input.to,
          type: "text",
          text: { body: input.body, preview_url: false },
        },
        fetchImpl,
      ),
  };
}

// --- Vonage WhatsApp Sandbox (Messages API) -----------------------------------

export const VONAGE_SANDBOX_DEFAULT_URL = "https://messages-sandbox.nexmo.com/v1/messages";

/**
 * Resolve the sandbox endpoint from VONAGE_WHATSAPP_SANDBOX_URL, accepting a
 * full URL (…/v1/messages), a versioned base (…/v1), or a bare host/base
 * (…), appending the missing path. Empty = Vonage's sandbox default.
 * Returns null for anything unparseable or non-HTTPS (localhost excepted,
 * for local mock servers) so a bad value fails closed instead of sending
 * credentials to an arbitrary endpoint.
 */
export function resolveVonageSandboxUrl(raw: string): string | null {
  const value = (raw ?? "").trim();
  if (!value) return VONAGE_SANDBOX_DEFAULT_URL;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const isLocalhost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(isLocalhost && url.protocol === "http:")) return null;
  if (url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/v1/messages")) url.pathname = path;
  else if (path.endsWith("/v1")) url.pathname = `${path}/messages`;
  else url.pathname = `${path}/v1/messages`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function postVonageSandboxText(
  config: WhatsAppConfig,
  input: { to: string; text: string },
  fetchImpl: FetchLike,
): Promise<SendResult> {
  if (!config.vonageApiKey || !config.vonageApiSecret || !/^[1-9]\d{7,14}$/.test(config.vonageFrom)) {
    throw new WhatsAppNotConfiguredError();
  }
  const url = resolveVonageSandboxUrl(config.vonageSandboxUrl);
  if (!url) throw new Error("vonage-sandbox-url-invalid");
  // Defense in depth: the queue already screened this text, but a plain-text
  // provider must never become a side door for clinical details.
  if (!input.text.trim()) throw new Error("whatsapp-empty-message");
  if (containsClinicalDetail(input.text)) throw new Error("clinical-detail-not-allowed-on-whatsapp");
  const basic = Buffer.from(`${config.vonageApiKey}:${config.vonageApiSecret}`, "utf8").toString("base64");
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        from: config.vonageFrom,
        to: input.to,
        message_type: "text",
        text: input.text,
        channel: "whatsapp",
      }),
    });
  } catch {
    // Sanitized: fetch errors can embed the URL; keep only a stable code.
    throw new Error("vonage-whatsapp-network-error");
  }
  const data = (await res.json().catch(() => ({}))) as {
    message_uuid?: string;
    messages?: Array<{ id?: string }>;
    id?: string;
    type?: string;
    title?: string;
    code?: string | number;
    error?: { code?: string | number; title?: string; type?: string };
  };
  if (!res.ok) {
    // Sanitized detail: only Vonage's machine-readable type/code/title,
    // slugified and stripped of long digit runs (phone numbers), capped.
    // Never detail/free text, credentials, recipient, or message body.
    const raw = String(data.code ?? data.error?.code ?? data.type ?? data.error?.type ?? data.title ?? data.error?.title ?? "");
    const tail = raw.split("/").filter(Boolean).pop() ?? "";
    const slug = tail.replace(/\d{7,}/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    throw new Error(`vonage-whatsapp-api-${res.status}${slug ? `-${slug}` : ""}`);
  }
  return { platformMessageId: data.message_uuid ?? data.messages?.[0]?.id ?? data.id ?? null };
}

function vonageSandboxSender(config: WhatsAppConfig, fetchImpl: FetchLike): WhatsAppSender {
  return {
    provider: "vonage_sandbox",
    // No approved templates in the sandbox: send the rendered Arabic body
    // as plain text. Without rendered text there is nothing honest to send.
    sendTemplate: async (input) => {
      if (!input.renderedText?.trim()) throw new Error("vonage-sandbox-template-text-required");
      return postVonageSandboxText(config, { to: input.to, text: input.renderedText }, fetchImpl);
    },
    sendText: (input) => postVonageSandboxText(config, { to: input.to, text: input.body }, fetchImpl),
  };
}

// --- 360dialog WhatsApp Sandbox ------------------------------------------------

export const D360_SANDBOX_URL = "https://waba-sandbox.360dialog.io/v1/messages";

async function postD360SandboxText(
  config: WhatsAppConfig,
  input: { to: string; text: string },
  fetchImpl: FetchLike,
): Promise<SendResult> {
  if (!config.d360ApiKey) throw new WhatsAppNotConfiguredError();
  if (!input.text.trim()) throw new Error("whatsapp-empty-message");
  if (containsClinicalDetail(input.text)) throw new Error("clinical-detail-not-allowed-on-whatsapp");
  let res: Response;
  try {
    res = await fetchImpl(D360_SANDBOX_URL, {
      method: "POST",
      headers: {
        "D360-API-KEY": config.d360ApiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: input.to,
        type: "text",
        text: { body: input.text, preview_url: false },
      }),
    });
  } catch {
    throw new Error("d360-whatsapp-network-error");
  }
  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
    error?: { code?: string | number; title?: string; type?: string };
    code?: string | number;
    title?: string;
    type?: string;
  };
  if (!res.ok) {
    const raw = String(data.code ?? data.error?.code ?? data.type ?? data.error?.type ?? data.title ?? data.error?.title ?? "");
    const tail = raw.split("/").filter(Boolean).pop() ?? "";
    const slug = tail.replace(/\d{7,}/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    throw new Error(`d360-whatsapp-api-${res.status}${slug ? `-${slug}` : ""}`);
  }
  return { platformMessageId: data.messages?.[0]?.id ?? null };
}

function d360SandboxSender(config: WhatsAppConfig, fetchImpl: FetchLike): WhatsAppSender {
  return {
    provider: "360dialog_sandbox",
    sendTemplate: async (input) => {
      if (!input.renderedText?.trim()) throw new Error("d360-sandbox-template-text-required");
      return postD360SandboxText(config, { to: input.to, text: input.renderedText }, fetchImpl);
    },
    sendText: (input) => postD360SandboxText(config, { to: input.to, text: input.body }, fetchImpl),
  };
}

// --- provider selection ---------------------------------------------------------

/**
 * The sender for the configured provider. An unknown WHATSAPP_PROVIDER
 * yields a sender whose every send fails closed as not-configured, so a
 * typo can never silently fall back to another backend.
 */
export function createWhatsAppSender(config: WhatsAppConfig, fetchImpl: FetchLike = fetch): WhatsAppSender {
  if (config.provider === "vonage_sandbox") return vonageSandboxSender(config, fetchImpl);
  if (config.provider === "360dialog_sandbox") return d360SandboxSender(config, fetchImpl);
  if (config.provider === "meta") return metaSender(config, fetchImpl);
  const fail = async (): Promise<SendResult> => {
    throw new WhatsAppNotConfiguredError();
  };
  return { provider: "unknown", sendTemplate: fail, sendText: fail };
}

export async function sendTemplateMessage(
  config: WhatsAppConfig,
  input: TemplateSendInput,
  fetchImpl: FetchLike = fetch,
): Promise<SendResult> {
  return createWhatsAppSender(config, fetchImpl).sendTemplate(input);
}

/**
 * Free-text send. Both providers only allow this inside the 24-hour
 * customer-service window (and, in the Vonage sandbox, to joined
 * recipients); outside it the API rejects, which surfaces as a
 * queued-message failure rather than a silent drop.
 */
export async function sendTextMessage(
  config: WhatsAppConfig,
  input: TextSendInput,
  fetchImpl: FetchLike = fetch,
): Promise<SendResult> {
  return createWhatsAppSender(config, fetchImpl).sendText(input);
}
