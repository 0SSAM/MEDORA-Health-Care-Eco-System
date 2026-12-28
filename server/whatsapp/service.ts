/**
 * service.ts — WhatsApp opt-in registry, message outbox, reminder engine.
 *
 * Storage rules:
 *  - Phone numbers and template parameters are AES-256-GCM encrypted at rest
 *    (key derived from JWT_SECRET, domain-separated); only a SHA-256 hash and
 *    a masked form are queryable/displayable.
 *  - Message bodies are not stored in plaintext: template key + encrypted
 *    parameters reconstruct what was sent.
 *  - Every send/opt-in/opt-out writes an audit_logs row (best-effort).
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { decryptSensitiveBytes, encryptSensitiveBytes, type EncryptedEnvelope } from "../domain/erp";
import { hashAuditRecord } from "../domain/internal-auth";
import { sendTemplateMessage, sendTextMessage, WhatsAppNotConfiguredError } from "./client";
import {
  containsClinicalDetail,
  dueReminderOffsets,
  getTemplate,
  isOptInMessage,
  isOptOutMessage,
  maskPhone,
  MAX_SEND_ATTEMPTS,
  nextRetryDelayMs,
  normalizePhone,
  phoneHash,
  readWhatsAppConfig,
  reminderIdempotencyKey,
  renderTemplateParameters,
  templateParameters,
  whatsappConfigStatus,
  type WhatsAppConfig,
} from "./policy";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export async function dbOrThrow(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new Error("database-unavailable");
  return db;
}

function rowsOf(result: unknown): Array<Record<string, any>> {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? (first as Array<Record<string, any>>) : [];
}
function insertIdOf(result: unknown): number {
  const first = Array.isArray(result) ? result[0] : result;
  return Number((first as { insertId?: number })?.insertId ?? 0);
}

let tablesReady = false;
export async function ensureWhatsAppTables(db: Db): Promise<void> {
  if (tablesReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS whatsapp_opt_ins (
      id INT AUTO_INCREMENT PRIMARY KEY,
      organizationId INT NOT NULL,
      branchId INT NULL,
      patientId INT NULL,
      customerId INT NULL,
      phoneHash VARCHAR(128) NOT NULL,
      phoneEncrypted TEXT NULL,
      phoneMasked VARCHAR(32) NOT NULL,
      status ENUM('opted_in','opted_out','pending') NOT NULL DEFAULT 'pending',
      source VARCHAR(64) NOT NULL DEFAULT 'staff',
      consentTextVersion VARCHAR(32) NOT NULL DEFAULT 'wa-consent-v1',
      capturedByUserId INT NULL,
      capturedAt DATETIME NULL,
      optedOutAt DATETIME NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_wa_optin_org_phone (organizationId, phoneHash),
      INDEX idx_wa_optin_patient (organizationId, patientId, status),
      INDEX idx_wa_optin_customer (organizationId, customerId, status)
    ) ENGINE=InnoDB
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      organizationId INT NOT NULL,
      branchId INT NULL,
      optInId INT NULL,
      direction ENUM('outbound','inbound') NOT NULL DEFAULT 'outbound',
      templateKey VARCHAR(64) NULL,
      paramsEncrypted TEXT NULL,
      phoneHash VARCHAR(128) NOT NULL,
      phoneMasked VARCHAR(32) NOT NULL,
      platformMessageId VARCHAR(160) NULL,
      status ENUM('queued','sending','sent','delivered','read','failed','received','blocked') NOT NULL DEFAULT 'queued',
      idempotencyKey VARCHAR(191) NOT NULL,
      appointmentId INT NULL,
      reminderKind VARCHAR(32) NULL,
      attempts INT NOT NULL DEFAULT 0,
      nextAttemptAt DATETIME NULL,
      lastError VARCHAR(255) NULL,
      createdByUserId INT NULL,
      sentAt DATETIME NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_wa_msg_idempotency (organizationId, idempotencyKey),
      INDEX idx_wa_msg_queue (status, nextAttemptAt),
      INDEX idx_wa_msg_org_created (organizationId, createdAt),
      INDEX idx_wa_msg_platform (platformMessageId)
    ) ENGINE=InnoDB
  `);
  tablesReady = true;
}

// --- encryption -------------------------------------------------------------
function encryptionKey(): Buffer | null {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) return null;
  return createHash("sha256").update(`medora-whatsapp:v1:${secret}`).digest();
}
export function encryptValue(plaintext: string): string | null {
  const key = encryptionKey();
  if (!key) return null;
  const envelope = encryptSensitiveBytes({
    plaintext: new TextEncoder().encode(plaintext),
    key,
    keyVersion: "whatsapp-v1",
  });
  return JSON.stringify(envelope);
}
export function decryptValue(stored: string | null): string | null {
  if (!stored) return null;
  const key = encryptionKey();
  if (!key) return null;
  try {
    const envelope = JSON.parse(stored) as EncryptedEnvelope;
    return new TextDecoder().decode(decryptSensitiveBytes(envelope, key));
  } catch {
    return null;
  }
}

// --- audit (best-effort; never blocks the operation) ------------------------
export async function auditWhatsApp(
  db: Db,
  input: { userId?: number | null; organizationId: number; branchId?: number | null; action: string; entityId: string },
): Promise<void> {
  try {
    const createdAt = new Date().toISOString();
    const recordHash = hashAuditRecord({
      eventType: input.action,
      userId: input.userId ?? null,
      organizationId: input.organizationId,
      branchId: input.branchId ?? null,
      requestId: input.entityId,
      createdAt,
    });
    await db.execute(sql`
      INSERT INTO audit_logs (userId, organizationId, branchId, action, entityType, entityId, previousHash, recordHash)
      VALUES (${input.userId ?? null}, ${input.organizationId}, ${input.branchId ?? null}, ${input.action}, 'whatsapp', ${input.entityId}, NULL, ${recordHash})
    `);
  } catch {
    // Audit signing key may be absent in minimal setups; the message log
    // itself remains the primary record.
  }
}

// --- opt-in registry ----------------------------------------------------------
export interface OptInInput {
  organizationId: number;
  branchId?: number | null;
  patientId?: number | null;
  customerId?: number | null;
  phone: string;
  source: string;
  capturedByUserId?: number | null;
}

export async function recordOptIn(db: Db, input: OptInInput) {
  await ensureWhatsAppTables(db);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new Error("invalid-phone");
  const hash = phoneHash(phone);
  await db.execute(sql`
    INSERT INTO whatsapp_opt_ins
      (organizationId, branchId, patientId, customerId, phoneHash, phoneEncrypted, phoneMasked, status, source, capturedByUserId, capturedAt, optedOutAt)
    VALUES (${input.organizationId}, ${input.branchId ?? null}, ${input.patientId ?? null}, ${input.customerId ?? null},
      ${hash}, ${encryptValue(phone)}, ${maskPhone(phone)}, 'opted_in', ${input.source}, ${input.capturedByUserId ?? null}, NOW(), NULL)
    ON DUPLICATE KEY UPDATE
      branchId = COALESCE(VALUES(branchId), branchId),
      patientId = COALESCE(VALUES(patientId), patientId),
      customerId = COALESCE(VALUES(customerId), customerId),
      phoneEncrypted = VALUES(phoneEncrypted),
      status = 'opted_in', source = VALUES(source),
      capturedByUserId = VALUES(capturedByUserId), capturedAt = NOW(), optedOutAt = NULL
  `);
  const rows = rowsOf(
    await db.execute(sql`SELECT id, status, phoneMasked, source, capturedAt FROM whatsapp_opt_ins WHERE organizationId=${input.organizationId} AND phoneHash=${hash} LIMIT 1`),
  );
  await auditWhatsApp(db, {
    userId: input.capturedByUserId,
    organizationId: input.organizationId,
    branchId: input.branchId,
    action: "whatsapp_opt_in",
    entityId: String(rows[0]?.id ?? hash.slice(0, 12)),
  });
  return rows[0] ?? null;
}

export async function recordOptOut(
  db: Db,
  input: { organizationId: number; phone: string; source: string; capturedByUserId?: number | null },
) {
  await ensureWhatsAppTables(db);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new Error("invalid-phone");
  const hash = phoneHash(phone);
  await db.execute(sql`
    INSERT INTO whatsapp_opt_ins
      (organizationId, phoneHash, phoneEncrypted, phoneMasked, status, source, capturedByUserId, optedOutAt)
    VALUES (${input.organizationId}, ${hash}, ${encryptValue(phone)}, ${maskPhone(phone)}, 'opted_out', ${input.source}, ${input.capturedByUserId ?? null}, NOW())
    ON DUPLICATE KEY UPDATE status='opted_out', source=VALUES(source), optedOutAt=NOW()
  `);
  // Cancel anything still queued for this number.
  await db.execute(sql`
    UPDATE whatsapp_messages SET status='blocked', lastError='opted-out'
    WHERE organizationId=${input.organizationId} AND phoneHash=${hash} AND status IN ('queued','sending')
  `);
  await auditWhatsApp(db, {
    userId: input.capturedByUserId,
    organizationId: input.organizationId,
    action: "whatsapp_opt_out",
    entityId: hash.slice(0, 12),
  });
  return { optedOut: true, phoneMasked: maskPhone(phone) };
}

export async function findOptIn(db: Db, organizationId: number, phone: string) {
  await ensureWhatsAppTables(db);
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const rows = rowsOf(
    await db.execute(sql`SELECT * FROM whatsapp_opt_ins WHERE organizationId=${organizationId} AND phoneHash=${phoneHash(normalized)} LIMIT 1`),
  );
  return rows[0] ?? null;
}

// --- outbox -------------------------------------------------------------------
export interface QueueTemplateInput {
  organizationId: number;
  branchId?: number | null;
  phone: string;
  templateKey: string;
  params: Record<string, string>;
  idempotencyKey: string;
  appointmentId?: number | null;
  reminderKind?: string | null;
  createdByUserId?: number | null;
  /** When set, message becomes due at this time instead of immediately. */
  sendAt?: Date | null;
}

