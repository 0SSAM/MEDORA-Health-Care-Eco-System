import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { createHash } from "crypto";
import { parseCookie } from "../_core/cookies";
import { ENV } from "../_core/env";
import { protectedProcedure, router } from "../_core/trpc";
import { createHeartbeatJob } from "../_core/heartbeat";
import { COOKIE_NAME } from "@shared/const";
import { getDb } from "../db";
import { storageGetSignedUrl } from "../storage";
import { backupPolicies, backupRuns, branches, organizationMemberships } from "../../drizzle/schema";
import {
  backupEncryptionStatus,
  backupSchedulerEnabled,
  backupStorageGet,
  backupStorageMode,
  decryptBackupEnvelope,
  executeBackupRun,
  exportCoreTables,
  isBackupAdmin,
  parseBackupKey,
  recordBackupAudit,
  runRestoreDrill,
  sidecarKey,
  BACKUP_KEY_ENV,
} from "../backup/encrypted-backup";
import { runRealRestore } from "../backup/restore";
import { createConnection } from "mysql2/promise";

const scopeInput = z.object({ organizationId: z.number().int().positive(), branchId: z.number().int().positive().nullable().optional() });

const cronFieldMaximums = [59, 59, 23, 31, 12, 7] as const;

function minuteMinimumGap(expression: string) {
  if (expression === "*" || /^\*\/[1-9]\d*$/.test(expression) && Number(expression.slice(2)) < 15) return 1;
  const step = expression.match(/\/(\d+)$/);
  if (step) return Number(step[1]);
  if (expression.includes("-")) return 1;
  const values = expression.split(",").map(Number).sort((left, right) => left - right);
  if (!values.every(Number.isFinite)) return 1;
  if (values.length < 2) return 60;
  return values.reduce((smallest, value, index) => {
    const next = index === values.length - 1 ? values[0] + 60 : values[index + 1];
    return Math.min(smallest, next - value);
  }, 60);
}

export function validateBackupCron(expression: string) {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 6) return "backup-cron-six-fields-required";
  if (parts[0] !== "0") return "backup-cron-seconds-must-be-zero";
  if (parts.some((part, index) => !/^[\d*/,-]+$/.test(part) || (part.match(/\d+/g) ?? []).some(value => Number(value) > cronFieldMaximums[index]))) return "backup-cron-invalid";
  if (minuteMinimumGap(parts[1]) < 15) return "backup-cron-too-frequent";
  return null;
}

const backupCronSchema = z.string().trim().min(9).max(64).superRefine((value, context) => {
  const issue = validateBackupCron(value);
  if (issue) context.addIssue({ code: z.ZodIssueCode.custom, message: issue });
});

/**
 * Backups export patient/sales/audit data: platform admin or organization
 * owner/org_admin only. Plain membership is never enough.
 */
async function assertScope(userId: number, role: string, organizationId: number, branchId?: number | null) {
  const db = await getDb();
  if (!db) throw new Error("database-unavailable");
  if (role !== "admin") {
    const membership = await db.select({ id: organizationMemberships.id, organizationRole: organizationMemberships.organizationRole }).from(organizationMemberships).where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.active, 1))).limit(1);
    if (!membership.length || !isBackupAdmin(role, membership[0].organizationRole)) throw new Error("scope-forbidden");
  }
  if (branchId) {
    const branch = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId), eq(branches.active, 1))).limit(1);
    if (!branch.length) throw new Error("branch-forbidden");
  }
  return db;
}

