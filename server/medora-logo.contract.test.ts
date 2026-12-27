import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const logoPrimary = "/logo/medora-logo.svg";
const logoMark = "/icons/medora-512.png";

describe("MEDORA logo surfaces", () => {
  it("uses the approved shared logo on application entry surfaces", () => {
    const publicBranding = [
      readFileSync(new URL("../client/src/lib/brand.ts", import.meta.url), "utf8"),
      readFileSync(new URL("../client/src/pages/Login.tsx", import.meta.url), "utf8"),
      readFileSync(new URL("../client/src/pages/Welcome.tsx", import.meta.url), "utf8"),
      readFileSync(new URL("../client/src/pages/Home.tsx", import.meta.url), "utf8"),
      readFileSync(new URL("../client/index.html", import.meta.url), "utf8"),
      readFileSync(new URL("../client/public/manifest.webmanifest", import.meta.url), "utf8"),
    ].join("\n");

    expect(publicBranding).toContain(logoPrimary);
    expect(publicBranding).toContain(logoMark);
    expect(publicBranding).not.toContain('href="/icon-192.svg"');
    expect(publicBranding).not.toContain("/manus-storage/");
  });
});
