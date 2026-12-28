import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { createCipheriv, randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import { InsertUser, authenticationEvents, internalCredentials, internalSessions, passwordResetTokens, users, ndaAcceptances, organizationMemberships, branchUsers, branches, branchJurisdictions, organizations, jurisdictionProfiles, healthcarePatients, ePrescriptions, ePrescriptionLines } from "../drizzle/schema";
import { isCurrentNdaAcceptance } from "./domain/nda-policy";
import { hashAuditRecord, hashSessionToken } from "./domain/internal-auth";
import { ENV } from './_core/env';
import { safeErrorLabel } from './domain/safe-error';

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", safeErrorLabel(error));
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = 'admin';
      updateSet.role = 'admin';
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", safeErrorLabel(error));
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function getUserById(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return result[0];
}

export async function getCurrentNdaAcceptance(userId: number, documentVersion: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(ndaAcceptances).where(eq(ndaAcceptances.userId, userId));
  return rows.find(row => row.documentVersion === documentVersion);
}

export async function hasCurrentNdaAcceptance(userId: number, documentVersion: string, documentHash?: string) {
  const acceptance = await getCurrentNdaAcceptance(userId, documentVersion);
  if (!documentHash) return Boolean(acceptance);
  return isCurrentNdaAcceptance(acceptance);
}

export async function recordNdaAcceptance(input: {
  userId: number;
  documentVersion: string;
  documentHash: string;
  locale: "ar" | "en";
  declaredSurface: "web" | "mobile_webview" | "desktop_wrapper" | "unknown";
}) {
  const db = await getDb();
  if (!db) throw new Error("NDA acceptance cannot be recorded while the database is unavailable");
  const acceptedAt = new Date();
  await db.insert(ndaAcceptances).values({
    ...input,
    acceptanceMethod: "explicit_checkbox",
    acceptedAt,
  }).onDuplicateKeyUpdate({
    set: {
      documentHash: input.documentHash,
      locale: input.locale,
      declaredSurface: input.declaredSurface,
      acceptanceMethod: "explicit_checkbox",
      acceptedAt,
    },
  });
  return getCurrentNdaAcceptance(input.userId, input.documentVersion);
}

export async function getInternalCredentialByUsername(username: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(internalCredentials).where(eq(internalCredentials.username, username)).limit(1);
  return result[0];
}

/**
 * Resolve the account behind a password-recovery identifier (username or
 * e-mail). Returns `undefined` for unknown identifiers and for an e-mail
 * shared by more than one credential, so callers can answer generically
 * without ever mailing the wrong person. The stored e-mail is returned for
 * delivery only; it must never be echoed to the unauthenticated caller.
 */
export async function getInternalCredentialForRecovery(identifier: { kind: "username" | "email"; value: string }) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select({
    userId: internalCredentials.userId,
    credentialId: internalCredentials.id,
    username: internalCredentials.username,
    email: users.email,
    active: internalCredentials.active,
  }).from(internalCredentials)
    .innerJoin(users, eq(users.id, internalCredentials.userId))
    .where(identifier.kind === "username"
      ? eq(internalCredentials.username, identifier.value)
      : sql`lower(${users.email}) = ${identifier.value}`)
    .limit(2);
  if (rows.length !== 1) return undefined;
  const row = rows[0];
  return { userId: row.userId, credentialId: row.credentialId, username: row.username, email: row.email, active: Boolean(row.active) };
}

export async function createPasswordResetToken(input: { userId: number; credentialId: number; token: string; expiresAt: Date }) {
  const db = await getDb();
  if (!db) throw new Error("Password recovery requires a database");
  // Only the newest link may work: issuing a token invalidates every earlier
  // unused token for the same credential, atomically with the insert.
  await db.transaction(async tx => {
    await tx.update(passwordResetTokens).set({ usedAt: new Date() })
      .where(and(eq(passwordResetTokens.credentialId, input.credentialId), isNull(passwordResetTokens.usedAt)));
    await tx.insert(passwordResetTokens).values({ userId: input.userId, credentialId: input.credentialId, tokenHash: hashSessionToken(input.token), expiresAt: input.expiresAt });
  });
}

/** Invalidate a just-issued token whose e-mail could not be delivered. */
export async function invalidatePasswordResetToken(token: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(passwordResetTokens).set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.tokenHash, hashSessionToken(token)), isNull(passwordResetTokens.usedAt)));
}

