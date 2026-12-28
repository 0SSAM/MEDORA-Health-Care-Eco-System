/**
 * Boot-time role-account provisioning from the MEDORA_ROLE_ACCOUNTS_JSON
 * environment variable.
 *
 * Why: on managed hosts (Render/TiDB) there is no shell/file access to run
 * scripts/provision-role-accounts.mjs, and the admin UI cannot create every
 * role account (People is hidden for some org types and createEmployee
 * forbids org_admin/app roles). Setting the env var to the same JSON shape
 * as medora-role-accounts.json lets the server create the missing accounts
 * itself on startup:
 *
 *   MEDORA_ROLE_ACCOUNTS_JSON='{"accounts":[{"username":"doctor",
 *     "password":"<secret>","name":"Doctor","nameAr":"طبيب",
 *     "email":"doctor@medora.local","appRole":"user",
 *     "organizationRole":"clinical_lead","rbacRole":"doctor"}]}'
 *
 * A bare JSON array of accounts is also accepted.
 *
 * Guarantees:
 *  - Idempotent: only missing accounts are created; existing passwords are
 *    NEVER reset (membership/branch/RBAC links are re-ensured only).
 *  - Passwords are hashed with the app's scrypt hasher and are never
 *    logged, echoed in errors, or returned.
 *  - Fail-soft: invalid JSON or an invalid account logs a clear warning
 *    (usernames only) and boot continues.
 *  - Only usernames are logged (created / skipped / failed).
 */
import { randomUUID } from "node:crypto";
import { assertPasswordPolicy, hashInternalPassword, normalizeInternalUsername } from "../domain/internal-auth";

export const ROLE_ACCOUNT_APP_ROLES = ["user", "admin", "manager", "pharmacist", "cashier"] as const;
export const ROLE_ACCOUNT_ORG_ROLES = [
  "owner",
  "org_admin",
  "compliance_officer",
  "clinical_lead",
  "operations_manager",
  "staff",
  "auditor",
] as const;

export type RoleAccount = {
  username: string;
  password: string;
  name: string;
  nameAr?: string;
  email: string | null;
  appRole: string;
  organizationRole: string;
  rbacRole: string | null;
};

export type ParsedRoleAccounts = {
  accounts: RoleAccount[];
  /** Human-readable problems; usernames only, never passwords. */
  errors: string[];
};

/**
 * Parse MEDORA_ROLE_ACCOUNTS_JSON. Accepts `{ "accounts": [...] }` (the
 * medora-role-accounts.json shape) or a bare array. Invalid entries are
 * reported and skipped; a wholly invalid value yields no accounts.
 */
export function parseRoleAccountsJson(raw: string | undefined | null): ParsedRoleAccounts {
  if (!raw || !raw.trim()) return { accounts: [], errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { accounts: [], errors: ["MEDORA_ROLE_ACCOUNTS_JSON is not valid JSON; role-account provisioning skipped"] };
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { accounts?: unknown }).accounts)
      ? ((parsed as { accounts: unknown[] }).accounts)
      : null;
  if (!list) {
    return {
      accounts: [],
      errors: ['MEDORA_ROLE_ACCOUNTS_JSON must be a JSON array or an object with an "accounts" array; provisioning skipped'],
    };
  }

  const accounts: RoleAccount[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const label = typeof record.username === "string" && record.username.trim()
      ? record.username.trim().toLowerCase()
      : "(missing username)";
    try {
      const username = normalizeInternalUsername(String(record.username ?? ""));
      if (seen.has(username)) throw new Error("duplicate username in MEDORA_ROLE_ACCOUNTS_JSON");
      seen.add(username);
      if (!(ROLE_ACCOUNT_APP_ROLES as readonly string[]).includes(String(record.appRole))) {
        throw new Error(`invalid appRole "${String(record.appRole ?? "")}"`);
      }
      if (!(ROLE_ACCOUNT_ORG_ROLES as readonly string[]).includes(String(record.organizationRole))) {
        throw new Error(`invalid organizationRole "${String(record.organizationRole ?? "")}"`);
      }
      // Throws a generic policy message; the password itself is never echoed.
      assertPasswordPolicy(String(record.password ?? ""));
      accounts.push({
        username,
        password: String(record.password),
        name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : username,
        nameAr: typeof record.nameAr === "string" ? record.nameAr : undefined,
        email: typeof record.email === "string" && record.email.trim() ? record.email.trim() : null,
        appRole: String(record.appRole),
        organizationRole: String(record.organizationRole),
        rbacRole: typeof record.rbacRole === "string" && record.rbacRole.trim() ? record.rbacRole.trim() : null,
      });
    } catch (error) {
      errors.push(`role account "${label}" skipped: ${error instanceof Error ? error.message : "invalid entry"}`);
    }
  }
  return { accounts, errors };
}

