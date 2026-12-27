#!/usr/bin/env node
/**
 * provision-role-accounts.mjs — إنشاء حساب مستخدم لكل فئة/دور في MEDORA.
 *
 * يقرأ الحسابات من ملف JSON خارج الريبو (حتى لا تُحفظ كلمات مرور في Git):
 *   DATABASE_URL=<url> node scripts/provision-role-accounts.mjs --file <accounts.json>
 *
 * صيغة الملف: { "accounts": [ { "username", "password", "name", "email"?,
 *   "appRole", "organizationRole", "rbacRole" } ] }
 *
 * خصائص: idempotent — ينشئ الحسابات الناقصة فقط ولا يعيد تعيين كلمات مرور
 * موجودة (استخدم --reset-passwords لإعادة التعيين صراحة). يربط كل حساب
 * بالمؤسسة والفرع الرئيسيين وبصلاحيات RBAC الخاصة بدوره.
 */
import mysql from "mysql2/promise";
import { scryptSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const fileIndex = argv.indexOf("--file");
const accountsFile = fileIndex >= 0 ? argv[fileIndex + 1] : process.env.MEDORA_ROLE_ACCOUNTS_FILE;
const resetPasswords = argv.includes("--reset-passwords");
if (!process.env.DATABASE_URL) {
  console.error("PROVISION_ERROR: DATABASE_URL is required");
  process.exit(2);
}
if (!accountsFile) {
  console.error("PROVISION_ERROR: --file <accounts.json> is required");
  process.exit(2);
}

const APP_ROLES = ["user", "admin", "manager", "pharmacist", "cashier"];
const ORG_ROLES = ["owner", "org_admin", "compliance_officer", "clinical_lead", "operations_manager", "staff", "auditor"];

function assertPasswordPolicy(password) {
  if (typeof password !== "string" || password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error("Password must be at least 12 characters and include upper, lower, and numeric characters");
  }
}
function scryptHash(pwd) {
  const salt = randomBytes(16);
  const dk = scryptSync(pwd, salt, 64, { N: 16384, r: 8, p: 1 });
  const e = b => Buffer.from(b).toString("base64url").replace(/=+$/, "");
  return `scrypt$16384$8$1$${e(salt)}$${e(dk)}`;
}

const parsed = JSON.parse(readFileSync(accountsFile, "utf8"));
const accounts = Array.isArray(parsed) ? parsed : parsed.accounts;
if (!Array.isArray(accounts) || !accounts.length) {
  console.error("PROVISION_ERROR: accounts file contains no accounts");
  process.exit(2);
}

const db = await mysql.createConnection(process.env.DATABASE_URL);
const one = async (sql, p = []) => (await db.query(sql, p))[0][0] || null;

try {
  const org = await one("SELECT id FROM organizations WHERE legalName='MEDORA Admin Organization' LIMIT 1")
    || await one("SELECT id FROM organizations WHERE status='active' ORDER BY id LIMIT 1");
  if (!org) throw new Error("No organization found; run first-boot provisioning first");
  const branch = await one("SELECT id FROM branches WHERE organizationId=? ORDER BY id LIMIT 1", [org.id]);
  if (!branch) throw new Error("No branch found for the organization");

  let created = 0;
  let existing = 0;
  for (const account of accounts) {
    const username = String(account.username || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,80}$/.test(username)) throw new Error(`Invalid username: ${username}`);
    if (!APP_ROLES.includes(account.appRole)) throw new Error(`Invalid appRole for ${username}: ${account.appRole}`);
    if (!ORG_ROLES.includes(account.organizationRole)) throw new Error(`Invalid organizationRole for ${username}: ${account.organizationRole}`);
    assertPasswordPolicy(account.password);

    let credential = await one("SELECT id, userId FROM internal_credentials WHERE username=? LIMIT 1", [username]);
    let userId;
    if (credential) {
      userId = credential.userId;
      existing += 1;
      if (resetPasswords) {
        await db.query("UPDATE internal_credentials SET passwordHash=?, active=1, failedAttempts=0, lockedUntil=NULL WHERE id=?", [scryptHash(account.password), credential.id]);
      }
    } else {
      const [userResult] = await db.query(
        "INSERT INTO users (openId, name, email, loginMethod, role) VALUES (?,?,?,?,?)",
        [`internal-${randomUUID()}`, account.name || username, account.email || null, "internal", account.appRole],
      );
      userId = userResult.insertId;
      await db.query(
        "INSERT INTO internal_credentials (userId, username, passwordHash, active) VALUES (?,?,?,1)",
        [userId, username, scryptHash(account.password)],
      );
      created += 1;
    }
    await db.query("UPDATE users SET role=? WHERE id=?", [account.appRole, userId]);
    await db.query(
      "INSERT INTO organization_memberships (organizationId, userId, organizationRole, active) VALUES (?,?,?,1) ON DUPLICATE KEY UPDATE organizationRole=VALUES(organizationRole), active=1",
      [org.id, userId, account.organizationRole],
    );
    await db.query(
      "INSERT INTO branch_users (branchId, userId, active) VALUES (?,?,1) ON DUPLICATE KEY UPDATE active=1",
      [branch.id, userId],
    );
    if (account.rbacRole) {
      const role = await one("SELECT id FROM rbac_roles WHERE organization_id=? AND code=? LIMIT 1", [org.id, account.rbacRole]);
      if (!role) throw new Error(`RBAC role not seeded: ${account.rbacRole} (run scripts/seed-rbac-and-roles.mjs first)`);
      await db.query("INSERT IGNORE INTO rbac_user_roles (organization_id, user_id, role_id) VALUES (?,?,?)", [org.id, userId, role.id]);
    }
    console.log(`[role-account] ${username} appRole=${account.appRole} organizationRole=${account.organizationRole} rbacRole=${account.rbacRole || "-"} user=${userId}`);
  }
  console.log(`[done] role accounts created=${created} existing=${existing} org=${org.id} branch=${branch.id}`);
} catch (error) {
  console.error("PROVISION_ERROR:", error instanceof Error ? error.message : "UnknownError");
  process.exitCode = 3;
} finally {
  await db.end();
}
