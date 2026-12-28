import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildPasswordResetEmail,
  buildPasswordResetUrl,
  createPasswordRecoveryRateLimiter,
  getPasswordRecoveryConfig,
  isPasswordRecoveryEmailConfigured,
  normalizeRecoveryIdentifier,
  parsePublicBaseUrl,
  processPasswordRecoveryRequest,
  type PasswordRecoveryDeps,
  type RecoveryAccount,
} from "./password-recovery-email";

const configuredEnv = {
  SMTP_HOST: "smtp.hospital.org",
  SMTP_FROM: "medora@hospital.org",
  PUBLIC_BASE_URL: "https://medora.hospital.org/",
} as NodeJS.ProcessEnv;

describe("password recovery configuration (fail-closed)", () => {
  it("is unconfigured without SMTP or PUBLIC_BASE_URL", () => {
    expect(isPasswordRecoveryEmailConfigured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(isPasswordRecoveryEmailConfigured({ SMTP_HOST: "smtp.hospital.org", SMTP_FROM: "a@hospital.org" } as NodeJS.ProcessEnv)).toBe(false);
    expect(isPasswordRecoveryEmailConfigured({ PUBLIC_BASE_URL: "https://medora.hospital.org" } as NodeJS.ProcessEnv)).toBe(false);
    expect(getPasswordRecoveryConfig(configuredEnv)?.publicBaseUrl).toBe("https://medora.hospital.org");
    expect(isPasswordRecoveryEmailConfigured(configuredEnv)).toBe(true);
  });

  it("requires https PUBLIC_BASE_URL except loopback, and rejects credentials/query", () => {
    expect(parsePublicBaseUrl({ PUBLIC_BASE_URL: "http://medora.hospital.org" } as NodeJS.ProcessEnv)).toBeNull();
    expect(parsePublicBaseUrl({ PUBLIC_BASE_URL: "http://localhost:3000/" } as NodeJS.ProcessEnv)).toBe("http://localhost:3000");
    expect(parsePublicBaseUrl({ PUBLIC_BASE_URL: "https://user:pass@medora.hospital.org" } as NodeJS.ProcessEnv)).toBeNull();
    expect(parsePublicBaseUrl({ PUBLIC_BASE_URL: "https://medora.hospital.org/?x=1" } as NodeJS.ProcessEnv)).toBeNull();
    expect(parsePublicBaseUrl({ PUBLIC_BASE_URL: "not a url" } as NodeJS.ProcessEnv)).toBeNull();
  });

  it("builds the reset link on PUBLIC_BASE_URL", () => {
    expect(buildPasswordResetUrl("https://medora.hospital.org/", "tok en+/="))
      .toBe("https://medora.hospital.org/login?resetToken=tok%20en%2B%2F%3D");
  });
});

describe("recovery identifier", () => {
  it("accepts username or email, rejects anything else", () => {
    expect(normalizeRecoveryIdentifier("  Cashier.Branch1 ")).toEqual({ kind: "username", value: "cashier.branch1" });
    expect(normalizeRecoveryIdentifier("Nurse@Hospital.org")).toEqual({ kind: "email", value: "nurse@hospital.org" });
    expect(normalizeRecoveryIdentifier("ab")).toBeNull();
    expect(normalizeRecoveryIdentifier("not an email@")).toBeNull();
    expect(normalizeRecoveryIdentifier("user name")).toBeNull();
    expect(normalizeRecoveryIdentifier("")).toBeNull();
  });
});

describe("bilingual reset email", () => {
  it("contains Arabic and English copy, the link, expiry, and single-use warning", () => {
    const email = buildPasswordResetEmail({ resetUrl: "https://medora.hospital.org/login?resetToken=abc" });
    expect(email.subject).toContain("إعادة تعيين كلمة المرور");
    expect(email.subject).toContain("Password reset");
    for (const body of [email.text, email.html]) {
      expect(body).toContain("https://medora.hospital.org/login?resetToken=abc");
      expect(body).toContain("30");
      expect(body).toContain("مرة واحدة");
      expect(body.toLowerCase()).toContain("only once");
    }
    expect(email.html).toContain('dir="rtl"');
    expect(email.html).toContain('dir="ltr"');
  });

  it("escapes the link in HTML", () => {
    const email = buildPasswordResetEmail({ resetUrl: 'https://x.org/login?resetToken="><script>' });
    expect(email.html).not.toContain("<script>");
  });
});

describe("recovery rate limiter", () => {
  it("limits per identifier and per client within the window", () => {
    const limiter = createPasswordRecoveryRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < 3; i += 1) expect(limiter.tryConsume("id-a", `ip-${i}`, now)).toBe(true);
    expect(limiter.tryConsume("id-a", "ip-new", now)).toBe(false);
    expect(limiter.tryConsume("id-b", "ip-new", now)).toBe(true);
    // Window expiry frees the identifier again.
    expect(limiter.tryConsume("id-a", "ip-new", now + 15 * 60 * 1000 + 1)).toBe(true);

    const byClient = createPasswordRecoveryRateLimiter();
    for (let i = 0; i < 10; i += 1) expect(byClient.tryConsume(`id-${i}`, "ip-x", now)).toBe(true);
    expect(byClient.tryConsume("id-other", "ip-x", now)).toBe(false);
  });
});

