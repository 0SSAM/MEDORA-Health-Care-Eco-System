// © 2024-2026 MEDORA Health Care Eco System. All rights reserved. Proprietary and confidential.
/**
 * Minimal env-gated SMTP client built on Node's `net`/`tls` only.
 *
 * Medora deliberately avoids a new mail dependency for password recovery:
 * this module speaks just enough SMTP (EHLO, STARTTLS, AUTH PLAIN/LOGIN,
 * MAIL/RCPT/DATA) to deliver one transactional message through the
 * institution's own SMTP provider. It fails closed:
 *  - incomplete/invalid configuration  -> `null` config, nothing is sent;
 *  - credentials are only sent over TLS unless the operator explicitly
 *    opts into a plaintext local relay with SMTP_ALLOW_PLAIN=true;
 *  - when TLS is required (the default) and the server does not offer
 *    STARTTLS (and the connection is not implicit TLS), sending aborts
 *    before AUTH or DATA.
 * Secrets are never logged; errors carry only a stage label and the SMTP
 * reply code, never credentials, recipients, or message content.
 */
import { randomBytes } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

export type SmtpConfig = {
  host: string;
  port: number;
  /** Implicit TLS from the first byte (typically port 465). */
  secure: boolean;
  /** Require STARTTLS when not implicit TLS (default true). */
  requireTls: boolean;
  /** Explicit operator opt-in for a plaintext local relay. Default false. */
  allowPlain: boolean;
  user?: string;
  pass?: string;
  from: string;
  fromName: string;
  heloName: string;
  timeoutMs: number;
};

export type SmtpMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

const EMAIL_RE = /^[^\s@<>()[\]\\.,;:"']+@[^\s@<>()[\]\\.,;:"']+\.[^\s@<>()[\]\\.,;:"']+$/;

export function isValidEmailAddress(value: string | null | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.length >= 3 && trimmed.length <= 320 && EMAIL_RE.test(trimmed) && !/[\r\n]/.test(trimmed);
}

/** Addresses that can never receive internet mail (seeded role accounts etc.). */
export function isDeliverableEmailAddress(value: string | null | undefined): value is string {
  if (!isValidEmailAddress(value)) return false;
  const domain = value.trim().toLowerCase().split("@").pop() ?? "";
  if (/\.(local|invalid|test|example|internal|lan|home)$/.test(domain)) return false;
  if (domain === "example.com" || domain === "example.org" || domain === "example.net" || domain === "localhost") return false;
  return true;
}

function parseBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off", ""].includes(normalized)) return false;
  return undefined;
}

function sanitizeHeloName(value: string | undefined): string {
  const candidate = (value ?? "").trim().toLowerCase().replace(/[^a-z0-9.-]/g, "");
  return /^[a-z0-9]/.test(candidate) && candidate.includes(".") ? candidate.slice(0, 120) : "medora.local";
}

/**
 * Parse SMTP configuration from the environment. Returns `null` when mail
 * delivery is not (fully) configured so callers can fail closed and say so
 * honestly instead of pretending a message was sent.
 *
 * Required: SMTP_HOST and a valid sender (SMTP_FROM, falling back to the
 * pre-existing REPORT_FROM_EMAIL). SMTP_USER/SMTP_PASS (aliases
 * SMTP_USERNAME/SMTP_PASSWORD) must be set together or not at all.
 */
