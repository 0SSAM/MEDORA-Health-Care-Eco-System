/**
 * webhooks.ts — Express webhook endpoints for Twilio Programmable Voice.
 * WhatsApp events are handled by the secure module in server/whatsapp/webhook.ts
 * (mounted at /api/whatsapp and /api/channels/whatsapp); the legacy plaintext
 * channel_messages path was removed.
 * Provider callbacks are authenticated before any database mutation.
 */
import express, { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { getRawPool } from "./db";
import { parseStatusCallback, verifyTwilioSignature } from "./twilio";

const DEFAULT_ORG = Number(process.env.MEDORA_DEFAULT_ORG_ID ?? 1);

// Webhooks are public internet-facing endpoints. Keep the limit high enough for
// legitimate provider bursts while preventing unbounded request flooding.
const webhookRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

function twilioRequestUrl(req: Request): string {
  const protocol = String(req.get("x-forwarded-proto") ?? req.protocol).split(",")[0].trim();
  return `${protocol}://${req.get("host") ?? ""}${req.originalUrl}`;
}

function verifyTwilioRequest(req: Request, params: Record<string, string>): boolean {
  const authToken = process.env.TWILIO_AUTH_TOKEN ?? "";
  const signature = req.get("X-Twilio-Signature");
  if (!authToken || !signature) return false;
  const expectedAccountSid = process.env.TWILIO_ACCOUNT_SID;
  if (expectedAccountSid && params.AccountSid && params.AccountSid !== expectedAccountSid) return false;
  return verifyTwilioSignature(authToken, twilioRequestUrl(req), params, signature);
}

export function webhookRouter(): Router {
  const r = Router();
  r.use(webhookRateLimit);

  r.post("/twilio/voice", express.urlencoded({ extended: true }), (req: Request, res: Response) => {
    const params = Object.fromEntries(Object.entries(req.body as Record<string, unknown>).map(([key, value]) => [key, Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "")]));
    if (!verifyTwilioRequest(req, params)) {
      res.status(403).send("Webhook signature verification failed");
      return;
    }
    res.type("text/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<Response><Say language="ar">مرحبًا بك في ميدورا للرعاية الصحية. سيتم تحويل مكالمتك إلى الفريق المتاح.</Say><Queue>medora_support</Queue></Response>`);
  });

  r.post("/twilio/status", express.urlencoded({ extended: true }), async (req: Request, res: Response) => {
    try {
      const params = Object.fromEntries(Object.entries(req.body as Record<string, unknown>).map(([key, value]) => [key, Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "")]));
      if (!verifyTwilioRequest(req, params)) {
        res.status(403).send("Webhook signature verification failed");
        return;
      }
      const cb = parseStatusCallback(req.body as Record<string, string | string[] | undefined>);
      const pool = getRawPool();
      await pool.query(
        "INSERT INTO channel_calls (organizationId, platformCallSid, direction, fromNumber, toNumber, status, durationSeconds, recordingUrl) VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status), durationSeconds=VALUES(durationSeconds), recordingUrl=VALUES(recordingUrl)",
        [DEFAULT_ORG, cb.callSid, cb.direction.startsWith("in") ? "inbound" : "outbound", cb.from, cb.to, cb.callStatus, cb.callDuration ? Number(cb.callDuration) : null, cb.recordingUrl || null],
      );
      const [tickets] = await pool.query(
        "SELECT id FROM call_tickets WHERE organizationId=? AND subject LIKE ? ORDER BY id DESC LIMIT 1",
        [DEFAULT_ORG, `%${cb.to}%`],
      );
      if ((tickets as Array<{ id: number }>).length && cb.callStatus) {
        const statusMap: Record<string, string> = { completed: "resolved", busy: "pending", "no-answer": "pending", failed: "pending", canceled: "pending" };
        const next = statusMap[cb.callStatus] ?? "pending";
        await pool.query("UPDATE call_tickets SET status=? WHERE organizationId=? AND id=?", [next, DEFAULT_ORG, (tickets as Array<{ id: number }>)[0].id]);
      }
      res.sendStatus(200);
    } catch (err) {
      console.error("[twilio-status]", err);
      res.sendStatus(500);
    }
  });

  return r;
}
