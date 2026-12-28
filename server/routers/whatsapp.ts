/**
 * whatsapp.ts router — patient WhatsApp communication admin surface.
 * Every procedure verifies active organization membership server-side; the
 * client-supplied organizationId is a scope selector, never a grant. Sending
 * actions additionally require a managing role. Secrets are never returned:
 * status exposes only which env vars are missing.
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { branches, organizationMemberships } from "../../drizzle/schema";
import { protectedProcedure, router } from "../_core/trpc";
import {
  normalizePhone,
  readWhatsAppConfig,
  waMeLink,
  WHATSAPP_TEMPLATES,
  whatsappConfigStatus,
} from "../whatsapp/policy";
import {
  dbOrThrow,
  ensureWhatsAppTables,
  generateDueReminders,
  processOutbox,
  queueTemplateMessage,
  recordOptIn,
  recordOptOut,
} from "../whatsapp/service";

const scope = z.object({
  organizationId: z.number().int().positive(),
  branchId: z.number().int().positive().nullable().optional(),
});

const MANAGER_ROLES = new Set(["owner", "org_admin", "operations_manager"]);

async function assertScope(
  user: { id: number; role: string },
  organizationId: number,
  branchId: number | null | undefined,
  manage: boolean,
) {
  const db = await dbOrThrow();
  if (user.role !== "admin") {
    const membership = await db
      .select({ organizationRole: organizationMemberships.organizationRole })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.userId, user.id),
          eq(organizationMemberships.active, 1),
        ),
      )
      .limit(1);
    if (!membership.length) throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك عضوية فعّالة في هذه المنظمة." });
    if (manage && !MANAGER_ROLES.has(membership[0].organizationRole)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "إرسال رسائل واتساب متاح لمديري المنشأة والعمليات فقط." });
    }
  }
  if (branchId) {
    const branch = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.organizationId, organizationId), eq(branches.active, 1)))
      .limit(1);
    if (!branch.length) throw new TRPCError({ code: "FORBIDDEN", message: "الفرع غير متاح ضمن هذه المنظمة." });
  }
  await ensureWhatsAppTables(db);
  return db;
}

function rowsOf(result: unknown): Array<Record<string, any>> {
  const first = Array.isArray(result) ? result[0] : result;
  return Array.isArray(first) ? (first as Array<Record<string, any>>) : [];
}

function toTrpcError(err: unknown): TRPCError {
  const message = err instanceof Error ? err.message : "whatsapp-error";
  const known: Record<string, string> = {
    "invalid-phone": "رقم الموبايل غير صالح. أدخل الرقم بصيغة دولية أو مصرية محلية.",
    "patient-not-opted-in": "المريض لم يوافق على رسائل واتساب بعد. سجّل الموافقة أولاً.",
    "unknown-template": "قالب الرسالة غير معروف.",
    "clinical-detail-not-allowed-on-whatsapp": "ممنوع إرسال تفاصيل طبية عبر واتساب. استخدم قوالب المواعيد والإعلانات العامة فقط.",
    "database-unavailable": "قاعدة البيانات غير متاحة.",
  };
  const missingVar = message.startsWith("missing-template-variable:")
    ? `متغير قالب ناقص: ${message.split(":")[1]}`
    : null;
  return new TRPCError({
    code: "BAD_REQUEST",
    message: known[message] ?? missingVar ?? "تعذّر تنفيذ عملية واتساب.",
  });
}

export const whatsappRouter = router({
  status: protectedProcedure.input(scope).query(async ({ ctx, input }) => {
    await assertScope(ctx.user, input.organizationId, input.branchId, false);
    const config = readWhatsAppConfig();
    return {
      ...whatsappConfigStatus(config),
      webhookPath: "/api/whatsapp/webhook",
      templates: WHATSAPP_TEMPLATES.map((t) => ({
        key: t.key,
        metaName: t.metaName,
        languageCode: t.languageCode,
        category: t.category,
        titleAr: t.titleAr,
        bodyAr: t.bodyAr,
        variables: t.variables,
      })),
    };
  }),

  optIns: router({
    list: protectedProcedure
      .input(scope.extend({ limit: z.number().int().min(1).max(200).default(100) }))
      .query(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, false);
        const rows = rowsOf(
          await db.execute(sql`
            SELECT id, branchId, patientId, customerId, phoneMasked, status, source,
                   consentTextVersion, capturedAt, optedOutAt, createdAt
            FROM whatsapp_opt_ins
            WHERE organizationId=${input.organizationId}
            ORDER BY updatedAt DESC LIMIT ${input.limit}
          `),
        );
        return { optIns: rows };
      }),
    record: protectedProcedure
      .input(
        scope.extend({
          phone: z.string().trim().min(8).max(24),
          patientId: z.number().int().positive().nullable().optional(),
          customerId: z.number().int().positive().nullable().optional(),
          source: z.enum(["staff", "registration", "whatsapp-keyword"]).default("staff"),
          consentConfirmed: z.literal(true),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, false);
        try {
          const optIn = await recordOptIn(db, {
            organizationId: input.organizationId,
            branchId: input.branchId ?? null,
            patientId: input.patientId ?? null,
            customerId: input.customerId ?? null,
            phone: input.phone,
            source: input.source,
            capturedByUserId: ctx.user.id,
          });
          return { optIn };
        } catch (err) {
          throw toTrpcError(err);
        }
      }),
    optOut: protectedProcedure
      .input(scope.extend({ phone: z.string().trim().min(8).max(24) }))
      .mutation(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, true);
        try {
          return await recordOptOut(db, {
            organizationId: input.organizationId,
            phone: input.phone,
            source: "staff",
            capturedByUserId: ctx.user.id,
          });
        } catch (err) {
          throw toTrpcError(err);
        }
      }),
  }),

  messages: router({
    list: protectedProcedure
      .input(
        scope.extend({
          status: z.enum(["queued", "sending", "sent", "delivered", "read", "failed", "received", "blocked"]).optional(),
          limit: z.number().int().min(1).max(200).default(100),
        }),
      )
      .query(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, false);
        const rows = rowsOf(
          await db.execute(sql`
            SELECT id, branchId, direction, templateKey, phoneMasked, status, appointmentId,
                   reminderKind, attempts, nextAttemptAt, lastError, sentAt, createdAt
            FROM whatsapp_messages
            WHERE organizationId=${input.organizationId}
              AND (${input.status ?? null} IS NULL OR status=${input.status ?? null})
            ORDER BY id DESC LIMIT ${input.limit}
          `),
        );
        const counts = rowsOf(
          await db.execute(sql`
            SELECT status, COUNT(*) AS count FROM whatsapp_messages
            WHERE organizationId=${input.organizationId} GROUP BY status
          `),
        );
        return { messages: rows, counts };
      }),
    sendTemplate: protectedProcedure
      .input(
        scope.extend({
          phone: z.string().trim().min(8).max(24),
          templateKey: z.string().min(1).max(64),
          params: z.record(z.string(), z.string().max(500)),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, true);
        try {
          const queued = await queueTemplateMessage(db, {
            organizationId: input.organizationId,
            branchId: input.branchId ?? null,
            phone: input.phone,
            templateKey: input.templateKey,
            params: input.params,
            idempotencyKey: `wa-manual:${ctx.user.id}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`,
            createdByUserId: ctx.user.id,
          });
          const outbox = await processOutbox(db);
          return { ...queued, outbox };
        } catch (err) {
          throw toTrpcError(err);
        }
      }),
    sendTest: protectedProcedure
      .input(scope.extend({ phone: z.string().trim().min(8).max(24), facilityName: z.string().trim().min(2).max(120).default("ميدورا") }))
      .mutation(async ({ ctx, input }) => {
        const db = await assertScope(ctx.user, input.organizationId, input.branchId, true);
        const config = readWhatsAppConfig();
        if (!whatsappConfigStatus(config).sendingReady) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              config.provider === "vonage_sandbox"
                ? "Vonage Sandbox غير مهيأ بعد. أكمل متغيرات VONAGE في Render أولاً (راجع دليل الإعداد)."
                : config.provider === "360dialog_sandbox"
                  ? "360dialog Sandbox غير مهيأ بعد. أكمل D360_API_KEY في Render أولاً (راجع دليل الإعداد)."
                : "واتساب غير مهيأ بعد. أكمل إعداد Meta والمتغيرات في Render أولاً (راجع دليل الإعداد).",
          });
        }
        try {
          // The staff member testing explicitly consents for their own number.
          await recordOptIn(db, {
            organizationId: input.organizationId,
            branchId: input.branchId ?? null,
            phone: input.phone,
            source: "staff-test",
            capturedByUserId: ctx.user.id,
          });
          const queued = await queueTemplateMessage(db, {
            organizationId: input.organizationId,
            branchId: input.branchId ?? null,
            phone: input.phone,
            templateKey: "general_announcement",
            params: {
              patientName: "فريق العمل",
              facilityName: input.facilityName,
              announcement: "هذه رسالة اختبار من نظام ميدورا للتأكد من إعداد واتساب",
            },
            idempotencyKey: `wa-test:${ctx.user.id}:${Date.now()}`,
            createdByUserId: ctx.user.id,
          });
          const outbox = await processOutbox(db, config);
          return { ...queued, outbox };
        } catch (err) {
          throw toTrpcError(err);
        }
      }),
  }),

  reminders: router({
    runNow: protectedProcedure.input(scope).mutation(async ({ ctx, input }) => {
      const db = await assertScope(ctx.user, input.organizationId, input.branchId, true);
      const config = readWhatsAppConfig();
      const reminders = await generateDueReminders(db, config);
      const outbox = await processOutbox(db, config);
      return { reminders, outbox, sendingReady: whatsappConfigStatus(config).sendingReady };
    }),
  }),

  /** wa.me fallback link; works with no Meta configuration at all. */
  clickToChat: protectedProcedure
    .input(scope.extend({ phone: z.string().trim().min(8).max(24), text: z.string().max(500).optional() }))
    .query(async ({ ctx, input }) => {
      await assertScope(ctx.user, input.organizationId, input.branchId, false);
      if (!normalizePhone(input.phone)) throw toTrpcError(new Error("invalid-phone"));
      return { url: waMeLink(input.phone, input.text) };
    }),
});
