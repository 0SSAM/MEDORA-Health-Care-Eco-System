import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  auditLogs,
  backupPolicies,
  backupRuns,
  branches,
  healthcarePatients,
  organizations,
  users,
  products,
} from "../drizzle/schema";
import {
  backupEncryptionStatus,
  backupStorageMode,
  cronDueMinute,
  cronMatches,
  decidePolicyRun,
  decryptBackupEnvelope,
  backupRunErrorCode,
  ensureDefaultBackupPolicy,
  encryptBackupPayload,
  executeBackupRun,
  exportCoreTables,
  isBackupAdmin,
  parseBackupKey,
  pruneExpiredBackups,
  runRestoreDrill,
  scratchValidateBackup,
  sidecarKey,
  stripSensitiveColumns,
  type BackupPayload,
} from "./backup/encrypted-backup";

const testKey = Buffer.alloc(32, 7);
const testKeyEnv = testKey.toString("base64");

function samplePayload(): BackupPayload {
  return {
    format: "MEDORA-BACKUP-V2",
    generatedAt: "2026-12-28T00:00:00.000Z",
    scope: { organizationId: 1, branchId: 1 },
    tables: {
      organization: [{ id: 1, name: "Org" }],
      healthcarePatients: [
        { id: 5, organizationId: 1, branchId: 1, fullName: "Synthetic Patient" },
      ],
      sales: [],
    },
  };
}

/** Minimal chainable fake for the drizzle calls the backup module makes. */
function fakeDb(tableRows: Map<unknown, Record<string, unknown>[]>) {
  const inserted: { table: unknown; values: any }[] = [];
  const updated: { table: unknown; values: any }[] = [];
  const chunkCursor = new Map<unknown, number>();
  let nextId = 100;
  const db: any = {
    inserted,
    updated,
    select(fields?: unknown) {
      let table: unknown;
      const chain: any = {
        from(t: unknown) {
          table = t;
          return chain;
        },
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit(n: number) {
          if (fields && table === auditLogs) {
            return Promise.resolve([{ recordHash: "previous-hash" }]);
          }
          if (table === backupRuns) return Promise.resolve(tableRows.get(backupRuns) ?? []);
          const rows = tableRows.get(table) ?? [];
          const start = chunkCursor.get(table) ?? 0;
          const slice = rows.slice(start, start + n);
          chunkCursor.set(table, start + slice.length);
          return Promise.resolve(slice);
        },
      };
      return chain;
    },
    insert(table: unknown) {
      return {
        values(values: any) {
          inserted.push({ table, values });
          return Promise.resolve([{ insertId: nextId++ }]);
        },
      };
    },
    update(table: unknown) {
      return {
        set(values: any) {
          updated.push({ table, values });
          return { where: () => Promise.resolve() };
        },
      };
    },
  };
  return db;
}