/** Legacy V1 plaintext manifest verification (read-only, pre-encryption runs). */
export function verifyScopedManifest(bytes: Buffer, expectedSha256: string, organizationId: number, branchId?: number | null) {
  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  if (actualSha256 !== expectedSha256) throw new Error("backup-integrity-mismatch");
  const manifest = JSON.parse(bytes.toString("utf8")) as { format?: string; scope?: { organizationId?: number; branchId?: number | null }; data?: Record<string, unknown> };
  if (manifest.format !== "MEDORA-SCOPED-BACKUP-V1") throw new Error("backup-format-invalid");
  if (manifest.scope?.organizationId !== organizationId || (manifest.scope.branchId ?? null) !== (branchId ?? null)) throw new Error("backup-scope-mismatch");
  for (const required of ["organization", "branches", "products", "inventoryBatches", "sales", "purchaseOrders", "auditLogs"]) {
    if (!Array.isArray(manifest.data?.[required])) throw new Error("backup-payload-invalid");
  }
  return { format: manifest.format, scope: manifest.scope, recordCount: Object.values(manifest.data ?? {}).reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0), sha256: actualSha256 };
}

/**
 * @deprecated V1 shape kept for contract compatibility. New runs use the
 * encrypted V2 envelope (executeBackupRun); this builder is no longer used
 * to store anything and no longer truncates silently.
 */
export async function buildScopedManifest(db: any, organizationId: number, branchId?: number | null) {
  const payload = await exportCoreTables(db, { organizationId, branchId: branchId ?? null });
  const data = {
    organization: payload.tables.organization ?? [],
    branches: payload.tables.branches ?? [],
    products: payload.tables.products ?? [],
    inventoryBatches: payload.tables.inventoryBatches ?? [],
    sales: payload.tables.sales ?? [],
    purchaseOrders: payload.tables.purchaseOrders ?? [],
    auditLogs: payload.tables.auditLogs ?? [],
  };
  return {
    format: "MEDORA-SCOPED-BACKUP-V1",
    generatedAt: payload.generatedAt,
    scope: payload.scope,
    coverage: Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, rows.length])),
    data,
  };
}

async function loadRunForAdmin(ctx: { user: { id: number; role: string } }, runId: number) {
  const db = await getDb();
  if (!db) throw new Error("database-unavailable");
  const rows = await db.select().from(backupRuns).where(eq(backupRuns.id, runId)).limit(1);
  const run = rows[0];
  if (!run) throw new Error("backup-run-not-found");
  await assertScope(ctx.user.id, ctx.user.role, run.organizationId, run.branchId);
  return { db, run };
}