export function parseSmtpConfig(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  if (!host || /[\s\r\n]/.test(host)) return null;

  const from = (env.SMTP_FROM ?? env.REPORT_FROM_EMAIL ?? "").trim();
  if (!isValidEmailAddress(from)) return null;

  const user = (env.SMTP_USER ?? env.SMTP_USERNAME ?? "").trim() || undefined;
  const pass = env.SMTP_PASS ?? env.SMTP_PASSWORD ?? undefined;
  if ((user && !pass) || (!user && pass)) return null;

  const portRaw = env.SMTP_PORT?.trim();
  const port = portRaw ? Number(portRaw) : 587;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;

  const secure = parseBoolean(env.SMTP_SECURE) ?? port === 465;
  const allowPlain = parseBoolean(env.SMTP_ALLOW_PLAIN) ?? false;
  const requireTls = parseBoolean(env.SMTP_REQUIRE_TLS) ?? !allowPlain;
  // Plaintext with credentials is never implicit: it needs the explicit
  // SMTP_ALLOW_PLAIN opt-in, and even then only for a trusted local relay.
  if (!secure && !requireTls && !allowPlain) return null;

  const timeoutRaw = Number(env.SMTP_TIMEOUT_MS ?? "");
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0
    ? Math.min(60_000, Math.max(1_000, Math.floor(timeoutRaw)))
    : 10_000;

  let heloName = "medora.local";
  try {
    if (env.PUBLIC_BASE_URL) heloName = sanitizeHeloName(new URL(env.PUBLIC_BASE_URL).hostname);
  } catch { /* keep default */ }

  const fromName = (env.SMTP_FROM_NAME ?? "MEDORA").replace(/[\r\n<>"]/g, "").trim().slice(0, 80) || "MEDORA";

  return { host, port, secure, requireTls, allowPlain, user, pass: pass || undefined, from, fromName, heloName, timeoutMs };
}

export class SmtpDeliveryError extends Error {
  readonly stage: string;
  readonly replyCode?: number;
  constructor(stage: string, replyCode?: number) {
    super(`SMTP delivery failed at ${stage}${replyCode ? ` (reply ${replyCode})` : ""}`);
    this.name = "SmtpDeliveryError";
    this.stage = stage;
    this.replyCode = replyCode;
  }
}

function encodeHeaderWord(value: string): string {
  // RFC 2047 encoded-word; keeps Arabic subjects/display names intact.
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function base64Lines(value: string): string {
  return Buffer.from(value, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n").trimEnd();
}

/** Build the RFC 5322 message (multipart/alternative, UTF-8). */
export function buildMimeMessage(config: Pick<SmtpConfig, "from" | "fromName">, message: SmtpMessage, now = new Date()): string {
  if (!isValidEmailAddress(config.from) || !isValidEmailAddress(message.to)) {
    throw new SmtpDeliveryError("address-validation");
  }
  const boundary = `medora-${randomBytes(18).toString("hex")}`;
  const fromDomain = config.from.split("@").pop() ?? "medora.local";
  const subject = /^[\x20-\x7e]*$/.test(message.subject) ? message.subject.replace(/[\r\n]/g, " ") : encodeHeaderWord(message.subject.replace(/[\r\n]/g, " "));
  const fromHeader = /^[\x20-\x7e]*$/.test(config.fromName)
    ? `"${config.fromName.replace(/"/g, "")}" <${config.from}>`
    : `${encodeHeaderWord(config.fromName)} <${config.from}>`;
  return [
    `From: ${fromHeader}`,
    `To: <${message.to.trim()}>`,
    `Subject: ${subject}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomBytes(16).toString("hex")}@${fromDomain}>`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated",
    "X-Auto-Response-Suppress: All",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(message.text),
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(message.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

type SmtpReply = { code: number; lines: string[] };

/** Sequential SMTP reply reader handling multi-line `250-...` replies. */
class SmtpConnection {
  private buffer = "";
  private pending: Array<{ resolve: (reply: SmtpReply) => void; reject: (error: Error) => void }> = [];
  private failure: Error | null = null;

  constructor(private socket: Socket | TLSSocket, private timeoutMs: number) {
    this.attach(socket);
  }

  private attach(socket: Socket | TLSSocket) {
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      this.buffer += chunk;
      this.drain();
    });
    socket.on("error", () => this.fail(new SmtpDeliveryError("connection")));
    socket.on("close", () => {
      if (this.pending.length > 0) this.fail(new SmtpDeliveryError("connection-closed"));
    });
  }

  private fail(error: Error) {
    if (!this.failure) this.failure = error;
    const pending = this.pending.splice(0);
    for (const waiter of pending) waiter.reject(this.failure);
  }

  private drain() {
    for (;;) {
      const lines = this.buffer.split("\r\n");
      // Need at least one complete line; a reply ends with "NNN " (or bare "NNN").
      let consumed = 0;
      const replyLines: string[] = [];
      let finalCode: number | null = null;
      for (let i = 0; i < lines.length - 1; i += 1) {
        const line = lines[i];
        const match = /^(\d{3})([ -])(.*)$/.exec(line) ?? /^(\d{3})$/.exec(line);
        if (!match) { consumed = i + 1; continue; }
        replyLines.push(line);
        consumed = i + 1;
        if (match[2] !== "-") { finalCode = Number(match[1]); break; }
      }
      if (finalCode === null) return;
      this.buffer = lines.slice(consumed).join("\r\n");
      const waiter = this.pending.shift();
      if (waiter) waiter.resolve({ code: finalCode, lines: replyLines });
      if (this.pending.length === 0) return;
    }
  }

  readReply(stage: string): Promise<SmtpReply> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.socket.destroy();
        reject(new SmtpDeliveryError(stage));
      }, this.timeoutMs);
      this.pending.push({
        resolve: reply => { clearTimeout(timer); resolve(reply); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.drain();
    });
  }

  async command(stage: string, line: string, expected: number[]): Promise<SmtpReply> {
    this.socket.write(`${line}\r\n`);
    const reply = await this.readReply(stage);
    if (!expected.includes(reply.code)) throw new SmtpDeliveryError(stage, reply.code);
    return reply;
  }

  writeRaw(data: string) {
    this.socket.write(data);
  }

  /** Replace the plaintext socket with its TLS upgrade, keeping the reader. */
  upgradeToTls(host: string): Promise<void> {
    const plain = this.socket;
    plain.removeAllListeners("data");
    plain.removeAllListeners("error");
    plain.removeAllListeners("close");
    this.buffer = "";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { plain.destroy(); reject(new SmtpDeliveryError("starttls")); }, this.timeoutMs);
      const secureSocket = tlsConnect({ socket: plain, servername: host, rejectUnauthorized: true }, () => {
        clearTimeout(timer);
        this.socket = secureSocket;
        this.failure = null;
        this.attach(secureSocket);
        resolve();
      });
      secureSocket.once("error", () => {
        clearTimeout(timer);
        reject(new SmtpDeliveryError("starttls"));
      });
    });
  }

  close() {
    try { this.socket.end(); } catch { /* already closed */ }
    const timer = setTimeout(() => { try { this.socket.destroy(); } catch { /* noop */ } }, 250);
    timer.unref?.();
  }
}