describe("encrypted backup envelope", () => {
  it("round-trips AES-256-GCM and never contains plaintext patient data", () => {
    const { envelope, manifest } = encryptBackupPayload(samplePayload(), testKey);
    expect(envelope.toString("utf8")).not.toContain("Synthetic Patient");
    expect(manifest.totalRecords).toBe(2);
    expect(manifest.tables.find(t => t.name === "healthcarePatients")).toMatchObject({ count: 1 });
    const { payload } = decryptBackupEnvelope(envelope, testKey);
    expect(payload.tables.healthcarePatients[0].fullName).toBe("Synthetic Patient");
  });

  it("rejects tampered ciphertext, tampered manifest, and wrong key", () => {
    const { envelope } = encryptBackupPayload(samplePayload(), testKey);
    const tampered = Buffer.from(envelope);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptBackupEnvelope(tampered, testKey)).toThrow("backup-decrypt-failed");
    expect(() => decryptBackupEnvelope(envelope, Buffer.alloc(32, 9))).toThrow(
      "backup-decrypt-failed"
    );
    const newline = envelope.indexOf(0x0a);
    const header = JSON.parse(envelope.subarray(0, newline).toString("utf8"));
    header.manifest.tables[1].count = 99;
    const forged = Buffer.concat([
      Buffer.from(`${JSON.stringify(header)}\n`),
      envelope.subarray(newline + 1),
    ]);
    expect(() => decryptBackupEnvelope(forged, testKey)).toThrow("backup-manifest-mismatch");
  });

  it("key parsing is fail-closed and accepts base64 or hex 32-byte keys", () => {
    expect(backupEncryptionStatus({})).toMatchObject({
      configured: false,
      valid: false,
      reason: "backup-encryption-key-missing",
    });
    expect(backupEncryptionStatus({ MEDORA_BACKUP_ENCRYPTION_KEY: "too-short" })).toMatchObject({
      configured: true,
      valid: false,
      reason: "backup-encryption-key-invalid",
    });
    expect(parseBackupKey(testKeyEnv)?.length).toBe(32);
    expect(parseBackupKey(testKey.toString("hex"))?.equals(testKey)).toBe(true);
    expect(parseBackupKey("")).toBeNull();
  });

  it("scratch validation catches cross-scope rows without touching a database", () => {
    expect(scratchValidateBackup(samplePayload())).toMatchObject({
      checkedRows: 2,
      scopeViolations: 0,
    });
    const bad = samplePayload();
    bad.tables.healthcarePatients[0].organizationId = 2;
    expect(() => scratchValidateBackup(bad)).toThrow("backup-restore-scratch-invalid");
  });

  it("strips credential columns from exported rows", () => {
    expect(
      stripSensitiveColumns({ id: 1, passwordHash: "x", apiToken: "y", name: "ok" })
    ).toEqual({ id: 1, name: "ok" });
  });
});

describe("backup RBAC and storage mode", () => {
  it("allows only platform admin or organization owner/org_admin", () => {
    expect(isBackupAdmin("admin", null)).toBe(true);
    expect(isBackupAdmin("user", "owner")).toBe(true);
    expect(isBackupAdmin("user", "org_admin")).toBe(true);
    expect(isBackupAdmin("user", "member")).toBe(false);
    expect(isBackupAdmin("pharmacist", "manager")).toBe(false);
  });

  it("storage is S3, private local, or honestly none", () => {
    expect(backupStorageMode({})).toBe("none");
    expect(backupStorageMode({ MEDORA_BACKUP_LOCAL_DIR: "/tmp/x" })).toBe("local");
    expect(
      backupStorageMode({
        S3_ENDPOINT: "https://example.invalid",
        S3_BUCKET_NAME: "b",
        S3_ACCESS_KEY_ID: "k",
        S3_SECRET_ACCESS_KEY: "s",
        MEDORA_BACKUP_LOCAL_DIR: "/tmp/x",
      })
    ).toBe("s3");
  });
});

