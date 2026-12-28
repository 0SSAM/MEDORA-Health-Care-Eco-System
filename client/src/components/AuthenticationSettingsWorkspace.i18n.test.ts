import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve(process.cwd(), "client/src/components/AuthenticationSettingsWorkspace.tsx"), "utf8");

describe("authentication settings bilingual contract", () => {
  it("renders English copy and direction from the active language", () => {
    expect(source).toContain('const interfaceLanguage: InterfaceLanguage = language === "en" ? "en" : "ar"');
    expect(source).toContain('settings: "Security and authentication settings"');
    expect(source).toContain('dir={interfaceLanguage === "ar" ? "rtl" : "ltr"}');
  });
  it("keeps enrolment guarded and recovery copy honest about SMTP state", () => {
    // No separate recovery address is ever saved from this screen, so the
    // field/button stay disabled; delivery goes to the account e-mail only
    // when SMTP is configured, which the copy states in both languages.
    expect(source).toContain("recoveryDetailConfigured");
    expect(source).toContain("recoveryHelpConfigured");
    expect(source).toContain("emailConfigured ? text.recoveryDetailConfigured : text.recoveryDetail");
    expect(source).toContain("type=\"button\" disabled");
    expect(source).toContain("never exposed to the browser");
  });
});
