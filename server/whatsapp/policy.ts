/**
 * policy.ts — WhatsApp patient-communication policy (pure, testable).
 *
 * Hard rules enforced here:
 *  - Sending is env-gated and OFF unless the selected provider
 *    (WHATSAPP_PROVIDER: Meta Cloud API by default, or the Vonage WhatsApp
 *    Sandbox) is fully configured; an unknown provider fails closed.
 *  - No clinical details in WhatsApp messages: templates carry only
 *    appointment/reminder/general information, and free-text/template
 *    parameters are screened for clinical keywords before queueing.
 *  - Patients must opt in first; STOP/إلغاء opts out immediately.
 */
import { createHash } from "node:crypto";

/** Sending backend selected by WHATSAPP_PROVIDER (unset = Meta, legacy). */
export type WhatsAppProvider = "meta" | "vonage_sandbox" | "360dialog_sandbox" | "unknown";

export interface WhatsAppConfig {
  provider: WhatsAppProvider;
  // Meta WhatsApp Cloud API
  accessToken: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
  apiVersion: string;
  // Vonage WhatsApp Sandbox (Messages API sandbox endpoint)
  vonageApiKey: string;
  vonageApiSecret: string;
  /** Sandbox sender number, digits only (e.g. 14157386102). */
  vonageFrom: string;
  /** Optional sandbox base/full URL override; empty = Vonage default. */
  vonageSandboxUrl: string;
  // 360dialog WhatsApp Sandbox (key tied to the tester's own number)
  d360ApiKey: string;
  reminderOffsetsHours: number[];
  defaultOrganizationId: number;
}

function readProvider(raw: string | undefined): WhatsAppProvider {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value || value === "meta" || value === "meta_cloud" || value === "cloud") return "meta";
  if (value === "vonage_sandbox" || value === "vonage") return "vonage_sandbox";
  if (value === "360dialog_sandbox" || value === "360dialog") return "360dialog_sandbox";
  return "unknown";
}

export function readWhatsAppConfig(env: NodeJS.ProcessEnv = process.env): WhatsAppConfig {
  const offsets = (env.WHATSAPP_REMINDER_OFFSETS_HOURS ?? "24,2")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v) && v > 0 && v <= 24 * 14);
  return {
    provider: readProvider(env.WHATSAPP_PROVIDER),
    accessToken: env.WHATSAPP_ACCESS_TOKEN?.trim() ?? "",
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "",
    // Task name WHATSAPP_VERIFY_TOKEN; legacy name kept as alias.
    verifyToken: (env.WHATSAPP_VERIFY_TOKEN ?? env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? "").trim(),
    appSecret: env.WHATSAPP_APP_SECRET?.trim() ?? "",
    apiVersion: env.WHATSAPP_API_VERSION?.trim() || "v21.0",
    vonageApiKey: env.VONAGE_API_KEY?.trim() ?? "",
    vonageApiSecret: env.VONAGE_API_SECRET?.trim() ?? "",
    // Sender is a shared sandbox number; keep digits only (strip +/spaces).
    vonageFrom: (env.VONAGE_WHATSAPP_SANDBOX_FROM ?? "").replace(/\D/g, ""),
    vonageSandboxUrl: env.VONAGE_WHATSAPP_SANDBOX_URL?.trim() ?? "",
    d360ApiKey: env.D360_API_KEY?.trim() ?? "",
    reminderOffsetsHours: offsets.length ? [...new Set(offsets)].sort((a, b) => b - a) : [24, 2],
    defaultOrganizationId: Number(env.MEDORA_DEFAULT_ORG_ID ?? 1) || 1,
  };
}

export interface WhatsAppConfigStatus {
  configured: boolean;
  sendingReady: boolean;
  webhookReady: boolean;
  missing: string[];
  reminderOffsetsHours: number[];
  provider: WhatsAppProvider;
  /** True only for the Vonage sandbox (test-only, joined recipients). */
  sandbox: boolean;
  /** Meta approved templates; false in the sandbox (plain text only). */
  templatesSupported: boolean;
  /** Honest, user-facing limitation codes for the admin UI. */
  limitations: string[];
}