describe("backup scheduler decisions", () => {
  const policy = {
    id: 3,
    organizationId: 1,
    branchId: 1,
    retentionDays: 30,
    cronExpression: "0 0 2 * * *",
    createdAt: new Date("2026-12-01T00:00:00Z"),
  };

  it("matches 6-field UTC cron including Sunday as 0 or 7", () => {
    expect(cronMatches("0 0 2 * * *", new Date("2026-12-28T02:00:00Z"))).toBe(true);
    expect(cronMatches("0 0 2 * * *", new Date("2026-12-28T03:00:00Z"))).toBe(false);
    expect(cronMatches("0 0 3 * * 6", new Date("2026-12-26T03:00:00Z"))).toBe(true); // Saturday
    expect(
      cronDueMinute(
        "0 0 2 * * *",
        new Date("2026-12-28T01:50:00Z"),
        new Date("2026-12-28T02:05:00Z")
      )?.toISOString()
    ).toBe("2026-12-28T02:00:00.000Z");
  });

  it("runs on cron window, catches up after Render-style sleep, else idles", () => {
    expect(
      decidePolicyRun({
        policy,
        lastAttemptAt: new Date("2026-12-27T02:00:00Z"),
        windowStart: new Date("2026-12-28T01:50:00Z"),
        now: new Date("2026-12-28T02:05:00Z"),
      })
    ).toMatchObject({ action: "scheduled" });
    // Slept through 02:00, woke at 09:00 with no attempt for >24h.
    expect(
      decidePolicyRun({
        policy,
        lastAttemptAt: new Date("2026-12-26T02:00:00Z"),
        windowStart: new Date("2026-12-28T08:45:00Z"),
        now: new Date("2026-12-28T09:00:00Z"),
      })
    ).toMatchObject({ action: "catch-up" });
    expect(
      decidePolicyRun({
        policy,
        lastAttemptAt: new Date("2026-12-28T02:00:00Z"),
        windowStart: new Date("2026-12-28T08:45:00Z"),
        now: new Date("2026-12-28T09:00:00Z"),
      })
    ).toBeNull();
  });
});

describe("chunked export", () => {
  it("exports all rows across chunks with no silent truncation", async () => {
    const productRows = Array.from({ length: 250 }, (_, i) => ({
      id: i + 1,
      organizationId: 1,
      name: `p${i}`,
    }));
    const db = fakeDb(new Map([[products, productRows]]));
    const payload = await exportCoreTables(
      db,
      { organizationId: 1, branchId: null },
      { MEDORA_BACKUP_CHUNK_ROWS: "100" }
    );
    expect(payload.tables.products).toHaveLength(250);
  });

  it("fails loudly instead of truncating when the byte cap is exceeded", async () => {
    const db = fakeDb(
      new Map([[products, [{ id: 1, organizationId: 1, name: "x".repeat(5000) }]]])
    );
    await expect(
      exportCoreTables(db, { organizationId: 1, branchId: null }, { MEDORA_BACKUP_MAX_BYTES: "100" })
    ).rejects.toThrow("backup-too-large");
  });
});

describe("execute + restore drill (local private storage)", () => {
  it("writes only an encrypted envelope + metadata sidecar, then drills dry-run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "medora-backup-test-"));
    const env = { MEDORA_BACKUP_ENCRYPTION_KEY: testKeyEnv, MEDORA_BACKUP_LOCAL_DIR: dir };
    const db = fakeDb(
      new Map<unknown, Record<string, unknown>[]>([
        [organizations, [{ id: 1, name: "Org" }]],
        [
          healthcarePatients,
          [{ id: 5, organizationId: 1, branchId: 1, fullName: "Synthetic Patient" }],
        ],
      ])
    );
    const policy = { id: 1, organizationId: 1, branchId: 1, retentionDays: 30 };
    const result = await executeBackupRun(db, policy, {
      idempotencyKey: "manual-test-1",
      actorUserId: 9,
      trigger: "manual",
      env,
    });
    expect(result).toMatchObject({ status: "verified", recordCount: 2, storageMode: "local" });
    const envelope = await readFile(join(dir, result.manifestKey));
    expect(envelope.toString("utf8")).not.toContain("Synthetic Patient");
    const sidecar = await readFile(join(dir, sidecarKey(result.manifestKey)), "utf8");
    expect(sidecar).not.toContain("Synthetic Patient");
    expect(JSON.parse(sidecar)).toMatchObject({ totalRecords: 2, sizeBytes: envelope.length });

    const drill = await runRestoreDrill(
      db,
      {
        id: result.id,
        organizationId: 1,
        branchId: 1,
        manifestKey: result.manifestKey,
        manifestSha256: result.manifestSha256,
      },
      9,
      env
    );
    expect(drill).toMatchObject({
      mode: "dry-run",
      liveDatabaseTouched: false,
      totalRecords: 2,
    });
    const auditActions = db.inserted
      .filter((entry: any) => entry.table === auditLogs)
      .map((entry: any) => entry.values.action);
    expect(auditActions).toContain("backup_run_verified");
    expect(auditActions).toContain("backup_restore_drill_dry_run");
  });

  it("fails closed with a recorded failure when the key is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "medora-backup-test-"));
    const db = fakeDb(new Map());
    await expect(
      executeBackupRun(
        db,
        { id: 1, organizationId: 1, branchId: 1, retentionDays: 30 },
        {
          idempotencyKey: "manual-test-2",
          trigger: "manual",
          env: { MEDORA_BACKUP_LOCAL_DIR: dir },
        }
      )
    ).rejects.toThrow("backup-encryption-key-missing");
    expect(db.updated.some((entry: any) => entry.values.errorCode === "backup-encryption-key-missing")).toBe(true);
  });

  it("retention prunes expired objects but never the newest verified backup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "medora-backup-test-"));
    const env = { MEDORA_BACKUP_LOCAL_DIR: dir };
    await writeFile(join(dir, "old.medora-backup"), "old");
    await writeFile(join(dir, "new.medora-backup"), "new");
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const db = fakeDb(
      new Map([
        [
          backupRuns,
          [
            { id: 2, manifestKey: "new.medora-backup", completedAt: old },
            { id: 1, manifestKey: "old.medora-backup", completedAt: old },
          ],
        ],
      ])
    );
    const pruned = await pruneExpiredBackups(
      db,
      { id: 1, organizationId: 1, branchId: 1, retentionDays: 30 },
      3,
      env
    );
    expect(pruned).toBe(1);
    await expect(readFile(join(dir, "old.medora-backup"))).rejects.toThrow();
    await expect(readFile(join(dir, "new.medora-backup"), "utf8")).resolves.toBe("new");
  });
});


