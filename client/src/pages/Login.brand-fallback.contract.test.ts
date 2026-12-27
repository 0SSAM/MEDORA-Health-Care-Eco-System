import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(import.meta.dirname, "Login.tsx"), "utf8");

describe("login brand contract", () => {
  it("renders the canonical shared MEDORA logo lockup, never an external image", () => {
    expect(source).toContain('import { MedoraLockup } from "@/components/MedoraLogo";');
    expect(source).toContain('aria-label="MEDORA Health Care Eco System"');
    expect(source).not.toContain("manus-storage");
    expect(source).not.toContain("MEDORA_LOGO_PRIMARY");
  });

  it("keeps the authenticated workspace flow intact", () => {
    expect(source).toContain('window.location.assign("/workspace");');
    expect(source).toContain('setLocation("/workspace")');
    expect(source).toContain('internalLogin.mutate({ username, password });');
  });

  it("only offers OAuth admin sign-in when it is configured", () => {
    expect(source).toContain("isOAuthConfigured()");
    expect(source).toContain("adminNotConfigured");
  });

  it("is honest that reset-link delivery is not configured", () => {
    expect(source).toContain("recoveryHonest");
    expect(source).not.toContain("requestPasswordReset");
  });
});
