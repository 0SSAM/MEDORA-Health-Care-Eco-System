/**
 * webhook.ts — Meta WhatsApp webhook (GET verification + POST events).
 * Fail-closed: without WHATSAPP_VERIFY_TOKEN / WHATSAPP_APP_SECRET configured
 * nothing is accepted, and POST requires a valid X-Hub-Signature-256 over the
 * exact raw body before any database mutation.
 */
import express, { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { parseWebhookPayload, verifyWebhook, verifyWebhookSignature } from "../channels/whatsapp";
import { readWhatsAppConfig } from "./policy";
import { applyDeliveryStatus, dbOrThrow, handleInboundMessage } from "./service";

type RawBodyRequest = Request & { rawBody?: Buffer };

export function whatsappWebhookRouter(): Router {
  const r = Router();
  r.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false }));

  const verifyHandler = (req: Request, res: Response) => {
    const config = readWhatsAppConfig();
    const challenge = verifyWebhook(req.query as Record<string, unknown>, config.verifyToken);
    if (challenge === null || !/^[A-Za-z0-9._~:/?[\]@!$'()*+,;=% -]{1,256}$/.test(challenge)) {
      res.status(403).send("Verification failed");
      return;
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.status(200).end(challenge);
  };

  const eventsHandler = async (req: Request, res: Response) => {
    try {
      const config = readWhatsAppConfig();
      const rawBody = (req as RawBodyRequest).rawBody;
      if (!config.appSecret || !rawBody || !verifyWebhookSignature(config.appSecret, rawBody, req.get("X-Hub-Signature-256"))) {
        res.status(403).send("Webhook signature verification failed");
        return;
      }
      const { messages, statuses } = parseWebhookPayload(req.body);
      const db = await dbOrThrow();
      const organizationId = config.defaultOrganizationId;
      for (const status of statuses) {
        await applyDeliveryStatus(db, { organizationId, platformMessageId: status.id, status: status.status });
      }
      for (const message of messages) {
        await handleInboundMessage(db, {
          organizationId,
          from: message.from,
          platformMessageId: message.id,
          body: message.body,
        });
      }
      res.sendStatus(200);
    } catch (err) {
      console.error("[whatsapp-webhook]", err instanceof Error ? err.message : err);
      res.sendStatus(500);
    }
  };

  const jsonWithRaw = express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = Buffer.from(buf);
    },
  });

  // Canonical path (documented in the setup guide) …
  r.get("/webhook", verifyHandler);
  r.post("/webhook", jsonWithRaw, eventsHandler);
  return r;
}