/**
 * Queue a template message. Fails closed: unknown template, clinical
 * parameters, invalid phone, missing opt-in, or an opted-out number all
 * reject before anything is stored as sendable.
 */
export async function queueTemplateMessage(db: Db, input: QueueTemplateInput) {
  await ensureWhatsAppTables(db);
  const template = getTemplate(input.templateKey);
  if (!template) throw new Error("unknown-template");
  const parameters = templateParameters(template, input.params); // validates + clinical guard
  const phone = normalizePhone(input.phone);
  if (!phone) throw new Error("invalid-phone");
  const optIn = await findOptIn(db, input.organizationId, phone);
  if (!optIn || optIn.status !== "opted_in") throw new Error("patient-not-opted-in");

  const result = await db.execute(sql`
    INSERT INTO whatsapp_messages
      (organizationId, branchId, optInId, direction, templateKey, paramsEncrypted, phoneHash, phoneMasked,
       status, idempotencyKey, appointmentId, reminderKind, nextAttemptAt, createdByUserId)
    VALUES (${input.organizationId}, ${input.branchId ?? null}, ${optIn.id}, 'outbound', ${template.key},
      ${encryptValue(JSON.stringify(parameters))}, ${phoneHash(phone)}, ${maskPhone(phone)},
      'queued', ${input.idempotencyKey}, ${input.appointmentId ?? null}, ${input.reminderKind ?? null},
      ${input.sendAt ?? null}, ${input.createdByUserId ?? null})
    ON DUPLICATE KEY UPDATE id = id
  `);
  const id = insertIdOf(result);
  if (id) {
    await auditWhatsApp(db, {
      userId: input.createdByUserId,
      organizationId: input.organizationId,
      branchId: input.branchId,
      action: "whatsapp_message_queued",
      entityId: String(id),
    });
  }
  return { queued: id > 0, duplicate: id === 0, messageId: id || null };
}

