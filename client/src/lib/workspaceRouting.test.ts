import { describe, expect, it } from "vitest";
import {
  WORKSPACE_MODULE_IDS,
  moduleFromPath,
  modulePath,
  standaloneLinksForRole,
} from "./workspaceRouting";

describe("workspace URL routing", () => {
  it("lands legacy deep links on their module, not Overview", () => {
    expect(moduleFromPath("/pos")).toBe("pos");
    expect(moduleFromPath("/sales")).toBe("pos");
    expect(moduleFromPath("/operations")).toBe("operations");
    expect(moduleFromPath("/finance")).toBe("finance");
    expect(moduleFromPath("/workspace")).toBe("overview");
  });

  it("round-trips every module through its canonical path", () => {
    for (const id of WORKSPACE_MODULE_IDS) {
      expect(moduleFromPath(modulePath(id))).toBe(id);
    }
    expect(modulePath("aiInsights")).toBe("/workspace/aiInsights");
    expect(modulePath("people")).toBe("/workspace/people");
    expect(modulePath("compounding")).toBe("/workspace/compounding");
  });

  it("rejects unknown workspace paths", () => {
    expect(moduleFromPath("/workspace/nope")).toBeNull();
    expect(moduleFromPath("/delivery")).toBeNull();
    expect(moduleFromPath("/")).toBeNull();
  });

  it("links every standalone page for admins and gates management pages", () => {
    const adminPaths = standaloneLinksForRole("admin").map(link => link.path);
    for (const path of ["/delivery", "/attendance", "/kpi", "/finance-hub", "/supply", "/quality", "/compliance", "/icd11", "/gp-max", "/whatsapp", "/admin"]) {
      expect(adminPaths).toContain(path);
    }
    const cashierPaths = standaloneLinksForRole("cashier").map(link => link.path);
    expect(cashierPaths).toContain("/delivery");
    expect(cashierPaths).toContain("/attendance");
    expect(cashierPaths).not.toContain("/kpi");
    expect(cashierPaths).not.toContain("/finance-hub");
    expect(cashierPaths).not.toContain("/admin");
    expect(standaloneLinksForRole(undefined)).toEqual([]);
  });
});
