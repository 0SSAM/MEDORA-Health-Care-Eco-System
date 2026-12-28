// © 2024-2026 MEDORA Health Care Eco System. All rights reserved. Proprietary and confidential.
/**
 * Password-recovery e-mail delivery (Phase 2).
 *
 * Security contract:
 *  - Delivery is env-gated and fail-closed: without a complete SMTP config
 *    AND a valid PUBLIC_BASE_URL, no token is created and the caller is told
 *    honestly that e-mail recovery is not configured (never a fake "sent").
 *  - When delivery IS configured, every request gets the same generic
 *    response whether the account exists, is disabled, has no usable
 *    e-mail, is rate-limited, or delivery fails (anti-enumeration). The
 *    router additionally dispatches this work without awaiting it, so
 *    response timing does not reveal account existence either.
 *  - Tokens stay single-use with a 30-minute expiry (enforced in db.ts);
 *    issuing a new token invalidates earlier unused ones, and a token whose
 *    e-mail could not be delivered is invalidated immediately.
 *  - Rate limits: 3 requests / 15 min per identifier and 10 / 15 min per
 *    client IP, on top of the generic auth rate limit in _core/security.ts.
 *    Identifiers are hashed before use as limiter keys and e-mail addresses
 *    are never written to the audit log.
 */
import { createHash } from "node:crypto";
import {
  isDeliverableEmailAddress,
  isValidEmailAddress,
  parseSmtpConfig,
  sendSmtpMail,
  type SmtpConfig,
  type SmtpMessage,
} from "./smtp-mailer";

export const PASSWORD_RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const PASSWORD_RESET_TOKEN_TTL_MINUTES = PASSWORD_RESET_TOKEN_TTL_MS / 60_000;
export const RECOVERY_IDENTIFIER_LIMIT = 3;
export const RECOVERY_CLIENT_LIMIT = 10;
export const RECOVERY_RATE_WINDOW_MS = 15 * 60 * 1000;

export type PasswordRecoveryConfig = { smtp: SmtpConfig; publicBaseUrl: string };

/**
 * PUBLIC_BASE_URL must be an absolute origin (optionally with a path prefix)
 * with no credentials/query/fragment. HTTPS is required except for loopback
 * development hosts, so reset links are never minted for a plaintext origin.
 */
export function parsePublicBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol === "http:" && !loopback) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

/** Full delivery config, or `null` when recovery e-mail is not configured. */
export function getPasswordRecoveryConfig(env: NodeJS.ProcessEnv = process.env): PasswordRecoveryConfig | null {
  const smtp = parseSmtpConfig(env);
  const publicBaseUrl = parsePublicBaseUrl(env);
  if (!smtp || !publicBaseUrl) return null;
  return { smtp, publicBaseUrl };
}

export function isPasswordRecoveryEmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return getPasswordRecoveryConfig(env) !== null;
}