export const backupRouter = router({
  listPolicies: protectedProcedure.input(scopeInput).query(async ({ ctx, input }) => {
    const db = await assertScope(ctx.user.id, ctx.user.role, input.organizationId, input.branchId);
    // Org-wide visibility: backup admins (assertScope) see every policy of the
    // organization, including org-wide (branchId=null) and other-branch ones.
    // Exact-branch filtering hid policies whenever the UI branch scope
    // confirmed after load (Policies 0 on reload).
    return db.select().from(backupPolicies).where(eq(backupPolicies.organizationId, input.organizationId)).orderBy(desc(backupPolicies.createdAt));
  }),
  listRuns: protectedProcedure.input(scopeInput).query(async ({ ctx, input }) => {
    const db = await assertScope(ctx.user.id, ctx.user.role, input.organizationId, input.branchId);
    return db.select().from(backupRuns).where(eq(backupRuns.organizationId, input.organizationId)).orderBy(desc(backupRuns.createdAt)).limit(100);
  }),
  /**
   * Honest activation status for the admin UI: whether encryption and
   * storage are actually configured, scheduler state, last run/success and
   * its size. Never returns key material or row data.
   */
  status: protectedProcedure.input(scopeInput).query(async ({ ctx, input }) => {
    const db = await assertScope(ctx.user.id, ctx.user.role, input.organizationId, input.branchId);
    const encryption = backupEncryptionStatus();
    const storageMode = backupStorageMode();
    const runs = await db.select().from(backupRuns).where(eq(backupRuns.organizationId, input.organizationId)).orderBy(desc(backupRuns.id)).limit(50);
    const lastRun = runs[0] ?? null;
    const lastSuccess = runs.find(run => run.status === "verified" && run.manifestKey) ?? null;
    let lastSuccessSizeBytes: number | null = null;
    if (lastSuccess?.manifestKey) {
      try {
        const sidecar = JSON.parse((await backupStorageGet(sidecarKey(lastSuccess.manifestKey))).toString("utf8")) as { sizeBytes?: number };
        lastSuccessSizeBytes = typeof sidecar.sizeBytes === "number" ? sidecar.sizeBytes : null;
      } catch {
        lastSuccessSizeBytes = null;
      }
    }
    return {
      encryption: { configured: encryption.configured, valid: encryption.valid, reason: encryption.reason, keyEnvName: BACKUP_KEY_ENV },
      storageMode,
      schedulerEnabled: backupSchedulerEnabled(),
      ready: encryption.valid && storageMode !== "none",
      lastRun: lastRun ? { id: lastRun.id, status: lastRun.status, errorCode: lastRun.errorCode, recordCount: lastRun.recordCount, startedAt: lastRun.startedAt, completedAt: lastRun.completedAt } : null,
      lastSuccess: lastSuccess ? { id: lastSuccess.id, recordCount: lastSuccess.recordCount, completedAt: lastSuccess.completedAt, sizeBytes: lastSuccessSizeBytes, manifestSha256: lastSuccess.manifestSha256 } : null,
    };
  }),
  createPolicy: protectedProcedure.input(z.object({ ...scopeInput.shape, name: z.string().trim().min(3).max(160), destinationType: z.enum(["online", "offline_export"]), cronExpression: backupCronSchema, retentionDays: z.number().int().min(1).max(3650).default(30), encryptionMode: z.enum(["platform_managed", "customer_key_required"]).default("platform_managed") })).mutation(async ({ ctx, input }) => {
    const db = await assertScope(ctx.user.id, ctx.user.role, input.organizationId, input.branchId);
    // Idempotent retry: an identical active policy in this scope is returned
    // instead of inserting a duplicate (double-click / retry after timeout).
    const existingPolicies = await db.select().from(backupPolicies).where(and(eq(backupPolicies.organizationId, input.organizationId), eq(backupPolicies.destinationType, input.destinationType), eq(backupPolicies.cronExpression, input.cronExpression), eq(backupPolicies.active, 1)));
    const duplicate = existingPolicies.find(policy => (policy.branchId ?? null) === (input.branchId ?? null) && policy.name === input.name);
    if (duplicate) return { policyId: duplicate.id, taskUid: duplicate.scheduleCronTaskUid ?? null, nextExecutionAt: null, scheduler: duplicate.scheduleCronTaskUid ? ("heartbeat" as const) : ("in-process" as const) };
    let policyId: number;
    try {
      const result = await db.insert(backupPolicies).values({ organizationId: input.organizationId, branchId: input.branchId ?? null, name: input.name, destinationType: input.destinationType, cronExpression: input.cronExpression, retentionDays: input.retentionDays, encryptionMode: input.encryptionMode, createdByUserId: ctx.user.id });
      policyId = Number(result[0].insertId);
    } catch (error) {
      // Surface a safe diagnostic code (driver errno/code only, never bound
      // parameters) so the UI/log shows WHY creation failed instead of a
      // generic scope/cron message that sent debugging in the wrong direction.
      const driver = error as { code?: unknown; errno?: unknown };
      const code = typeof driver.code === "string" ? driver.code : typeof driver.errno === "number" ? String(driver.errno) : "unknown";
      console.log(`[medora-backup] policy create failed: backup-policy-create-failed:${code}`);
      throw new Error(`backup-policy-create-failed:${code}`);
    }
    // The Manus Forge heartbeat does not exist on Render: registration is
    // best-effort and the in-process scheduler is the real mechanism there.
    // A heartbeat failure must not orphan or fail the policy.
    let taskUid: string | null = null;
    let nextExecutionAt: string | null = null;
    try {
      if (!ENV.forgeApiUrl || !ENV.forgeApiKey) throw new Error("heartbeat-not-configured");
      const sessionToken = parseCookie(ctx.req.headers.cookie ?? "")[COOKIE_NAME] ?? "";
      const job = await createHeartbeatJob({ name: `medora-backup-${policyId}`, cron: input.cronExpression, path: "/api/scheduled/backup", payload: { policyId }, description: `MEDORA backup policy ${policyId}` }, sessionToken);
      taskUid = job.taskUid;
      nextExecutionAt = job.nextExecutionAt ?? null;
      await db.update(backupPolicies).set({ scheduleCronTaskUid: job.taskUid }).where(eq(backupPolicies.id, policyId));
    } catch {
      taskUid = null;
    }
    await recordBackupAudit(db, { userId: ctx.user.id, organizationId: input.organizationId, branchId: input.branchId ?? null, action: "backup_policy_created", entityId: `policy:${policyId}` });
    return { policyId, taskUid, nextExecutionAt, scheduler: taskUid ? ("heartbeat" as const) : ("in-process" as const) };
  }),
  requestOfflineExportUrl: protectedProcedure.input(z.object({ runId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const { db, run } = await loadRunForAdmin(ctx, input.runId);
    if (run.status !== "verified" || !run.manifestKey || !run.manifestSha256) throw new Error("offline-export-not-available");
    const policies = await db.select().from(backupPolicies).where(eq(backupPolicies.id, run.policyId)).limit(1);
    const policy = policies[0];
    if (!policy || policy.destinationType !== "offline_export" || policy.organizationId !== run.organizationId || (policy.branchId ?? null) !== (run.branchId ?? null)) throw new Error("offline-export-policy-mismatch");
    if (backupStorageMode() !== "s3") throw new Error("offline-export-use-local-download");
    await recordBackupAudit(db, { userId: ctx.user.id, organizationId: run.organizationId, branchId: run.branchId, action: "backup_offline_export_url_issued", entityId: `run:${run.id}` });
    // The downloaded object is the AES-256-GCM envelope, never plaintext.
    return { url: await storageGetSignedUrl(run.manifestKey), sha256: run.manifestSha256, recordCount: run.recordCount, encrypted: true as const };
  }),
  verifyRun: protectedProcedure.input(z.object({ runId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const { run } = await loadRunForAdmin(ctx, input.runId);
    if (!run.manifestKey || !run.manifestSha256) throw new Error("backup-run-not-verifiable");
    const bytes = await backupStorageGet(run.manifestKey);
    const actualSha256 = createHash("sha256").update(bytes).digest("hex");
    if (actualSha256 !== run.manifestSha256) throw new Error("backup-integrity-mismatch");
    if (run.manifestKey.endsWith(".medora-backup")) {
      const key = parseBackupKey(process.env[BACKUP_KEY_ENV]);
      if (!key) throw new Error(backupEncryptionStatus().reason ?? "backup-encryption-key-missing");
      const { manifest } = decryptBackupEnvelope(bytes, key);
      if (manifest.scope.organizationId !== run.organizationId || (manifest.scope.branchId ?? null) !== (run.branchId ?? null)) throw new Error("backup-scope-mismatch");
      return { format: manifest.format, scope: manifest.scope, recordCount: manifest.totalRecords, sha256: actualSha256, sizeBytes: bytes.length, tables: manifest.tables };
    }
    const legacy = verifyScopedManifest(bytes, run.manifestSha256, run.organizationId, run.branchId);
    return { ...legacy, sizeBytes: bytes.length, tables: [] as { name: string; count: number; sha256: string }[] };
  }),
  /**
   * Restore drill — dry-run only. The literal mode is required so no caller
   * can mistake this for a live restore; there is deliberately no API that
   * overwrites live data. A real restore follows the runbook with a
   * separate explicit flag outside this endpoint.
   */
  restoreDrill: protectedProcedure.input(z.object({ runId: z.number().int().positive(), mode: z.literal("dry-run") })).mutation(async ({ ctx, input }) => {
    const { db, run } = await loadRunForAdmin(ctx, input.runId);
    if (run.status !== "verified" || !run.manifestKey || !run.manifestSha256) throw new Error("backup-run-not-verifiable");
    if (!run.manifestKey.endsWith(".medora-backup")) throw new Error("backup-restore-drill-requires-encrypted-v2");
    return runRestoreDrill(db, { id: run.id, organizationId: run.organizationId, branchId: run.branchId, manifestKey: run.manifestKey, manifestSha256: run.manifestSha256 }, ctx.user.id);
  }),
  /**
   * Local offline export without S3 (standalone/desktop): returns the
   * AES-256-GCM envelope itself (never plaintext) for browser download.
   * Capped so a huge backup cannot OOM the client; larger backups are
   * copied from the local backups folder by the operator instead.
   */
  downloadOfflineExport: protectedProcedure.input(z.object({ runId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const { db, run } = await loadRunForAdmin(ctx, input.runId);
    if (run.status !== "verified" || !run.manifestKey || !run.manifestSha256) throw new Error("offline-export-not-available");
    const policies = await db.select().from(backupPolicies).where(eq(backupPolicies.id, run.policyId)).limit(1);
    const policy = policies[0];
    const localDesktop = process.env.MEDORA_DESKTOP_MODE === "1" && backupStorageMode() === "local";
    if (!localDesktop && (!policy || policy.destinationType !== "offline_export")) {
      throw new Error("offline-export-policy-mismatch");
    }
    const bytes = await backupStorageGet(run.manifestKey);
    if (bytes.length > 25 * 1024 * 1024) throw new Error("offline-export-too-large-copy-from-backups-folder");
    if (createHash("sha256").update(bytes).digest("hex") !== run.manifestSha256) throw new Error("backup-integrity-mismatch");
    await recordBackupAudit(db, { userId: ctx.user.id, organizationId: run.organizationId, branchId: run.branchId, action: "backup_offline_export_downloaded", entityId: `run:${run.id}` });
    return {
      fileName: `medora-backup-run-${run.id}.medora-backup`,
      base64: bytes.toString("base64"),
      sha256: run.manifestSha256,
      recordCount: run.recordCount,
      encrypted: true as const,
    };
  }),
  /**
   * Real restore — standalone only. Requires desktop mode +
   * MEDORA_ALLOW_REAL_RESTORE=1 + literal confirmation; scratch-load,
   * previous-generation snapshot, transactional swap with rollback
   * (server/backup/restore.ts). Hosted/multi-tenant installs are refused.
   */
  restoreReal: protectedProcedure.input(z.object({
    runId: z.number().int().positive(),
    confirmation: z.literal("RESTORE"),
  })).mutation(async ({ ctx, input }) => {
    const { db, run } = await loadRunForAdmin(ctx, input.runId);
    if (run.status !== "verified" || !run.manifestKey || !run.manifestSha256) throw new Error("backup-run-not-verifiable");
    if (!run.manifestKey.endsWith(".medora-backup")) throw new Error("backup-restore-requires-encrypted-v2");
    return runRealRestore(
      db,
      { id: run.id, organizationId: run.organizationId, branchId: run.branchId, manifestKey: run.manifestKey, manifestSha256: run.manifestSha256 },
      ctx.user.id,
      async () => {
        const conn = await createConnection({ uri: process.env.DATABASE_URL as string });
        return {
          query: async (sql: string, params: unknown[] = []) => (await conn.query(sql, params as never[]))[0],
          end: () => conn.end(),
        };
      },
    );
  }),
  runNow: protectedProcedure.input(z.object({ policyId: z.number().int().positive(), idempotencyKey: z.string().trim().min(8).max(160) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new Error("database-unavailable");
    const policies = await db.select().from(backupPolicies).where(eq(backupPolicies.id, input.policyId)).limit(1);
    const policy = policies[0];
    if (!policy) throw new Error("policy-not-found");
    await assertScope(ctx.user.id, ctx.user.role, policy.organizationId, policy.branchId);
    return executeBackupRun(db, policy, { idempotencyKey: input.idempotencyKey, actorUserId: ctx.user.id, trigger: "manual" });
  }),
});
