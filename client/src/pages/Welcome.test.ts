import { describe, expect, it } from "vitest";
import { welcomeRoutes } from "./Welcome";

describe("Welcome screen routes", () => {
  it("keeps only the public login destination (no workspace entry button)", async () => {
    expect(welcomeRoutes.login).toBe("/login");
    expect(welcomeRoutes).not.toHaveProperty("workspace");
    const { readFileSync } = await import("node:fs");
    const welcome = readFileSync(new URL("./Welcome.tsx", import.meta.url), "utf8");
    const schema = readFileSync(new URL("../lib/publicExperienceSchema.ts", import.meta.url), "utf8");
    expect(welcome).not.toContain("welcomeRoutes.workspace");
    expect(schema).not.toContain("دخول مساحة العمل");
    expect(schema).not.toContain("Enter your workspace");
  });
});

describe("Welcome public security", () => {
  it("never exposes bootstrap credentials on the public page", async () => {
    const { readFileSync } = await import("node:fs");
    const schema = readFileSync(new URL("../lib/publicExperienceSchema.ts", import.meta.url), "utf8");
    const welcome = readFileSync(new URL("./Welcome.tsx", import.meta.url), "utf8");
    expect(schema).not.toContain("admin / admin");
    expect(schema).not.toContain("adminBootstrap");
    expect(welcome).not.toContain("adminBootstrap");
  });
});
