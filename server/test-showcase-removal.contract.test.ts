import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const projectFile = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const appSource = projectFile("client/src/App.tsx");

import { existsSync } from "node:fs";
describe("demo and showcase surfaces are removed from the shipped build", () => {
  it("no demo route, no demo workspace file, welcome route is the only public surface", () => {
    const appSource = projectFile("client/src/App.tsx");
    expect(appSource).not.toContain("/demo");
    expect(appSource).not.toContain("DemoWorkspace");
    expect(existsSync(resolve(process.cwd(), "client/src/pages/DemoWorkspace.tsx"))).toBe(false);
    expect(appSource).toContain("isPublicSurface");
  });
});

describe("demo/test account is completely removed", () => {
  it("no default admin/admin password is provisioned on fresh installs", () => {
    const embedded = projectFile("server/_core/embedded-database.ts");
    expect(embedded).not.toContain('MEDORA_ADMIN_PASSWORD || "admin"');
    expect(embedded).toContain("initial-admin-password.txt");
    expect(embedded).toContain("deactivateDemoCredentials");
  });
  it("README documents no demo credentials", () => {
    const readme = projectFile("README.md");
    expect(readme).not.toContain("password: `admin`");
  });
  it("login page has no demo hint or button", () => {
    const login = projectFile("client/src/pages/Login.tsx");
    expect(login.toLowerCase()).not.toContain("demo");
    expect(login).not.toContain("admin/admin");
  });
});
