import { describe, expect, it } from "vitest";
import {
  parseRoleAccountsJson,
  provisionRoleAccounts,
  type RoleAccountQuery,
} from "./role-accounts-provisioning";

const PASSWORD = "Str0ngPassw0rd!x";
const DOCTOR = {
  username: "Doctor",
  password: PASSWORD,
  name: "Doctor",
  nameAr: "طبيب",
  email: "doctor@medora.local",
  appRole: "user",
  organizationRole: "clinical_lead",
  rbacRole: "doctor",
};
const NURSE = {
  username: "nurse",
  password: PASSWORD,
  name: "Nurse",
  nameAr: "تمريض",
  email: "nurse@medora.local",
  appRole: "user",
  organizationRole: "staff",
  rbacRole: "nurse",
};

/** Tiny in-memory stand-in for the tables provisioning touches. */
function fakeDb() {
  const credentials = new Map<string, { id: number; userId: number; passwordHash: string }>();
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let nextUserId = 100;
  const query: RoleAccountQuery = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes("FROM organizations")) return [{ id: 1 }];
    if (sql.includes("FROM branches")) return [{ id: 1 }];
    if (sql.includes("FROM internal_credentials")) {
      const found = credentials.get(String(params[0]));
      return found ? [{ id: found.id, userId: found.userId }] : [];
    }
    if (sql.startsWith("INSERT INTO users")) return { insertId: nextUserId++ };
    if (sql.startsWith("INSERT INTO internal_credentials")) {
      credentials.set(String(params[1]), {
        id: credentials.size + 1,
        userId: Number(params[0]),
        passwordHash: String(params[2]),
      });
      return { insertId: credentials.size };
    }
    if (sql.includes("FROM rbac_roles")) return [{ id: 7 }];
    return { insertId: 0 };
  };
  return { query, credentials, calls };
}

describe("parseRoleAccountsJson", () => {
  it("accepts the medora-role-accounts.json object shape and a bare array", () => {
    const fromObject = parseRoleAccountsJson(JSON.stringify({ accounts: [DOCTOR, NURSE] }));
    expect(fromObject.errors).toEqual([]);
    expect(fromObject.accounts.map((a) => a.username)).toEqual(["doctor", "nurse"]);
    expect(fromObject.accounts[0]).toMatchObject({
      appRole: "user",
      organizationRole: "clinical_lead",
      rbacRole: "doctor",
      email: "doctor@medora.local",
    });

    const fromArray = parseRoleAccountsJson(JSON.stringify([DOCTOR]));
    expect(fromArray.accounts).toHaveLength(1);
    expect(parseRoleAccountsJson(undefined)).toEqual({ accounts: [], errors: [] });
    expect(parseRoleAccountsJson("  ")).toEqual({ accounts: [], errors: [] });
  });

  it("fails soft on invalid JSON without echoing secrets", () => {
    const broken = parseRoleAccountsJson(`{"accounts":[{"username":"doctor","password":"${PASSWORD}"`);
    expect(broken.accounts).toEqual([]);
    expect(broken.errors).toHaveLength(1);
    expect(broken.errors.join(" ")).not.toContain(PASSWORD);

    const wrongShape = parseRoleAccountsJson(JSON.stringify({ doctor: DOCTOR }));
    expect(wrongShape.accounts).toEqual([]);
    expect(wrongShape.errors).toHaveLength(1);
  });

  it("skips invalid entries (roles, weak password, duplicates) and keeps valid ones", () => {
    const parsed = parseRoleAccountsJson(
      JSON.stringify({
        accounts: [
          DOCTOR,
          { ...NURSE, appRole: "superuser" },
          { ...NURSE, username: "weakling", password: "short" },
          { ...DOCTOR },
        ],
      }),
    );
    expect(parsed.accounts.map((a) => a.username)).toEqual(["doctor"]);
    expect(parsed.errors).toHaveLength(3);
    expect(parsed.errors.join(" ")).not.toContain(PASSWORD);
  });
});