export function buildPasswordResetUrl(publicBaseUrl: string, token: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/login?resetToken=${encodeURIComponent(token)}`;
}

export type RecoveryIdentifier = { kind: "username" | "email"; value: string };

/** Accept a username or an e-mail address; anything else is not an identifier. */
export function normalizeRecoveryIdentifier(raw: string): RecoveryIdentifier | null {
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 320) return null;
  if (value.includes("@")) return isValidEmailAddress(value) ? { kind: "email", value } : null;
  return /^[a-z0-9._-]{3,80}$/.test(value) ? { kind: "username", value } : null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string));
}

/** Bilingual (Arabic first, then English) reset e-mail body. */
export function buildPasswordResetEmail(input: { resetUrl: string; expiresMinutes?: number }): Omit<SmtpMessage, "to"> {
  const minutes = input.expiresMinutes ?? PASSWORD_RESET_TOKEN_TTL_MINUTES;
  const url = input.resetUrl;
  const subject = "MEDORA — إعادة تعيين كلمة المرور | Password reset";
  const text = [
    "مرحباً،",
    "",
    "وصلنا طلب لإعادة تعيين كلمة مرور حسابك في منظومة MEDORA.",
    `لإنشاء كلمة مرور جديدة، افتح الرابط التالي خلال ${minutes} دقيقة:`,
    url,
    "",
    "الرابط صالح لمرة واحدة فقط وينتهي بعد المدة المذكورة. إذا لم تطلب إعادة التعيين، تجاهل هذه الرسالة وستبقى كلمة مرورك الحالية كما هي. لا تشارك هذا الرابط مع أي شخص؛ لن يطلبه منك فريق MEDORA أبداً.",
    "",
    "—",
    "",
    "Hello,",
    "",
    "We received a request to reset the password for your MEDORA account.",
    `To create a new password, open the following link within ${minutes} minutes:`,
    url,
    "",
    "The link works only once and expires after the period above. If you did not request a reset, ignore this message and your current password stays unchanged. Never share this link; the MEDORA team will never ask for it.",
  ].join("\n");
  const safeUrl = escapeHtml(url);
  const html = [
    '<div style="font-family:Arial,Tahoma,sans-serif;color:#0d1b2a;line-height:1.7;max-width:560px;margin:0 auto;padding:24px">',
    '<div dir="rtl" lang="ar" style="text-align:right">',
    "<h2 style=\"margin:0 0 12px\">إعادة تعيين كلمة المرور — MEDORA</h2>",
    "<p>وصلنا طلب لإعادة تعيين كلمة مرور حسابك في منظومة MEDORA.</p>",
    `<p>لإنشاء كلمة مرور جديدة، اضغط الزر التالي خلال ${minutes} دقيقة:</p>`,
    `<p><a href="${safeUrl}" style="display:inline-block;background:#0d1b2a;color:#ffffff;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:bold">إعادة تعيين كلمة المرور</a></p>`,
    `<p style="font-size:13px;color:#475569">أو انسخ هذا الرابط في متصفحك:<br><a href="${safeUrl}">${safeUrl}</a></p>`,
    "<p style=\"font-size:13px;color:#475569\">الرابط صالح لمرة واحدة فقط وينتهي بعد المدة المذكورة. إذا لم تطلب إعادة التعيين، تجاهل هذه الرسالة وستبقى كلمة مرورك الحالية كما هي. لا تشارك هذا الرابط مع أي شخص.</p>",
    "</div>",
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">',
    '<div dir="ltr" lang="en">',
    "<h2 style=\"margin:0 0 12px\">Password reset — MEDORA</h2>",
    "<p>We received a request to reset the password for your MEDORA account.</p>",
    `<p>To create a new password, use the button below within ${minutes} minutes:</p>`,
    `<p><a href="${safeUrl}" style="display:inline-block;background:#0d1b2a;color:#ffffff;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:bold">Reset password</a></p>`,
    `<p style="font-size:13px;color:#475569">Or copy this link into your browser:<br><a href="${safeUrl}">${safeUrl}</a></p>`,
    "<p style=\"font-size:13px;color:#475569\">The link works only once and expires after the period above. If you did not request a reset, ignore this message and your current password stays unchanged. Never share this link.</p>",
    "</div></div>",
  ].join("\n");
  return { subject, text, html };
}

/** Fixed-window limiter with bounded memory; keys are pre-hashed by callers. */
export class FixedWindowRateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxEntries = 10_000,
  ) {}

  private current(key: string, now: number) {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) return undefined;
    return bucket;
  }

  /** True when another hit would exceed the limit (does not consume). */
  isLimited(key: string, now = Date.now()): boolean {
    return (this.current(key, now)?.count ?? 0) >= this.limit;
  }

  record(key: string, now = Date.now()): void {
    const bucket = this.current(key, now);
    if (bucket) { bucket.count += 1; return; }
    if (this.buckets.size >= this.maxEntries) {
      const oldest = this.buckets.keys().next().value as string | undefined;
      if (oldest) this.buckets.delete(oldest);
    }
    this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  /** Consume one hit if allowed. */
  tryConsume(key: string, now = Date.now()): boolean {
    if (this.isLimited(key, now)) return false;
    this.record(key, now);
    return true;
  }
}

export type PasswordRecoveryRateLimiter = {
  /** Consume one identifier + client hit atomically; false when limited. */
  tryConsume(identifierKey: string, clientKey: string, now?: number): boolean;
};

export function createPasswordRecoveryRateLimiter(): PasswordRecoveryRateLimiter {
  const byIdentifier = new FixedWindowRateLimiter(RECOVERY_IDENTIFIER_LIMIT, RECOVERY_RATE_WINDOW_MS);
  const byClient = new FixedWindowRateLimiter(RECOVERY_CLIENT_LIMIT, RECOVERY_RATE_WINDOW_MS);
  return {
    tryConsume(identifierKey, clientKey, now = Date.now()) {
      if (byIdentifier.isLimited(identifierKey, now) || byClient.isLimited(clientKey, now)) return false;
      byIdentifier.record(identifierKey, now);
      byClient.record(clientKey, now);
      return true;
    },
  };
}

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export type RecoveryAccount = {
  userId: number;
  credentialId: number;
  username: string;
  email: string | null;
  active: boolean;
};

export type PasswordRecoveryDeps = {
  config: PasswordRecoveryConfig | null;
  limiter: PasswordRecoveryRateLimiter;
  /** Resolve by username/e-mail; `undefined` for unknown or ambiguous. */
  findAccount: (identifier: RecoveryIdentifier) => Promise<RecoveryAccount | undefined>;
  createToken: (input: { userId: number; credentialId: number; token: string; expiresAt: Date }) => Promise<void>;
  invalidateToken: (token: string) => Promise<void>;
  createTokenValue: () => string;
  sendEmail?: (config: PasswordRecoveryConfig, message: SmtpMessage) => Promise<void>;
  recordRequested: (input: { username?: string | null; userId?: number | null }) => Promise<void>;
  onDeliveryError?: (error: unknown) => void;
  now?: () => number;
};

export type PasswordRecoveryOutcome = {
  deliveryConfigured: boolean;
  outcome: "accepted" | "rate_limited" | "unconfigured" | "invalid_identifier";
};

/**
 * Process one recovery request. The outcome is for server-side logging/tests
 * only: when delivery is configured the router must return the same generic
 * response for every outcome except `unconfigured`.
 */
export async function processPasswordRecoveryRequest(
  deps: PasswordRecoveryDeps,
  input: { identifier: string; clientKey: string },
): Promise<PasswordRecoveryOutcome> {
  const deliveryConfigured = deps.config !== null;
  const now = deps.now?.() ?? Date.now();
  const identifier = normalizeRecoveryIdentifier(input.identifier);
  const identifierKey = hashKey(identifier ? `${identifier.kind}:${identifier.value}` : `raw:${input.identifier.trim().toLowerCase()}`);
  const clientKey = hashKey(`client:${input.clientKey || "unknown"}`);

  if (!deps.limiter.tryConsume(identifierKey, clientKey, now)) {
    return { deliveryConfigured, outcome: "rate_limited" };
  }
  if (!identifier) return { deliveryConfigured, outcome: "invalid_identifier" };

  if (!deps.config) {
    // Fail closed: no token is minted for a channel that cannot deliver it.
    await deps.recordRequested({ username: identifier.kind === "username" ? identifier.value : null }).catch(() => undefined);
    return { deliveryConfigured: false, outcome: "unconfigured" };
  }

  let account: RecoveryAccount | undefined;
  try {
    account = await deps.findAccount(identifier);
  } catch (error) {
    deps.onDeliveryError?.(error);
    return { deliveryConfigured, outcome: "accepted" };
  }
  await deps.recordRequested({
    username: account?.username ?? (identifier.kind === "username" ? identifier.value : null),
    userId: account?.userId ?? null,
  }).catch(() => undefined);

  if (!account || !account.active || !isDeliverableEmailAddress(account.email)) {
    return { deliveryConfigured, outcome: "accepted" };
  }

  const token = deps.createTokenValue();
  try {
    await deps.createToken({
      userId: account.userId,
      credentialId: account.credentialId,
      token,
      expiresAt: new Date(now + PASSWORD_RESET_TOKEN_TTL_MS),
    });
    const resetUrl = buildPasswordResetUrl(deps.config.publicBaseUrl, token);
    const email = buildPasswordResetEmail({ resetUrl });
    const send = deps.sendEmail ?? ((config, message) => sendSmtpMail(config.smtp, message));
    await send(deps.config, { to: account.email.trim(), ...email });
  } catch (error) {
    // A link that never arrived must not stay usable.
    await deps.invalidateToken(token).catch(() => undefined);
    deps.onDeliveryError?.(error);
  }
  return { deliveryConfigured, outcome: "accepted" };
}
