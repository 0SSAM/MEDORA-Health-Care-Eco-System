import { and, eq } from "drizzle-orm";
import type { Request, Response } from "express";
import { backupPolicies } from "../../drizzle/schema";
import { getDb } from "../db";
import { sdk } from "../_core/sdk";
import { executeBackupRun } from "../backup/encrypted-backup";

/**
 * Heartbeat callback (Manus Forge deployments). On Render there is no
 * Forge, so the in-process scheduler in server/backup/encrypted-backup.ts
 * is the mechanism that actually runs; both share executeBackupRun, which
 * produces the AES-256-GCM envelope and records its sha256 + record count.
 */
export async function backupHandler(req: Request, res: Response) {
  try {
    const user = await sdk.authenticateRequest(req);
    const taskUid = user.taskUid;
    if (!user.isCron || !taskUid) return res.status(403).json({ error: "cron-only" });
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "database-unavailable" });
    const policy = (await db.select().from(backupPolicies).where(and(eq(backupPolicies.scheduleCronTaskUid, taskUid), eq(backupPolicies.active, 1))).limit(1))[0];
    if (!policy) return res.json({ ok: true, skipped: "orphan" });
    const minuteKey = new Date().toISOString().slice(0, 16);
    const idempotencyKey = `${taskUid}:${minuteKey}`;
    try {
      const result = await executeBackupRun(db, policy, { idempotencyKey, taskUid, trigger: "heartbeat" });
      return res.json({ ok: true, runId: result.id, status: result.status, manifestSha256: result.manifestSha256, recordCount: result.recordCount, duplicate: result.duplicate });
    } catch (error) {
      return res.status(500).json({ ok: false, error: error instanceof Error ? error.message.slice(0, 80) : "backup-failed" });
    }
  } catch {
    return res.status(500).json({ error: "backup-transport-failed" });
  }
}