/** Minimal query surface (mysql2 connection compatible) for testability. */
export type RoleAccountQuery = (sql: string, params?: unknown[]) => Promise<unknown>;

export type RoleAccountProvisionResult = {
  created: string[];
  skipped: string[];
  failed: string[];
};

type Logger = (message: string) => void;

/**
 * Create any missing role accounts in organization 1 / branch 1 (falling
 * back to the first active organization/branch, mirroring
 * scripts/provision-role-accounts.mjs). Existing credentials are left
 * untouched apart from re-ensuring role/membership/branch/RBAC links.
 */
export async function provisionRoleAccounts(
  accounts: RoleAccount[],
  query: RoleAccountQuery,
  log: Logger = () => undefined,
  warn: Logger = () => undefined,
): Promise<RoleAccountProvisionResult> {
  const result: RoleAccountProvisionResult = { created: [], skipped: [], failed: [] };
  if (!accounts.length) return result;

  const one = async (sql: string, params: unknown[] = []) => {
    const rows = (await query(sql, params)) as Array<Record<string, unknown>>;
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  };

  const org =
    (await one("SELECT id FROM organizations WHERE id = 1 LIMIT 1")) ||
    (await one("SELECT id FROM organizations WHERE legalName = 'MEDORA Admin Organization' LIMIT 1")) ||
    (await one("SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 1"));
  if (!org) {
    warn("role-account provisioning skipped: no organization found (run first-boot provisioning first)");
    result.failed.push(...accounts.map((a) => a.username));
    return result;
  }
  const orgId = Number(org.id);
  const branch =
    (await one("SELECT id FROM branches WHERE id = 1 AND organizationId = ? LIMIT 1", [orgId])) ||
    (await one("SELECT id FROM branches WHERE organizationId = ? ORDER BY id LIMIT 1", [orgId]));
  if (!branch) {
    warn(`role-account provisioning skipped: no branch found for organization ${orgId}`);
    result.failed.push(...accounts.map((a) => a.username));
    return result;
  }
  const branchId = Number(branch.id);

  for (const account of accounts) {
    try {
      const credential = await one(
        "SELECT id, userId FROM internal_credentials WHERE username = ? LIMIT 1",
        [account.username],
      );
      let userId: number;
      if (credential) {
        // Never reset an existing password.
        userId = Number(credential.userId);
        result.skipped.push(account.username);
      } else {
        const inserted = (await query(
          "INSERT INTO users (openId, name, email, loginMethod, role) VALUES (?, ?, ?, ?, ?)",
          [`internal-${randomUUID()}`, account.name, account.email, "internal", account.appRole],
        )) as { insertId: number };
        userId = Number(inserted.insertId);
        await query(
          "INSERT INTO internal_credentials (userId, username, passwordHash, active) VALUES (?, ?, ?, 1)",
          [userId, account.username, hashInternalPassword(account.password)],
        );
        result.created.push(account.username);
      }
      await query("UPDATE users SET role = ? WHERE id = ?", [account.appRole, userId]);
      await query(
        "INSERT INTO organization_memberships (organizationId, userId, organizationRole, active) VALUES (?, ?, ?, 1) ON DUPLICATE KEY UPDATE organizationRole = VALUES(organizationRole), active = 1",
        [orgId, userId, account.organizationRole],
      );
      await query(
        "INSERT INTO branch_users (branchId, userId, active) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE active = 1",
        [branchId, userId],
      );
      if (account.rbacRole) {
        const role = await one(
          "SELECT id FROM rbac_roles WHERE organization_id = ? AND code = ? LIMIT 1",
          [orgId, account.rbacRole],
        );
        if (role) {
          await query(
            "INSERT IGNORE INTO rbac_user_roles (organization_id, user_id, role_id) VALUES (?, ?, ?)",
            [orgId, userId, Number(role.id)],
          );
        } else {
          warn(
            `role account "${account.username}": RBAC role "${account.rbacRole}" is not seeded for organization ${orgId}; account kept without it`,
          );
        }
      }
    } catch {
      // Deliberately generic: driver errors can echo bound parameters.
      warn(`role account "${account.username}" could not be provisioned; continuing with the rest`);
      result.failed.push(account.username);
      result.created = result.created.filter((u) => u !== account.username);
      result.skipped = result.skipped.filter((u) => u !== account.username);
    }
  }

  log(
    `role accounts from MEDORA_ROLE_ACCOUNTS_JSON: created=[${result.created.join(", ") || "-"}] ` +
      `skipped(existing)=[${result.skipped.join(", ") || "-"}] failed=[${result.failed.join(", ") || "-"}] ` +
      `org=${orgId} branch=${branchId}`,
  );
  return result;
}

