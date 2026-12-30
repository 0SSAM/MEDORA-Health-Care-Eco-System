/**
 * Real restore for standalone (single-organization desktop) installs.
 *
 * Safety model — all must hold before any live row changes:
 *  1. Caller gates (router): desktop mode + MEDORA_ALLOW_REAL_RESTORE=1 +
 *     literal confirmation + backup admin + org-wide (branchId=null) run +
 *     exactly one organization in the database (org-scoped backup must
 *     never wipe another tenant).
 *  2. Envelope is decrypted and manifest/scope/scratch validated first
 *     (same checks as the dry-run drill).
 *  3. Rows are loaded into `__medora_scratch_<table>` clones and counts
 *     verified against the manifest before touching live tables.
 *  4. Current live data is copied to `__medora_prev_<table>` (one retained
 *     generation for manual rollback) before the swap.
 *  5. The swap itself is one transaction (FK checks off): delete + insert
 *     from scratch per table, count-verify, commit. Any failure rolls the
 *     transaction back, leaving live data untouched; scratch is dropped.
 *
 * Credential/session tables are not in the backup and are not touched, so
 * existing logins keep working after restore (user ids are preserved).
 */
import { getTableName } from "drizzle-orm";
import {
  BACKUP_CORE_TABLES,
  backupStorageGet,
  decryptBackupEnvelope,
  parseBackupKey,
  recordBackupAudit,
  scratchValidateBackup,
  BACKUP_KEY_ENV,
  type BackupPayload,
} from "./encrypted-backup";
import { createHash } from "node:crypto";

export type RestoreQuery = (sql: string, params?: unknown[]) => Promise<unknown>;

export function backupPhysicalTableNames(): Map<string, string> {
  const map = new Map<string, string>();
  for (const spec of BACKUP_CORE_TABLES) map.set(spec.name, getTableName(spec.table));
  return map;
}

const IDENT = /^[A-Za-z0-9_]+$/;
function ident(name: string): string {
  if (!IDENT.test(name) || name.length > 64) throw new Error("backup-restore-invalid-identifier");
  return `\`${name}\``;
}
export function scratchTableName(physical: string): string {
  return `__medora_scratch_${physical}`.slice(0, 64);
}
export function prevTableName(physical: string): string {
  return `__medora_prev_${physical}`.slice(0, 64);
}

function normalizeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return value;
}

async function tableColumns(query: RestoreQuery, physical: string): Promise<string[]> {
  const rows = (await query(`SHOW COLUMNS FROM ${ident(physical)}`)) as Array<{ Field: string }>;
  return rows.map((r) => r.Field);
}
async function rowCount(query: RestoreQuery, physical: string): Promise<number> {
  const rows = (await query(`SELECT COUNT(*) AS count FROM ${ident(physical)}`)) as Array<{ count: number }>;
  return Number(rows[0]?.count ?? 0);
}

/**
 * Execute scratch-load + prev-snapshot + transactional swap for an already
 * decrypted, validated payload. `query` must run on ONE connection so the
 * transaction and FK-check setting apply to the swap.
 */