describe("ensureDefaultBackupPolicy", () => {
  it("creates the daily Online policy only when none is active", async () => {
    const rows = new Map<unknown, Record<string, unknown>[]>([
      [backupPolicies, []],
      [organizations, [{ id: 1 }]],
      [branches, [{ id: 1 }]],
      [users, [{ id: 5 }]],
    ]);
    const db = fakeDb(rows);
    const created = await ensureDefaultBackupPolicy(db, {});
    expect(created).toMatchObject({ organizationId: 1, branchId: null, destinationType: "online", cronExpression: "0 0 2 * * *", createdByUserId: 5 });
    expect(db.inserted).toHaveLength(1);
    expect(db.inserted[0].table).toBe(backupPolicies);
  });

  it("is a no-op when a policy exists or opt-out is set", async () => {
    const rows = new Map<unknown, Record<string, unknown>[]>([[backupPolicies, [{ id: 9 }]]]);
    const db = fakeDb(rows);
    expect(await ensureDefaultBackupPolicy(db, {})).toBeNull();
    expect(await ensureDefaultBackupPolicy(db, { MEDORA_BACKUP_DEFAULT_POLICY: "off" })).toBeNull();
    expect(db.inserted).toHaveLength(0);
  });
});


describe("backupRunErrorCode", () => {
  it("prefers AWS-style name/code and appends HTTP status, bounded and safe", () => {
    const aws = Object.assign(new Error("UnknownError"), { name: "InvalidAccessKeyId", $metadata: { httpStatusCode: 403 } });
    expect(backupRunErrorCode(aws)).toBe("InvalidAccessKeyId:403");
    expect(backupRunErrorCode(Object.assign(new Error("x"), { code: "ER_ACCESS_DENIED_ERROR" }))).toBe("ER_ACCESS_DENIED_ERROR");
    expect(backupRunErrorCode(new Error("backup-encryption-key-missing"))).toBe("backup-encryption-key-missing");
    expect(backupRunErrorCode("weird secret value with spaces")).toBe("weird");
    expect(backupRunErrorCode(null)).toBe("backup-failed");
  });
});