/* ------------------------------------------------------------------ */
/* One-time password reset for existing admin / superadmin accounts    */
/* ------------------------------------------------------------------ */

/**
 * Why: MEDORA_ROLE_ACCOUNTS_JSON never resets existing passwords (by
 * design), and the admin UI cannot reset the protected admin/superadmin
 * accounts. When those passwords are lost/rejected, the operator sets
 *
 *   MEDORA_PASSWORD_RESET_JSON='{"resets":[
 *     {"username":"admin","password":"<new secret>"},
 *     {"username":"superadmin","password":"<new secret>"}]}'
 *
 * and restarts. On boot each listed credential gets the new scrypt hash,
 * is re-activated, lockout state is cleared, and all of its sessions are
 * revoked. The operator MUST delete the env var after the reset boot;
 * while it stays set, every boot re-applies the same passwords.
 *
 * Safety rails:
 *  - Allowlist only: "admin" and "superadmin". Any other username is
 *    skipped with a warning, so this can never reset staff/patient logins.
 *  - Missing accounts are NOT created here (provisioning owns creation).
 *  - Passwords are never logged or echoed; only usernames are logged.
 *  - Fail-soft: bad JSON / weak password skips that entry, boot continues.
 */
export const PASSWORD_RESET_ALLOWLIST = ["admin", "superadmin"] as const;

export type PasswordReset = { username: string; password: string };

export function parsePasswordResetsJson(raw: string | undefined | null): {
  resets: PasswordReset[];
  errors: string[];
} {
  if (!raw || !raw.trim()) return { resets: [], errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { resets: [], errors: ["MEDORA_PASSWORD_RESET_JSON is not valid JSON; password reset skipped"] };
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { resets?: unknown }).resets)
      ? ((parsed as { resets: unknown[] }).resets)
      : null;
  if (!list) {
    return {
      resets: [],
      errors: ['MEDORA_PASSWORD_RESET_JSON must be a JSON array or an object with a "resets" array; password reset skipped'],
    };
  }
  const resets: PasswordReset[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const label =
      typeof record.username === "string" && record.username.trim()
        ? record.username.trim().toLowerCase()
        : "(missing username)";
    try {
      const username = normalizeInternalUsername(String(record.username ?? ""));
      if (!(PASSWORD_RESET_ALLOWLIST as readonly string[]).includes(username)) {
        throw new Error("username is not in the password-reset allowlist (admin, superadmin)");
      }
      if (seen.has(username)) throw new Error("duplicate username in MEDORA_PASSWORD_RESET_JSON");
      seen.add(username);
      assertPasswordPolicy(String(record.password ?? ""));
      resets.push({ username, password: String(record.password) });
    } catch (error) {
      errors.push(`password reset for "${label}" skipped: ${error instanceof Error ? error.message : "invalid entry"}`);
    }
  }
  return { resets, errors };
}

export async function applyPasswordResets(
  resets: PasswordReset[],
  query: RoleAccountQuery,
  log: Logger = () => undefined,
  warn: Logger = () => undefined,
): Promise<{ reset: string[]; failed: string[] }> {
  const result: { reset: string[]; failed: string[] } = { reset: [], failed: [] };
  for (const reset of resets) {
    try {
      const rows = (await query(
        "SELECT id, userId FROM internal_credentials WHERE username = ? LIMIT 1",
        [reset.username],
      )) as Array<Record<string, unknown>>;
      const credential = Array.isArray(rows) && rows.length ? rows[0] : null;
      if (!credential) {
        warn(`password reset for "${reset.username}" skipped: account does not exist (not created here)`);
        result.failed.push(reset.username);
        continue;
      }
      await query(
        "UPDATE internal_credentials SET passwordHash = ?, active = 1, failedAttempts = 0, lockedUntil = NULL, passwordChangedAt = NOW() WHERE id = ?",
        [hashInternalPassword(reset.password), Number(credential.id)],
      );
      await query(
        "UPDATE internal_sessions SET revokedAt = NOW() WHERE userId = ? AND revokedAt IS NULL",
        [Number(credential.userId)],
      ).catch(() => undefined);
      result.reset.push(reset.username);
    } catch {
      // Generic on purpose: driver errors can echo bound parameters.
      warn(`password reset for "${reset.username}" failed; continuing boot`);
      result.failed.push(reset.username);
    }
  }
  if (resets.length) {
    log(
      `password resets from MEDORA_PASSWORD_RESET_JSON: reset=[${result.reset.join(", ") || "-"}] ` +
        `failed=[${result.failed.join(", ") || "-"}] — delete MEDORA_PASSWORD_RESET_JSON now that the reset boot is done`,
    );
  }
  return result;
}
