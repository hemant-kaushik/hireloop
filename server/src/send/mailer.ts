// Gmail SMTP through Nodemailer (013). Tests swap in a fake transport; nothing here is called at import time.

import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { config } from "../config.js";

/** `html` (021): the same message with **bold** and links formatted; `text` is the plain-text part. */
export type OutMail = { from: string; to: string; subject: string; text: string; html?: string; inReplyTo?: string; references?: string; attachments?: { filename: string; path: string; contentType: string }[] };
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

// One transport per Gmail login. Keyed by a hash, so a changed password gets a new transport and the password itself
// isn't kept as a map key.
const cache = new Map<string, Transport>();
export function transport(): Transport {
  if (override) return override;
  const { user, appPassword } = config.gmail;
  const key = createHash("sha256").update(`${user}\n${appPassword}`).digest("hex");
  let t = cache.get(key);
  if (!t) {
    const smtp = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user, pass: appPassword },
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 30_000,
    });
    t = {
      async send(m) {
        const info = await smtp.sendMail({
          from: m.from, to: m.to, subject: m.subject, text: m.text,
          ...(m.html ? { html: m.html } : {}),
          ...(m.attachments ? { attachments: m.attachments } : {}), // 039
          ...(m.inReplyTo ? { inReplyTo: m.inReplyTo, references: m.references ?? m.inReplyTo } : {}), // 016: same Gmail thread
        });
        return { messageId: String(info.messageId ?? "") };
      },
    };
    cache.set(key, t);
  }
  return t;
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