describe("provisionRoleAccounts", () => {
  it("creates missing accounts in org 1 / branch 1 with hashed passwords", async () => {
    const db = fakeDb();
    const logs: string[] = [];
    const { accounts } = parseRoleAccountsJson(JSON.stringify({ accounts: [DOCTOR, NURSE] }));
    const result = await provisionRoleAccounts(accounts, db.query, (m) => logs.push(m), (m) => logs.push(m));

    expect(result).toEqual({ created: ["doctor", "nurse"], skipped: [], failed: [] });
    expect(db.credentials.get("doctor")?.passwordHash).toMatch(/^scrypt\$/);
    expect(db.credentials.get("doctor")?.passwordHash).not.toContain(PASSWORD);
    // Membership / branch / RBAC links were ensured for org 1, branch 1.
    const membership = db.calls.find((c) => c.sql.includes("organization_memberships"));
    expect(membership?.params).toEqual([1, 100, "clinical_lead"]);
    const branchLink = db.calls.find((c) => c.sql.includes("branch_users"));
    expect(branchLink?.params).toEqual([1, 100]);
    expect(db.calls.some((c) => c.sql.includes("rbac_user_roles"))).toBe(true);
    // Logs carry usernames only — never passwords.
    expect(logs.join("\n")).toContain("doctor");
    expect(logs.join("\n")).not.toContain(PASSWORD);
  });

  it("is idempotent: a second run creates nothing and never resets passwords", async () => {
    const db = fakeDb();
    const { accounts } = parseRoleAccountsJson(JSON.stringify({ accounts: [DOCTOR, NURSE] }));
    await provisionRoleAccounts(accounts, db.query);
    const hashBefore = db.credentials.get("doctor")?.passwordHash;
    const callsBefore = db.calls.length;

    const logs: string[] = [];
    const second = await provisionRoleAccounts(accounts, db.query, (m) => logs.push(m), (m) => logs.push(m));
    expect(second).toEqual({ created: [], skipped: ["doctor", "nurse"], failed: [] });
    expect(db.credentials.get("doctor")?.passwordHash).toBe(hashBefore);
    const secondCalls = db.calls.slice(callsBefore);
    expect(secondCalls.some((c) => c.sql.includes("passwordHash"))).toBe(false);
    expect(secondCalls.some((c) => c.sql.startsWith("INSERT INTO users"))).toBe(false);
    expect(logs.join("\n")).not.toContain(PASSWORD);
  });

  it("fails soft per account and when no organization exists", async () => {
    const { accounts } = parseRoleAccountsJson(JSON.stringify({ accounts: [DOCTOR] }));
    const noOrg: RoleAccountQuery = async () => [];
    const warnings: string[] = [];
    const result = await provisionRoleAccounts(accounts, noOrg, () => undefined, (m) => warnings.push(m));
    expect(result.failed).toEqual(["doctor"]);
    expect(warnings.join(" ")).toContain("no organization");
    expect(warnings.join(" ")).not.toContain(PASSWORD);
  });
});

import { applyPasswordResets, parsePasswordResetsJson } from "./role-accounts-provisioning";
import { verifyInternalPassword } from "../domain/internal-auth";

describe("one-time admin/superadmin password reset", () => {
  it("parses only allowlisted usernames and never echoes passwords", () => {
    const parsed = parsePasswordResetsJson(
      JSON.stringify({
        resets: [
          { username: "Admin", password: PASSWORD },
          { username: "superadmin", password: PASSWORD },
          { username: "doctor", password: PASSWORD },
          { username: "admin", password: PASSWORD },
        ],
      }),
    );
    expect(parsed.resets.map(r => r.username)).toEqual(["admin", "superadmin"]);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors.join(" ")).not.toContain(PASSWORD);
    expect(parsePasswordResetsJson(undefined)).toEqual({ resets: [], errors: [] });
    expect(parsePasswordResetsJson("{broken").resets).toEqual([]);
  });

  it("rejects weak passwords", () => {
    const parsed = parsePasswordResetsJson(JSON.stringify([{ username: "admin", password: "short" }]));
    expect(parsed.resets).toEqual([]);
    expect(parsed.errors).toHaveLength(1);
  });

  it("resets hash, clears lockout, revokes sessions; missing account not created", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const query: RoleAccountQuery = async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("FROM internal_credentials")) {
        return params[0] === "admin" ? [{ id: 3, userId: 9 }] : [];
      }
      return { insertId: 0 };
    };
    const logs: string[] = [];
    const result = await applyPasswordResets(
      [
        { username: "admin", password: PASSWORD },
        { username: "superadmin", password: PASSWORD },
      ],
      query,
      m => logs.push(m),
      m => logs.push(m),
    );
    expect(result.reset).toEqual(["admin"]);
    expect(result.failed).toEqual(["superadmin"]);
    const update = calls.find(c => c.sql.startsWith("UPDATE internal_credentials"));
    expect(update?.sql).toContain("failedAttempts = 0");
    expect(update?.sql).toContain("lockedUntil = NULL");
    expect(verifyInternalPassword(PASSWORD, String(update?.params[0]))).toBe(true);
    expect(calls.some(c => c.sql.startsWith("UPDATE internal_sessions"))).toBe(true);
    expect(calls.some(c => c.sql.startsWith("INSERT"))).toBe(false);
    expect(logs.join(" ")).not.toContain(PASSWORD);
  });
});
