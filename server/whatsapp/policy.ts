/**
 * policy.ts — WhatsApp patient-communication policy (pure, testable).
 *
 * Hard rules enforced here:
 *  - Sending is env-gated and OFF unless Meta credentials are configured.
 *  - No clinical details in WhatsApp messages: templates carry only
 *    appointment/reminder/general information, and free-text/template
 *    parameters are screened for clinical keywords before queueing.
 *  - Patients must opt in first; STOP/إلغاء opts out immediately.
 */
import { createHash } from "node:crypto";

export interface WhatsAppConfig {
  accessToken: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
  apiVersion: string;
  reminderOffsetsHours: number[];
  defaultOrganizationId: number;
}

export function readWhatsAppConfig(env: NodeJS.ProcessEnv = process.env): WhatsAppConfig {
  const offsets = (env.WHATSAPP_REMINDER_OFFSETS_HOURS ?? "24,2")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v) && v > 0 && v <= 24 * 14);
  return {
    accessToken: env.WHATSAPP_ACCESS_TOKEN?.trim() ?? "",
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "",
    // Task name WHATSAPP_VERIFY_TOKEN; legacy name kept as alias.
    verifyToken: (env.WHATSAPP_VERIFY_TOKEN ?? env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? "").trim(),
    appSecret: env.WHATSAPP_APP_SECRET?.trim() ?? "",
    apiVersion: env.WHATSAPP_API_VERSION?.trim() || "v21.0",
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
}

/** Status for the settings UI — never includes secret values. */
export function whatsappConfigStatus(config: WhatsAppConfig): WhatsAppConfigStatus {
  const missing: string[] = [];
  if (!config.accessToken) missing.push("WHATSAPP_ACCESS_TOKEN");
  if (!config.phoneNumberId) missing.push("WHATSAPP_PHONE_NUMBER_ID");
  if (!config.verifyToken) missing.push("WHATSAPP_VERIFY_TOKEN");
  if (!config.appSecret) missing.push("WHATSAPP_APP_SECRET");
  return {
    configured: missing.length === 0,
    sendingReady: Boolean(config.accessToken && config.phoneNumberId),
    webhookReady: Boolean(config.verifyToken && config.appSecret),
    missing,
    reminderOffsetsHours: config.reminderOffsetsHours,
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