/** Status for the settings UI — never includes secret values. */
export function whatsappConfigStatus(config: WhatsAppConfig): WhatsAppConfigStatus {
  const base = { reminderOffsetsHours: config.reminderOffsetsHours, provider: config.provider };
  if (config.provider === "vonage_sandbox") {
    const missing: string[] = [];
    if (!config.vonageApiKey) missing.push("VONAGE_API_KEY");
    if (!config.vonageApiSecret) missing.push("VONAGE_API_SECRET");
    if (!/^[1-9]\d{7,14}$/.test(config.vonageFrom)) missing.push("VONAGE_WHATSAPP_SANDBOX_FROM");
    const sendingReady = missing.length === 0;
    return {
      ...base,
      // No Vonage inbound webhook is wired: sending can be ready while
      // replies/opt-out keywords over WhatsApp are not received here.
      configured: sendingReady,
      sendingReady,
      webhookReady: false,
      missing,
      sandbox: true,
      templatesSupported: false,
      limitations: [
        "sandbox-joined-recipients-only",
        "sandbox-24h-window-plain-text",
        "sandbox-no-approved-templates",
        "sandbox-shared-sender-number",
        "sandbox-no-inbound-webhook",
      ],
    };
  }
  if (config.provider === "360dialog_sandbox") {
    const missing: string[] = [];
    if (!config.d360ApiKey) missing.push("D360_API_KEY");
    const sendingReady = missing.length === 0;
    return {
      ...base,
      configured: sendingReady,
      sendingReady,
      webhookReady: false,
      missing,
      sandbox: true,
      templatesSupported: false,
      limitations: [
        "sandbox-own-number-only",
        "sandbox-24h-window-plain-text",
        "sandbox-no-approved-templates",
        "sandbox-shared-sender-number",
        "sandbox-no-inbound-webhook",
      ],
    };
  }
  if (config.provider === "unknown") {
    // Fail closed on a typo'd WHATSAPP_PROVIDER instead of guessing a sender.
    return {
      ...base,
      configured: false,
      sendingReady: false,
      webhookReady: false,
      missing: ["WHATSAPP_PROVIDER"],
      sandbox: false,
      templatesSupported: false,
      limitations: ["unknown-provider"],
    };
  }
  const missing: string[] = [];
  if (!config.accessToken) missing.push("WHATSAPP_ACCESS_TOKEN");
  if (!config.phoneNumberId) missing.push("WHATSAPP_PHONE_NUMBER_ID");
  if (!config.verifyToken) missing.push("WHATSAPP_VERIFY_TOKEN");
  if (!config.appSecret) missing.push("WHATSAPP_APP_SECRET");
  return {
    ...base,
    configured: missing.length === 0,
    sendingReady: Boolean(config.accessToken && config.phoneNumberId),
    webhookReady: Boolean(config.verifyToken && config.appSecret),
    missing,
    sandbox: false,
    templatesSupported: true,
    limitations: [],
  };
}

/**
 * Normalize a phone number to WhatsApp wa_id digits (country code + number).
 * Egyptian local numbers (01xxxxxxxxx) become 20xxxxxxxxxx; a leading + or 00
 * is stripped. Returns null when the result is not a plausible wa_id.
 */
