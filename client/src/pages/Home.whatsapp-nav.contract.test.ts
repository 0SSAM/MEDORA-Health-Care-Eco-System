import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const home = readFileSync(resolve(import.meta.dirname, "Home.tsx"), "utf8");
const localization = readFileSync(
  resolve(import.meta.dirname, "../contexts/LocalizationContext.tsx"),
  "utf8"
);

describe("WhatsApp navigation discoverability", () => {
  it("lists WhatsApp in the module menu and smart search", () => {
    expect(home).toContain('id: "whatsapp"');
    expect(home).toContain("whatsapp واتساب رسائل المرضى");
    expect(home).toContain('"whatsapp",\n    ],\n  },\n  {\n    id: "business"');
    expect(localization).toContain('"home.module.whatsapp": "تواصل واتساب"');
    expect(localization).toContain(
      '"home.module.whatsapp": "WhatsApp Communication"'
    );
  });

  it("opens the WhatsApp center from the workspace", () => {
    expect(home).toContain('import("./WhatsAppCenter")');
    expect(home).toContain('if (active === "whatsapp")');
    expect(home).toContain("<WhatsAppCenterPage />");
  });
});
