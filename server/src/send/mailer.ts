// Gmail SMTP through Nodemailer (013). Tests swap in a fake transport; nothing here is called at import time.

import nodemailer from "nodemailer";
import { config } from "../config.js";

/** `html` (021): the same message with **bold** and links formatted; `text` is the plain-text part. */
export type OutMail = { from: string; to: string; subject: string; text: string; html?: string; inReplyTo?: string; references?: string };
export type Transport = { send(m: OutMail): Promise<{ messageId: string }> };

export type SendErrorKind = "auth" | "quota" | "temporary" | "permanent";
export class SendError extends Error {
  constructor(readonly kind: SendErrorKind, message: string) {
    super(message);
  }
}

let override: Transport | null = null;
/** For tests. */
export function setTransportForTest(t: Transport | null): void {
  override = t;
}

export const gmailConfigured = (): boolean => !!override || (!!config.gmail.user && !!config.gmail.appPassword);

let cached: { key: string; t: Transport } | null = null;
export function transport(): Transport {
  if (override) return override;
  const key = `${config.gmail.user}:${config.gmail.appPassword.length}`;
  if (!cached || cached.key !== key) {
    const smtp = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: config.gmail.user, pass: config.gmail.appPassword },
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 30_000,
    });
    cached = {
      key,
      t: {
        async send(m) {
          const info = await smtp.sendMail({
            from: m.from, to: m.to, subject: m.subject, text: m.text,
            ...(m.html ? { html: m.html } : {}),
            ...(m.inReplyTo ? { inReplyTo: m.inReplyTo, references: m.references ?? m.inReplyTo } : {}), // 016: same Gmail thread
          });
          return { messageId: String(info.messageId ?? "") };
        },
      },
    };
  }
  return cached.t;
}

/** Nodemailer/SMTP error → what the sender should do about it. */
export function classify(err: unknown): SendError {
  if (err instanceof SendError) return err;
  const e = err as { code?: string; responseCode?: number; message?: string; response?: string };
  const msg = String(e?.response || e?.message || err).replace(/\s+/g, " ").slice(0, 300);
  if (e?.code === "EAUTH" || e?.responseCode === 535 || e?.responseCode === 534) {
    return new SendError("auth", `Gmail rejected the login: check GMAIL_USER and GMAIL_APP_PASSWORD in server/.env (${msg})`);
  }
  if (/5\.4\.5|sending limit|quota/i.test(msg)) return new SendError("quota", `Gmail's daily sending limit was reached (${msg})`);
  if (typeof e?.responseCode === "number" && e.responseCode >= 500) return new SendError("permanent", msg);
  return new SendError("temporary", msg); // network, timeouts, 4xx
}
