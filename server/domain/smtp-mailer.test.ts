import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMimeMessage,
  isDeliverableEmailAddress,
  parseSmtpConfig,
  sendSmtpMail,
  SmtpDeliveryError,
  type SmtpConfig,
} from "./smtp-mailer";

describe("parseSmtpConfig (fail-closed)", () => {
  const base = { SMTP_HOST: "smtp.hospital.org", SMTP_FROM: "medora@hospital.org" } as NodeJS.ProcessEnv;

  it("returns null when host or sender is missing/invalid", () => {
    expect(parseSmtpConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(parseSmtpConfig({ SMTP_HOST: "smtp.hospital.org" } as NodeJS.ProcessEnv)).toBeNull();
    expect(parseSmtpConfig({ SMTP_HOST: "smtp.hospital.org", SMTP_FROM: "not-an-email" } as NodeJS.ProcessEnv)).toBeNull();
    expect(parseSmtpConfig({ ...base, SMTP_PORT: "99999" })).toBeNull();
  });

  it("requires user and pass together", () => {
    expect(parseSmtpConfig({ ...base, SMTP_USER: "medora@hospital.org" })).toBeNull();
    expect(parseSmtpConfig({ ...base, SMTP_PASS: "secret" })).toBeNull();
    const config = parseSmtpConfig({ ...base, SMTP_USER: "medora@hospital.org", SMTP_PASS: "secret" });
    expect(config?.user).toBe("medora@hospital.org");
    expect(config?.port).toBe(587);
    expect(config?.secure).toBe(false);
    expect(config?.requireTls).toBe(true);
  });

  it("defaults implicit TLS on 465 and falls back to REPORT_FROM_EMAIL", () => {
    const config = parseSmtpConfig({ SMTP_HOST: "smtp.hospital.org", REPORT_FROM_EMAIL: "reports@hospital.org", SMTP_PORT: "465" } as NodeJS.ProcessEnv);
    expect(config?.from).toBe("reports@hospital.org");
    expect(config?.secure).toBe(true);
  });

  it("never allows plaintext unless explicitly opted in", () => {
    expect(parseSmtpConfig({ ...base, SMTP_REQUIRE_TLS: "false" })).toBeNull();
    const relay = parseSmtpConfig({ ...base, SMTP_REQUIRE_TLS: "false", SMTP_ALLOW_PLAIN: "true" });
    expect(relay?.allowPlain).toBe(true);
    expect(relay?.requireTls).toBe(false);
  });
});

describe("deliverable address check", () => {
  it("rejects seeded/local/example addresses", () => {
    expect(isDeliverableEmailAddress("nurse@hospital.org")).toBe(true);
    expect(isDeliverableEmailAddress("doctor@medora.local")).toBe(false);
    expect(isDeliverableEmailAddress("a@example.com")).toBe(false);
    expect(isDeliverableEmailAddress("not-an-email")).toBe(false);
    expect(isDeliverableEmailAddress(null)).toBe(false);
    expect(isDeliverableEmailAddress("a@hospital.org\r\nBcc: x@y.org")).toBe(false);
  });
});

describe("MIME message", () => {
  it("encodes Arabic subject and both bodies, with no header injection", () => {
    const mime = buildMimeMessage(
      { from: "medora@hospital.org", fromName: "MEDORA" },
      { to: "nurse@hospital.org", subject: "إعادة تعيين كلمة المرور\r\nBcc: evil@x.org", text: "مرحباً hello", html: "<p>مرحباً</p>" },
      new Date("2026-12-28T00:00:00Z"),
    );
    expect(mime).toContain("Subject: =?UTF-8?B?");
    expect(mime).not.toContain("\r\nBcc:");
    expect(mime).toContain("multipart/alternative");
    expect(mime).toContain(Buffer.from("مرحباً hello", "utf8").toString("base64"));
    expect(mime).toContain("Auto-Submitted: auto-generated");
  });
});

type FakeSmtp = { server: Server; port: number; received: string[]; data: () => string };

async function startFakeSmtp(options: { authMechanisms?: string; startTls?: boolean; rejectRcpt?: boolean } = {}): Promise<FakeSmtp> {
  const received: string[] = [];
  let dataMode = false;
  let dataBuffer = "";
  const server = createServer((socket: Socket) => {
    socket.setEncoding("utf8");
    socket.write("220 fake.smtp ESMTP ready\r\n");
    let buffer = "";
    socket.on("data", chunk => {
      if (dataMode) {
        dataBuffer += chunk;
        if (dataBuffer.includes("\r\n.\r\n")) {
          dataMode = false;
          socket.write("250 2.0.0 queued\r\n");
        }
        return;
      }
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        received.push(line);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO")) {
          const extensions = ["250-fake.smtp greets medora"];
          if (options.startTls) extensions.push("250-STARTTLS");
          if (options.authMechanisms) extensions.push(`250-AUTH ${options.authMechanisms}`);
          extensions.push("250 8BITMIME");
          socket.write(`${extensions.join("\r\n")}\r\n`);
        } else if (upper.startsWith("AUTH PLAIN")) socket.write("235 2.7.0 authenticated\r\n");
        else if (upper === "AUTH LOGIN") socket.write("334 VXNlcm5hbWU6\r\n");
        else if (upper.startsWith("MAIL FROM")) socket.write("250 2.1.0 ok\r\n");
        else if (upper.startsWith("RCPT TO")) socket.write(options.rejectRcpt ? "550 5.1.1 no such user\r\n" : "250 2.1.5 ok\r\n");
        else if (upper === "DATA") { dataMode = true; socket.write("354 end with . on its own line\r\n"); }
        else if (upper === "QUIT") { socket.write("221 bye\r\n"); socket.end(); }
        else if (received.some(entry => entry.toUpperCase() === "AUTH LOGIN")) {
          // LOGIN username/password challenges (base64 lines).
          const loginLines = received.filter(entry => !/^(EHLO|AUTH|MAIL|RCPT|DATA|QUIT)/i.test(entry));
          socket.write(loginLines.length >= 2 ? "235 2.7.0 authenticated\r\n" : "334 UGFzc3dvcmQ6\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>(resolvePromise => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake smtp failed to bind");
  return { server, port: address.port, received, data: () => dataBuffer };
}

function localConfig(port: number, overrides: Partial<SmtpConfig> = {}): SmtpConfig {
  return {
    host: "127.0.0.1", port, secure: false, requireTls: false, allowPlain: true,
    from: "medora@hospital.org", fromName: "MEDORA", heloName: "medora.local", timeoutMs: 5_000,
    ...overrides,
  };
}

const message = { to: "nurse@hospital.org", subject: "Password reset", text: "hello\r\n.world", html: "<p>hello</p>" };

describe("SMTP delivery against a local fake server", () => {
  let fake: FakeSmtp | undefined;
  afterEach(async () => {
    if (fake) await new Promise<void>(resolvePromise => fake!.server.close(() => resolvePromise()));
    fake = undefined;
  });

  it("delivers with AUTH PLAIN and dot-stuffs the body", async () => {
    fake = await startFakeSmtp({ authMechanisms: "PLAIN LOGIN" });
    await sendSmtpMail(localConfig(fake.port, { user: "medora@hospital.org", pass: "app-password" }), message);
    expect(fake.received.some(line => line.startsWith("AUTH PLAIN "))).toBe(true);
    expect(fake.received.some(line => line === "MAIL FROM:<medora@hospital.org>")).toBe(true);
    expect(fake.received.some(line => line === "RCPT TO:<nurse@hospital.org>")).toBe(true);
    // Base64 body means the raw ".world" line never appears unstuffed.
    expect(fake.data()).toContain("Content-Type: multipart/alternative");
    expect(fake.data()).toContain(Buffer.from(message.text, "utf8").toString("base64"));
  });

  it("falls back to AUTH LOGIN when PLAIN is not offered", async () => {
    fake = await startFakeSmtp({ authMechanisms: "LOGIN" });
    await sendSmtpMail(localConfig(fake.port, { user: "medora@hospital.org", pass: "app-password" }), message);
    expect(fake.received).toContain("AUTH LOGIN");
    expect(fake.received).toContain(Buffer.from("medora@hospital.org").toString("base64"));
    expect(fake.received).toContain(Buffer.from("app-password").toString("base64"));
  });

  it("refuses to send credentials or mail when TLS is required but STARTTLS is absent", async () => {
    fake = await startFakeSmtp({ authMechanisms: "PLAIN" });
    await expect(sendSmtpMail(
      localConfig(fake.port, { requireTls: true, allowPlain: false, user: "medora@hospital.org", pass: "app-password" }),
      message,
    )).rejects.toMatchObject({ name: "SmtpDeliveryError", stage: "tls-required" });
    expect(fake.received.some(line => line.startsWith("AUTH"))).toBe(false);
    expect(fake.received.some(line => line.startsWith("MAIL"))).toBe(false);
  });

  it("surfaces only stage + reply code on rejection (no recipient/secret leakage)", async () => {
    fake = await startFakeSmtp({ rejectRcpt: true });
    const error = await sendSmtpMail(localConfig(fake.port), message).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SmtpDeliveryError);
    expect((error as SmtpDeliveryError).stage).toBe("rcpt-to");
    expect((error as SmtpDeliveryError).replyCode).toBe(550);
    expect((error as Error).message).not.toContain("nurse@hospital.org");
  });
});
