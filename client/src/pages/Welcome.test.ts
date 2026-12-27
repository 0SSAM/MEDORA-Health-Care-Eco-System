import { describe, expect, it } from "vitest";
import { welcomeRoutes } from "./Welcome";

describe("Welcome screen routes", () => {
  it("keeps public login and authenticated workspace destinations explicit", () => {
    expect(welcomeRoutes.login).toBe("/login");
    expect(welcomeRoutes.workspace).toBe("/workspace");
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