function parseExtensions(reply: SmtpReply): Map<string, string> {
  const extensions = new Map<string, string>();
  for (const line of reply.lines.slice(1)) {
    const text = line.slice(4).trim();
    const [name, ...rest] = text.split(/\s+/);
    if (name) extensions.set(name.toUpperCase(), rest.join(" ").toUpperCase());
  }
  // Some servers put extensions on the first line too; harmless to include.
  const first = reply.lines[0]?.slice(4).trim().split(/\s+/)[0];
  if (first && /^[A-Z][A-Z0-9-]*$/.test(first)) extensions.set(first.toUpperCase(), extensions.get(first.toUpperCase()) ?? "");
  return extensions;
}

/**
 * Deliver one message. Throws `SmtpDeliveryError` (stage + reply code only)
 * on any failure; callers must not surface SMTP details to end users.
 */
export async function sendSmtpMail(config: SmtpConfig, message: SmtpMessage): Promise<void> {
  const mime = buildMimeMessage(config, message);
  const socket: Socket | TLSSocket = config.secure
    ? tlsConnect({ host: config.host, port: config.port, servername: config.host, rejectUnauthorized: true })
    : netConnect({ host: config.host, port: config.port });
  socket.setTimeout(config.timeoutMs, () => socket.destroy(new Error("smtp timeout")));
  const connection = new SmtpConnection(socket, config.timeoutMs);
  let encrypted = config.secure;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new SmtpDeliveryError("connect")), config.timeoutMs);
      socket.once(config.secure ? "secureConnect" : "connect", () => { clearTimeout(timer); resolve(); });
      socket.once("error", () => { clearTimeout(timer); reject(new SmtpDeliveryError("connect")); });
    });
    const greeting = await connection.readReply("greeting");
    if (greeting.code !== 220) throw new SmtpDeliveryError("greeting", greeting.code);

    let extensions = parseExtensions(await connection.command("ehlo", `EHLO ${config.heloName}`, [250]));

    if (!encrypted && extensions.has("STARTTLS")) {
      await connection.command("starttls", "STARTTLS", [220]);
      await connection.upgradeToTls(config.host);
      encrypted = true;
      extensions = parseExtensions(await connection.command("ehlo-tls", `EHLO ${config.heloName}`, [250]));
    }
    if (!encrypted && config.requireTls) throw new SmtpDeliveryError("tls-required");
    if (!encrypted && !config.allowPlain) throw new SmtpDeliveryError("tls-required");

    if (config.user && config.pass) {
      if (!encrypted && !config.allowPlain) throw new SmtpDeliveryError("auth-tls-required");
      const mechanisms = (extensions.get("AUTH") ?? "").split(/\s+/).filter(Boolean);
      if (mechanisms.length === 0 || mechanisms.includes("PLAIN")) {
        const token = Buffer.from(`\0${config.user}\0${config.pass}`, "utf8").toString("base64");
        await connection.command("auth", `AUTH PLAIN ${token}`, [235]);
      } else if (mechanisms.includes("LOGIN")) {
        await connection.command("auth", "AUTH LOGIN", [334]);
        await connection.command("auth", Buffer.from(config.user, "utf8").toString("base64"), [334]);
        await connection.command("auth", Buffer.from(config.pass, "utf8").toString("base64"), [235]);
      } else {
        throw new SmtpDeliveryError("auth-unsupported");
      }
    }

    await connection.command("mail-from", `MAIL FROM:<${config.from}>`, [250]);
    await connection.command("rcpt-to", `RCPT TO:<${message.to.trim()}>`, [250, 251]);
    await connection.command("data", "DATA", [354]);
    // Dot-stuffing: a lone "." line must never terminate DATA early.
    const stuffed = mime.replace(/\r\n\./g, "\r\n..");
    connection.writeRaw(`${stuffed.endsWith("\r\n") ? stuffed : `${stuffed}\r\n`}.\r\n`);
    const accepted = await connection.readReply("data-accepted");
    if (accepted.code !== 250) throw new SmtpDeliveryError("data-accepted", accepted.code);
    try { await connection.command("quit", "QUIT", [221, 250]); } catch { /* message already accepted */ }
  } finally {
    connection.close();
  }
}
