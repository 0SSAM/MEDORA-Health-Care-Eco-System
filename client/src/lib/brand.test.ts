import { describe, expect, it } from "vitest";
import { MEDORA_LOGO_MARK, MEDORA_LOGO_PRIMARY, MEDORA_OG_IMAGE } from "./brand";

describe("MEDORA branding asset contract", () => {
  it("uses same-origin shipped assets, never external storage URLs", () => {
    expect(MEDORA_LOGO_PRIMARY).toBe("/logo/medora-logo.svg");
    expect(MEDORA_LOGO_MARK).toBe("/icons/medora-512.png");
    expect(MEDORA_OG_IMAGE).toBe("/logo/og-image.png");
    for (const path of [MEDORA_LOGO_PRIMARY, MEDORA_LOGO_MARK, MEDORA_OG_IMAGE]) {
      expect(path).not.toContain("manus-storage");
      expect(path.startsWith("/")).toBe(true);
    }
  });

  it("keeps the primary and compact marks as distinct asset references", () => {
    expect(MEDORA_LOGO_PRIMARY).not.toBe(MEDORA_LOGO_MARK);
  });
});