export interface ProcessResult {
  processed: number;
  sent: number;
  failed: number;
  blocked: number;
  notConfigured: boolean;
}

/** Send due queued messages with retry/backoff. Safe to call repeatedly. */
export async function processOutbox(
  db: Db,
  config: WhatsAppConfig = readWhatsAppConfig(),
  limit = 50,
): Promise<ProcessResult> {
  await ensureWhatsAppTables(db);
  const result: ProcessResult = { processed: 0, sent: 0, failed: 0, blocked: 0, notConfigured: false };
  // Provider-aware gate: Meta credentials or Vonage sandbox credentials,
  // whichever WHATSAPP_PROVIDER selects; unknown/unconfigured fails closed
  // and queued messages simply wait (no attempts burned).
  if (!whatsappConfigStatus(config).sendingReady) {
    result.notConfigured = true;
    return result;
  }
  const due = rowsOf(
    await db.execute(sql`
      SELECT m.*, o.phoneEncrypted AS optInPhoneEncrypted, o.status AS optInStatus
      FROM whatsapp_messages m
      LEFT JOIN whatsapp_opt_ins o ON o.id = m.optInId
      WHERE m.direction='outbound' AND m.status='queued'
        AND (m.nextAttemptAt IS NULL OR m.nextAttemptAt <= NOW())
      ORDER BY m.id ASC LIMIT ${limit}
    `),
  );
  for (const msg of due) {
    result.processed += 1;
    const claim = await db.execute(sql`
      UPDATE whatsapp_messages SET status='sending', attempts=attempts+1
      WHERE id=${msg.id} AND status='queued'
    `);
    const claimed = Number((Array.isArray(claim) ? claim[0] : claim)?.affectedRows ?? 0);
    if (!claimed) continue;

    const phone = decryptValue(msg.optInPhoneEncrypted ?? null);
    if (msg.optInStatus !== "opted_in" || !phone) {
      await db.execute(sql`UPDATE whatsapp_messages SET status='blocked', lastError='not-opted-in-or-phone-unavailable' WHERE id=${msg.id}`);
      result.blocked += 1;
      continue;
    }
    try {
      const template = msg.templateKey ? getTemplate(msg.templateKey) : null;
      let platformMessageId: string | null;
      if (template) {
        const parameters = JSON.parse(decryptValue(msg.paramsEncrypted) ?? "[]") as string[];
        platformMessageId = (
          await sendTemplateMessage(config, {
            to: phone,
            metaTemplateName: template.metaName,
            languageCode: template.languageCode,
            parameters,
            // Providers without approved templates (Vonage sandbox) send
            // this rendered Arabic body as plain text; rendering re-runs
            // the clinical guard on the stored parameters.
            renderedText: renderTemplateParameters(template, parameters),
          })
        ).platformMessageId;
      } else {
        const body = decryptValue(msg.paramsEncrypted) ?? "";
        if (!body || containsClinicalDetail(body)) throw new Error("clinical-detail-not-allowed-on-whatsapp");
        platformMessageId = (await sendTextMessage(config, { to: phone, body })).platformMessageId;
      }
      await db.execute(sql`
        UPDATE whatsapp_messages SET status='sent', platformMessageId=${platformMessageId}, sentAt=NOW(), lastError=NULL
        WHERE id=${msg.id}
      `);
      result.sent += 1;
      await auditWhatsApp(db, {
        userId: msg.createdByUserId,
        organizationId: msg.organizationId,
        branchId: msg.branchId,
        // Provider in the action name keeps the audit trail honest about
        // which backend (Meta vs Vonage sandbox) actually sent the message.
        action:
          config.provider === "vonage_sandbox"
            ? "whatsapp_message_sent_vonage_sandbox"
            : config.provider === "360dialog_sandbox"
              ? "whatsapp_message_sent_360dialog_sandbox"
              : "whatsapp_message_sent",
        entityId: String(msg.id),
      });
    } catch (err) {
      if (err instanceof WhatsAppNotConfiguredError) {
        await db.execute(sql`UPDATE whatsapp_messages SET status='queued', attempts=GREATEST(attempts-1,0) WHERE id=${msg.id}`);
        result.notConfigured = true;
        break;
      }
      const attempts = Number(msg.attempts ?? 0) + 1;
      const message = err instanceof Error ? err.message.slice(0, 200) : "send-failed";
      if (attempts >= MAX_SEND_ATTEMPTS) {
        await db.execute(sql`UPDATE whatsapp_messages SET status='failed', lastError=${message} WHERE id=${msg.id}`);
        result.failed += 1;
      } else {
        const next = new Date(Date.now() + nextRetryDelayMs(attempts));
        await db.execute(sql`UPDATE whatsapp_messages SET status='queued', lastError=${message}, nextAttemptAt=${next} WHERE id=${msg.id}`);
      }
    }
  }
  return result;
}