function makeDeps(overrides: Partial<PasswordRecoveryDeps> = {}): PasswordRecoveryDeps & {
  sent: Array<{ to: string; text: string }>;
  created: Array<{ token: string; expiresAt: Date }>;
  invalidated: string[];
  audited: Array<{ username?: string | null; userId?: number | null }>;
} {
  const sent: Array<{ to: string; text: string }> = [];
  const created: Array<{ token: string; expiresAt: Date }> = [];
  const invalidated: string[] = [];
  const audited: Array<{ username?: string | null; userId?: number | null }> = [];
  const account: RecoveryAccount = { userId: 7, credentialId: 9, username: "nurse.one", email: "nurse@hospital.org", active: true };
  return {
    sent, created, invalidated, audited,
    config: getPasswordRecoveryConfig(configuredEnv),
    limiter: createPasswordRecoveryRateLimiter(),
    findAccount: vi.fn(async () => account),
    createToken: vi.fn(async input => { created.push({ token: input.token, expiresAt: input.expiresAt }); }),
    invalidateToken: vi.fn(async token => { invalidated.push(token); }),
    createTokenValue: () => "test-token-value-0123456789abcdef",
    sendEmail: vi.fn(async (_config, message) => { sent.push({ to: message.to, text: message.text }); }),
    recordRequested: vi.fn(async input => { audited.push(input); }),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

describe("processPasswordRecoveryRequest", () => {
  it("sends a 30-minute single-use link to the account email when configured", async () => {
    const deps = makeDeps();
    const result = await processPasswordRecoveryRequest(deps, { identifier: "Nurse@Hospital.org", clientKey: "1.2.3.4" });
    expect(result).toEqual({ deliveryConfigured: true, outcome: "accepted" });
    expect(deps.sent).toHaveLength(1);
    expect(deps.sent[0].to).toBe("nurse@hospital.org");
    expect(deps.sent[0].text).toContain("https://medora.hospital.org/login?resetToken=test-token-value-0123456789abcdef");
    expect(deps.created[0].expiresAt.getTime() - 1_700_000_000_000).toBe(30 * 60 * 1000);
    // Audit carries the username, never the e-mail identifier.
    expect(deps.audited).toEqual([{ username: "nurse.one", userId: 7 }]);
  });

  it("is generic and sends nothing for unknown, disabled, or email-less accounts", async () => {
    for (const account of [
      undefined,
      { userId: 7, credentialId: 9, username: "nurse.one", email: "nurse@hospital.org", active: false },
      { userId: 7, credentialId: 9, username: "nurse.one", email: null, active: true },
      { userId: 7, credentialId: 9, username: "doctor", email: "doctor@medora.local", active: true },
    ] as Array<RecoveryAccount | undefined>) {
      const deps = makeDeps({ findAccount: vi.fn(async () => account) });
      const result = await processPasswordRecoveryRequest(deps, { identifier: "nurse.one", clientKey: "1.2.3.4" });
      expect(result).toEqual({ deliveryConfigured: true, outcome: "accepted" });
      expect(deps.sent).toHaveLength(0);
      expect(deps.created).toHaveLength(0);
    }
  });

  it("fails closed when unconfigured: no token, no email, honest outcome", async () => {
    const deps = makeDeps({ config: null });
    const result = await processPasswordRecoveryRequest(deps, { identifier: "nurse.one", clientKey: "1.2.3.4" });
    expect(result).toEqual({ deliveryConfigured: false, outcome: "unconfigured" });
    expect(deps.sent).toHaveLength(0);
    expect(deps.created).toHaveLength(0);
    expect(deps.findAccount).not.toHaveBeenCalled();
  });

  it("rate-limits repeated requests for the same identifier", async () => {
    const deps = makeDeps();
    for (let i = 0; i < 3; i += 1) {
      expect((await processPasswordRecoveryRequest(deps, { identifier: "nurse.one", clientKey: `10.0.0.${i}` })).outcome).toBe("accepted");
    }
    const limited = await processPasswordRecoveryRequest(deps, { identifier: "nurse.one", clientKey: "10.0.0.99" });
    expect(limited).toEqual({ deliveryConfigured: true, outcome: "rate_limited" });
    expect(deps.sent).toHaveLength(3);
  });

  it("invalidates the token when delivery fails", async () => {
    const onDeliveryError = vi.fn();
    const deps = makeDeps({
      sendEmail: vi.fn(async () => { throw new Error("smtp down"); }),
      onDeliveryError,
    });
    const result = await processPasswordRecoveryRequest(deps, { identifier: "nurse.one", clientKey: "1.2.3.4" });
    expect(result.outcome).toBe("accepted");
    expect(deps.invalidated).toEqual(["test-token-value-0123456789abcdef"]);
    expect(onDeliveryError).toHaveBeenCalledOnce();
  });
});

describe("router contract", () => {
  const source = readFileSync(resolve(import.meta.dirname, "../routers.ts"), "utf8");
  it("exposes account-independent status and generic configured response", () => {
    expect(source).toContain("passwordRecoveryStatus");
    expect(source).toContain("deliveryConfigured: true as const");
    expect(source).toContain("deliveryConfigured: false as const");
    expect(source).toContain("processPasswordRecoveryRequest");
    // Unawaited dispatch when configured (timing anti-enumeration).
    expect(source).toContain("void work.catch");
  });
});