export function normalizePhone(input: string): string | null {
  let digits = String(input ?? "").replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00")) digits = digits.slice(2);
  digits = digits.replace(/\D/g, "");
  if (/^01[0125]\d{8}$/.test(digits)) digits = `20${digits.slice(1)}`;
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

export function phoneHash(normalizedPhone: string): string {
  return createHash("sha256").update(`whatsapp-phone:v1:${normalizedPhone}`).digest("hex");
}

export function maskPhone(normalizedPhone: string): string {
  if (normalizedPhone.length <= 5) return "***";
  return `${normalizedPhone.slice(0, 3)}***${normalizedPhone.slice(-2)}`;
}

const OPT_OUT_WORDS = new Set([
  "stop", "unsubscribe", "cancel", "optout", "opt-out",
  "إلغاء", "الغاء", "إيقاف", "ايقاف", "توقف", "لا أريد", "لا اريد",
]);
const OPT_IN_WORDS = new Set([
  "start", "subscribe", "optin", "opt-in", "yes",
  "اشتراك", "ابدأ", "ابدا", "موافق", "نعم",
]);

function normalizeKeyword(body: string): string {
  return body.trim().toLowerCase().replace(/[.!؟?،,]+$/g, "").trim();
}

export function isOptOutMessage(body: string): boolean {
  return OPT_OUT_WORDS.has(normalizeKeyword(body));
}

export function isOptInMessage(body: string): boolean {
  return OPT_IN_WORDS.has(normalizeKeyword(body));
}

/**
 * Clinical-content guard: WhatsApp is not a clinical channel. Any template
 * parameter or free text containing diagnosis/medication/lab terms is
 * rejected before queueing, so staff cannot accidentally send health details.
 */
const CLINICAL_TERMS = [
  "diagnosis", "diagnosed", "prescription", "medication", "dosage", "lab result",
  "تشخيص", "روشتة", "وصفة طبية", "دواء", "جرعة", "نتيجة تحليل", "نتائج التحاليل",
  "أشعة", "ضغط الدم", "سكر الدم", "حمل", "سرطان", "فيروس",
];

export function containsClinicalDetail(text: string): boolean {
  const lower = ` ${text.toLowerCase()} `;
  return CLINICAL_TERMS.some((term) => lower.includes(term.toLowerCase()));
}

export interface WhatsAppTemplate {
  key: string;
  /** Name to register in Meta WhatsApp Manager (must match exactly). */
  metaName: string;
  languageCode: string;
  category: "utility" | "marketing";
  titleAr: string;
  /** Arabic body with {{1}}, {{2}}… placeholders, as submitted to Meta. */
  bodyAr: string;
  variables: string[];
}

export const WHATSAPP_TEMPLATES: WhatsAppTemplate[] = [
  {
    key: "appointment_confirmation",
    metaName: "medora_appointment_confirmation",
    languageCode: "ar",
    category: "utility",
    titleAr: "تأكيد حجز موعد",
    bodyAr: "مرحبًا {{1}}، تم تأكيد موعدك في {{2}} يوم {{3}} الساعة {{4}}. لإلغاء أو تغيير الموعد رد على هذه الرسالة. لإيقاف الرسائل أرسل: إلغاء",
    variables: ["patientName", "facilityName", "date", "time"],
  },
  {
    key: "appointment_reminder",
    metaName: "medora_appointment_reminder",
    languageCode: "ar",
    category: "utility",
    titleAr: "تذكير بموعد",
    bodyAr: "مرحبًا {{1}}، نذكّرك بموعدك في {{2}} يوم {{3}} الساعة {{4}}. يرجى الحضور قبل الموعد بـ15 دقيقة. لإيقاف الرسائل أرسل: إلغاء",
    variables: ["patientName", "facilityName", "date", "time"],
  },
  {
    key: "appointment_reschedule",
    metaName: "medora_appointment_reschedule",
    languageCode: "ar",
    category: "utility",
    titleAr: "تغيير أو إلغاء موعد",
    bodyAr: "مرحبًا {{1}}، نعتذر عن تغيير موعدك في {{2}}. الموعد الجديد: {{3}} الساعة {{4}}. للاستفسار رد على هذه الرسالة. لإيقاف الرسائل أرسل: إلغاء",
    variables: ["patientName", "facilityName", "date", "time"],
  },
  {
    key: "general_announcement",
    metaName: "medora_general_announcement",
    languageCode: "ar",
    category: "marketing",
    titleAr: "إعلان عام",
    bodyAr: "مرحبًا {{1}}، {{2}} — {{3}}. لإيقاف الرسائل أرسل: إلغاء",
    variables: ["patientName", "facilityName", "announcement"],
  },
];

export function getTemplate(key: string): WhatsAppTemplate | null {
  return WHATSAPP_TEMPLATES.find((t) => t.key === key) ?? null;
}

/** Render a template body for preview/logging; throws on missing/clinical params. */
export function renderTemplate(template: WhatsAppTemplate, params: Record<string, string>): string {
  let body = template.bodyAr;
  template.variables.forEach((name, index) => {
    const value = params[name]?.trim();
    if (!value) throw new Error(`missing-template-variable:${name}`);
    if (containsClinicalDetail(value)) throw new Error("clinical-detail-not-allowed-on-whatsapp");
    body = body.replaceAll(`{{${index + 1}}}`, value);
  });
  return body;
}

export function templateParameters(template: WhatsAppTemplate, params: Record<string, string>): string[] {
  // renderTemplate performs validation; reuse it so queueing never skips checks.
  renderTemplate(template, params);
  return template.variables.map((name) => params[name].trim());
}

/**
 * Render a template from its stored positional parameters (outbox rows keep
 * parameters, not bodies). Used by providers without approved templates
 * (Vonage sandbox), which send the rendered Arabic body as plain text.
 * Same validation + clinical guard as renderTemplate.
 */
export function renderTemplateParameters(template: WhatsAppTemplate, parameters: string[]): string {
  const params: Record<string, string> = {};
  template.variables.forEach((name, index) => {
    params[name] = parameters[index] ?? "";
  });
  return renderTemplate(template, params);
}

/** Deterministic idempotency key for one reminder of one appointment. */
export function reminderIdempotencyKey(appointmentId: number, offsetHours: number): string {
  return `wa-reminder:appt:${appointmentId}:h${offsetHours}`;
}

/**
 * Which reminder offsets are due for an appointment at `now`: an offset is
 * due when its send time (scheduledAt - offset) has passed but the
 * appointment itself is still in the future. Catch-up after Render sleep is
 * therefore automatic, and idempotency keys prevent duplicates.
 */
export function dueReminderOffsets(scheduledAt: Date, offsetsHours: number[], now: Date): number[] {
  if (scheduledAt.getTime() <= now.getTime()) return [];
  return offsetsHours.filter((h) => scheduledAt.getTime() - h * 3600_000 <= now.getTime());
}

export function nextRetryDelayMs(attempts: number): number {
  // 1m, 5m, 15m, 60m, then give up (caller caps attempts).
  return [60_000, 300_000, 900_000, 3600_000][Math.min(attempts, 3)];
}

export const MAX_SEND_ATTEMPTS = 5;

/** wa.me click-to-chat fallback link for staff-initiated contact. */
export function waMeLink(phone: string, text?: string): string | null {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const base = `https://wa.me/${normalized}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