export async function executeRealRestore(
  query: RestoreQuery,
  payload: BackupPayload,
): Promise<{ tables: number; totalRecords: number; prevGenerationRetained: true }> {
  scratchValidateBackup(payload);
  const physical = backupPhysicalTableNames();
  const entries = Object.entries(payload.tables)
    .map(([name, rows]) => {
      const table = physical.get(name);
      if (!table) throw new Error(`backup-restore-unknown-table:${name}`);
      return { name, table, rows };
    })
    .sort((a, b) => a.table.localeCompare(b.table));

  // 1) Scratch load + count verification (live tables untouched).
  try {
    for (const { table, rows } of entries) {
      const scratch = scratchTableName(table);
      await query(`DROP TABLE IF EXISTS ${ident(scratch)}`);
      await query(`CREATE TABLE ${ident(scratch)} LIKE ${ident(table)}`);
      if (!rows.length) continue;
      const columns = await tableColumns(query, table);
      const usable = columns.filter((c) => rows.some((r) => c in r));
      if (!usable.length) continue;
      const placeholders = usable.map(() => "?").join(",");
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const valuesSql = chunk.map(() => `(${placeholders})`).join(",");
        const params = chunk.flatMap((row) => usable.map((c) => normalizeValue(row[c])));
        await query(
          `INSERT INTO ${ident(scratch)} (${usable.map(ident).join(",")}) VALUES ${valuesSql}`,
          params,
        );
      }
      if ((await rowCount(query, scratch)) !== rows.length) {
        throw new Error("backup-restore-scratch-count-mismatch");
      }
    }

    // 2) Retain previous live generation for manual rollback.
    for (const { table } of entries) {
      const prev = prevTableName(table);
      await query(`DROP TABLE IF EXISTS ${ident(prev)}`);
      await query(`CREATE TABLE ${ident(prev)} LIKE ${ident(table)}`);
      await query(`INSERT INTO ${ident(prev)} SELECT * FROM ${ident(table)}`);
    }

    // 3) Transactional swap with rollback on any failure.
    await query("SET FOREIGN_KEY_CHECKS=0");
    try {
      await query("START TRANSACTION");
      for (const { table, rows } of entries) {
        const scratch = scratchTableName(table);
        const columns = await tableColumns(query, table);
        await query(`DELETE FROM ${ident(table)}`);
        if (rows.length) {
          const cols = columns.map(ident).join(",");
          await query(`INSERT INTO ${ident(table)} (${cols}) SELECT ${cols} FROM ${ident(scratch)}`);
        }
        if ((await rowCount(query, table)) !== rows.length) {
          throw new Error("backup-restore-swap-count-mismatch");
        }
      }
      await query("COMMIT");
    } catch (error) {
      await query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await query("SET FOREIGN_KEY_CHECKS=1").catch(() => undefined);
    }
  } finally {
    for (const { table } of entries) {
      await query(`DROP TABLE IF EXISTS ${ident(scratchTableName(table))}`).catch(() => undefined);
    }
  }
  return {
    tables: entries.length,
    totalRecords: entries.reduce((sum, e) => sum + e.rows.length, 0),
    prevGenerationRetained: true,
  };
}

/** Fetch + decrypt + validate + real-restore a verified backup run. */
export async function runRealRestore(
  db: any,
  run: { id: number; organizationId: number; branchId: number | null; manifestKey: string; manifestSha256: string },
  actorUserId: number | null,
  connect: () => Promise<{ query: RestoreQuery; end: () => Promise<void> }>,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (env.MEDORA_DESKTOP_MODE !== "1" || env.MEDORA_ALLOW_REAL_RESTORE !== "1") {
    throw new Error("backup-real-restore-not-enabled");
  }
  if ((run.branchId ?? null) !== null) throw new Error("backup-real-restore-requires-org-wide-backup");
  const key = parseBackupKey(env[BACKUP_KEY_ENV]);
  if (!key) throw new Error("backup-encryption-key-missing");
  const envelope = await backupStorageGet(run.manifestKey, env);
  if (createHash("sha256").update(envelope).digest("hex") !== run.manifestSha256) {
    throw new Error("backup-integrity-mismatch");
  }
  const { payload, manifest } = decryptBackupEnvelope(envelope, key);
  if (manifest.scope.organizationId !== run.organizationId || (manifest.scope.branchId ?? null) !== null) {
    throw new Error("backup-scope-mismatch");
  }
  const conn = await connect();
  try {
    // Single-organization guard: an org-scoped backup must never wipe tenants.
    const orgRows = (await conn.query("SELECT COUNT(*) AS count FROM `organizations`")) as Array<{ count: number }>;
    if (Number(orgRows[0]?.count ?? 0) !== 1) throw new Error("backup-real-restore-requires-single-organization");
    const result = await executeRealRestore(conn.query, payload);
    await recordBackupAudit(db, {
      userId: actorUserId,
      organizationId: run.organizationId,
      branchId: null,
      action: "backup_real_restore_completed",
      entityId: `run:${run.id}:records:${result.totalRecords}`,
    }).catch(() => undefined);
    return { mode: "real" as const, runId: run.id, ...result };
  } finally {
    await conn.end().catch(() => undefined);
  }
}