export async function resetInternalPasswordWithToken(input: { token: string; passwordHash: string }) {
  const db = await getDb();
  if (!db) throw new Error("Password reset requires a database");
  const now = new Date();
  const tokenHash = hashSessionToken(input.token);
  return db.transaction(async tx => {
    const matches = await tx.select({ reset: passwordResetTokens, credential: internalCredentials }).from(passwordResetTokens)
      .innerJoin(internalCredentials, eq(internalCredentials.id, passwordResetTokens.credentialId))
      .where(and(eq(passwordResetTokens.tokenHash, tokenHash), isNull(passwordResetTokens.usedAt)))
      .limit(1);
    const match = matches[0];
    if (!match || match.reset.expiresAt.getTime() <= now.getTime() || !match.credential.active) return false;
    const consumed = await tx.update(passwordResetTokens).set({ usedAt: now }).where(and(eq(passwordResetTokens.id, match.reset.id), isNull(passwordResetTokens.usedAt)));
    if ((consumed as { affectedRows?: number }).affectedRows !== 1) return false;
    await tx.update(internalCredentials).set({ passwordHash: input.passwordHash, failedAttempts: 0, lockedUntil: null, passwordChangedAt: now }).where(eq(internalCredentials.id, match.credential.id));
    await tx.update(internalSessions).set({ revokedAt: now }).where(and(eq(internalSessions.userId, match.reset.userId), isNull(internalSessions.revokedAt)));
    return { userId: match.reset.userId } as const;
  });
}

export async function getInternalScopeForUser(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select({
    organizationId: organizationMemberships.organizationId,
    branchId: branches.id,
    jurisdictionId: branchJurisdictions.jurisdictionId,
    role: organizationMemberships.organizationRole,
  }).from(organizationMemberships)
    .innerJoin(branchUsers, eq(branchUsers.userId, organizationMemberships.userId))
    .innerJoin(branches, eq(branches.id, branchUsers.branchId))
    .innerJoin(branchJurisdictions, eq(branchJurisdictions.branchId, branches.id))
    .where(and(eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1), eq(branchUsers.active, 1), eq(branches.active, 1)))
    .limit(1);
  return result[0];
}

export async function createInternalSession(input: { token: string; userId: number; organizationId: number; branchId: number; jurisdictionId: number; role: string; expiresAt: Date }) {
  const db = await getDb();
  if (!db) throw new Error("Internal authentication requires a database");
  await db.insert(internalSessions).values({ sessionHash: hashSessionToken(input.token), userId: input.userId, organizationId: input.organizationId, branchId: input.branchId, jurisdictionId: input.jurisdictionId, role: input.role, expiresAt: input.expiresAt });
}

export async function getInternalSession(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select({ session: internalSessions, user: users }).from(internalSessions)
    .innerJoin(users, eq(users.id, internalSessions.userId))
    .innerJoin(internalCredentials, and(eq(internalCredentials.userId, internalSessions.userId), eq(internalCredentials.active, 1)))
    .innerJoin(organizations, and(eq(organizations.id, internalSessions.organizationId), eq(organizations.status, "active")))
    .innerJoin(organizationMemberships, and(
      eq(organizationMemberships.userId, internalSessions.userId),
      eq(organizationMemberships.organizationId, internalSessions.organizationId),
      eq(organizationMemberships.active, 1),
    ))
    .innerJoin(branches, and(
      eq(branches.id, internalSessions.branchId),
      eq(branches.organizationId, internalSessions.organizationId),
      eq(branches.active, 1),
    ))
    .innerJoin(branchUsers, and(
      eq(branchUsers.userId, internalSessions.userId),
      eq(branchUsers.branchId, internalSessions.branchId),
      eq(branchUsers.active, 1),
    ))
    .innerJoin(branchJurisdictions, and(
      eq(branchJurisdictions.branchId, internalSessions.branchId),
      eq(branchJurisdictions.jurisdictionId, internalSessions.jurisdictionId),
    ))
    .where(and(
      eq(internalSessions.sessionHash, hashSessionToken(token)),
      isNull(internalSessions.revokedAt),
  ))
    .limit(1);
  const row = result[0];
  if (!row || row.session.expiresAt.getTime() <= Date.now()) return undefined;
  return row;
}

export async function revokeInternalSession(token: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(internalSessions).set({ revokedAt: new Date() }).where(and(eq(internalSessions.sessionHash, hashSessionToken(token)), isNull(internalSessions.revokedAt)));
}

type AuthenticationEventInput = { userId?: number | null; username?: string | null; organizationId?: number | null; branchId?: number | null; jurisdictionId?: number | null; eventType: "login_success" | "login_failure" | "logout" | "lockout" | "session_revoked" | "password_reset_requested" | "password_reset_completed" | "cache_refreshed"; source: "internal" | "oauth"; requestId?: string | null };

let auditWriteQueue: Promise<void> = Promise.resolve();

export function recordAuthenticationEvent(input: AuthenticationEventInput) {
  const safeInput = {
    ...input,
    username: input.username?.trim().slice(0, 80) ?? null,
    requestId: input.requestId?.trim().slice(0, 120) ?? null,
  };
  const write = auditWriteQueue.then(async () => {
    const db = await getDb();
    if (!db) return;
    const previous = await db.select({ recordHash: authenticationEvents.recordHash }).from(authenticationEvents).orderBy(desc(authenticationEvents.id)).limit(1);
    const createdAt = new Date();
    const previousHash = previous[0]?.recordHash ?? null;
    const recordHash = hashAuditRecord({ ...safeInput, previousHash, createdAt: createdAt.toISOString() });
    await db.insert(authenticationEvents).values({ ...safeInput, previousHash, recordHash, createdAt });
  });
  auditWriteQueue = write.catch(() => undefined);
  return write;
}

// TODO: add feature queries here as your schema grows.