// --- reminder engine ------------------------------------------------------------
export interface ReminderRunResult {
  scanned: number;
  queued: number;
  skippedNoOptIn: number;
  duplicates: number;
}

/**
 * Generate due appointment reminders. Appointments carry only a patientId, so
 * the phone comes from the opt-in registry (staff capture it with consent);
 * appointments without an opted-in number are skipped, never guessed.
 * Idempotency keys make catch-up runs after Render sleep duplicate-safe.
 */
export async function generateDueReminders(
  db: Db,
  config: WhatsAppConfig = readWhatsAppConfig(),
  now = new Date(),
): Promise<ReminderRunResult> {
  await ensureWhatsAppTables(db);
  const result: ReminderRunResult = { scanned: 0, queued: 0, skippedNoOptIn: 0, duplicates: 0 };
  const horizonHours = Math.max(...config.reminderOffsetsHours, 24);
  const appointments = rowsOf(
    await db.execute(sql`
      SELECT a.id, a.organizationId, a.branchId, a.patientId, a.specialty, a.scheduledAt,
             o.id AS optInId, o.phoneEncrypted, o.status AS optInStatus,
             org.displayName AS facilityName
      FROM healthcare_appointments a
      LEFT JOIN whatsapp_opt_ins o
        ON o.organizationId = a.organizationId AND o.patientId = a.patientId AND o.status='opted_in'
      LEFT JOIN organizations org ON org.id = a.organizationId
      WHERE a.status IN ('requested','confirmed')
        AND a.scheduledAt > ${now}
        AND a.scheduledAt <= DATE_ADD(${now}, INTERVAL ${horizonHours} HOUR)
      ORDER BY a.scheduledAt ASC LIMIT 500
    `),
  );
  for (const appt of appointments) {
    result.scanned += 1;
    const scheduledAt = new Date(appt.scheduledAt);
    const due = dueReminderOffsets(scheduledAt, config.reminderOffsetsHours, now);
    if (!due.length) continue;
    const phone = decryptValue(appt.phoneEncrypted ?? null);
    if (!appt.optInId || !phone) {
      result.skippedNoOptIn += 1;
      continue;
    }
    const date = scheduledAt.toLocaleDateString("ar-EG", { timeZone: "Africa/Cairo" });
    const time = scheduledAt.toLocaleTimeString("ar-EG", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
    for (const offset of due) {
      const queued = await queueTemplateMessage(db, {
        organizationId: appt.organizationId,
        branchId: appt.branchId,
        phone,
        templateKey: "appointment_reminder",
        params: {
          patientName: "عميلنا العزيز",
          facilityName: appt.facilityName ?? "ميدورا",
          date,
          time,
        },
        idempotencyKey: reminderIdempotencyKey(appt.id, offset),
        appointmentId: appt.id,
        reminderKind: `h${offset}`,
      }).catch(() => null);
      if (!queued) result.skippedNoOptIn += 1;
      else if (queued.duplicate) result.duplicates += 1;
      else result.queued += 1;
    }
  }
  return result;
}

/** One scheduler tick: generate reminders, then flush the outbox. */
export async function runWhatsAppTick(config: WhatsAppConfig = readWhatsAppConfig()) {
  const db = await getDb();
  if (!db) return { skipped: "no-database" as const };
  const reminders = await generateDueReminders(db, config);
  const outbox = await processOutbox(db, config);
  return { reminders, outbox };
}

let scheduler: NodeJS.Timeout | null = null;
/**
 * In-process scheduler for Render Free: ticks every 5 minutes while awake and
 * catches up on wake (due-window + idempotency). While the free service
 * sleeps nothing sends — reminders go out on the next wake, which the UI and
 * setup guide state honestly.
 */
export function startWhatsAppScheduler(intervalMs = 5 * 60_000): void {
  if (scheduler) return;
  const tick = () => {
    runWhatsAppTick().catch((err) => console.error("[whatsapp-scheduler]", err instanceof Error ? err.message : err));
  };
  // Catch-up shortly after boot, then on the interval.
  setTimeout(tick, 15_000).unref?.();
  scheduler = setInterval(tick, intervalMs);
  scheduler.unref?.();
}

// --- inbound webhook handling ---------------------------------------------------
export async function handleInboundMessage(
  db: Db,
  input: { organizationId: number; from: string; platformMessageId: string; body: string },
): Promise<{ action: "opted_out" | "opted_in" | "ticket" | "duplicate" }> {
  await ensureWhatsAppTables(db);
  const phone = normalizePhone(input.from);
  if (!phone) return { action: "duplicate" };
  const hash = phoneHash(phone);
  const idempotencyKey = `wa-inbound:${input.platformMessageId || `${hash}:${Date.now()}`}`;
  const inserted = await db.execute(sql`
    INSERT INTO whatsapp_messages
      (organizationId, direction, paramsEncrypted, phoneHash, phoneMasked, platformMessageId, status, idempotencyKey)
    VALUES (${input.organizationId}, 'inbound', ${encryptValue(input.body.slice(0, 1000))}, ${hash},
      ${maskPhone(phone)}, ${input.platformMessageId || null}, 'received', ${idempotencyKey})
    ON DUPLICATE KEY UPDATE id = id
  `);
  if (!insertIdOf(inserted)) return { action: "duplicate" };

  if (isOptOutMessage(input.body)) {
    await recordOptOut(db, { organizationId: input.organizationId, phone, source: "whatsapp-keyword" });
    return { action: "opted_out" };
  }
  if (isOptInMessage(input.body)) {
    await recordOptIn(db, { organizationId: input.organizationId, phone, source: "whatsapp-keyword" });
    return { action: "opted_in" };
  }
  // Route other inbound messages to the call-centre queue without storing the
  // body in the ticket subject (minimization: subject is generic).
  const customers = rowsOf(
    await db.execute(sql`SELECT id, branchId FROM customer_profiles WHERE organizationId=${input.organizationId} AND phone IN (${phone}, ${`0${phone.slice(2)}`}) LIMIT 1`),
  );
  const customer = customers[0];
  await db.execute(sql`
    INSERT INTO call_tickets (organizationId, branchId, customerId, channel, direction, subject, priority, status, disposition, createdByUserId)
    VALUES (${input.organizationId}, ${customer?.branchId ?? null}, ${customer?.id ?? null}, 'whatsapp', 'inbound',
      'رسالة واتساب واردة', 'normal', 'open', 'inbound_whatsapp', ${Number(process.env.MEDORA_SYSTEM_USER_ID ?? 1)})
  `);
  return { action: "ticket" };
}

export async function applyDeliveryStatus(
  db: Db,
  input: { organizationId: number; platformMessageId: string; status: string },
): Promise<void> {
  await ensureWhatsAppTables(db);
  const allowed = new Set(["sent", "delivered", "read", "failed"]);
  if (!allowed.has(input.status) || !input.platformMessageId) return;
  await db.execute(sql`
    UPDATE whatsapp_messages SET status=${input.status}
    WHERE organizationId=${input.organizationId} AND platformMessageId=${input.platformMessageId}
      AND status NOT IN ('read')
  `);
}
