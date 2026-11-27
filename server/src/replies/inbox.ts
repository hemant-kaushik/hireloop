// Read-only access to the owner's Gmail over IMAP (014). Opens "All Mail" read-only and fetches only the
// messages it is asked for (one thread, or messages from one address). Nothing is marked read, moved or deleted.
// Tests replace it with a fake through setInboxForTest().

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { config } from "../config.js";
import { envName } from "../profiles/index.js";

export type InboxMessage = {
  key: string; // Message-ID (dedupe), or a uid-based fallback
  from: string; // lowercased address
  fromName: string | null;
  subject: string;
  date: number;
  autoSubmitted: string | null; // Auto-Submitted / X-Autoreply header value
  text: string; // plain text body (full; the caller keeps only a snippet)
};

export type Inbox = {
  /** Gmail thread id of the email we sent with this Message-ID, or null if not found. */
  threadOf(messageId: string): Promise<string | null>;
  /** Messages in that thread, our own included (the caller filters them out). */
  thread(threadId: string): Promise<InboxMessage[]>;
  /** Messages from this address on or after `since` (epoch ms). */
  from(address: string, since: number): Promise<InboxMessage[]>;
  close(): Promise<void>;
};

let factory: (() => Promise<Inbox>) | null = null;
/** For tests. */
export function setInboxForTest(f: (() => Promise<Inbox>) | null): void {
  factory = f;
}

const MAX_PER_SEARCH = 50;
const MAX_SOURCE = 200_000;

const stripId = (id: string) => id.trim().replace(/^<|>$/g, "");

/** Header lines as Buffer → lowercase name → value. */
function headerMap(buf: Buffer | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!buf) return out;
  for (const line of buf.toString("utf8").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

export async function openInbox(): Promise<Inbox> {
  if (factory) return factory();
  if (!config.gmail.user || !config.gmail.appPassword) {
    throw new Error(`Gmail isn't set up: add ${envName("GMAIL_USER")} and ${envName("GMAIL_APP_PASSWORD")} to server/.env, then restart.`);
  }
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: config.gmail.user, pass: config.gmail.appPassword },
    logger: false,
  });
  await client.connect();
  const boxes = await client.list();
  const all = boxes.find((b) => b.specialUse === "\\All")?.path ?? "[Gmail]/All Mail";
  const lock = await client.getMailboxLock(all, { readOnly: true });

  async function load(uids: number[]): Promise<InboxMessage[]> {
    if (!uids.length) return [];
    const range = uids.slice(-MAX_PER_SEARCH).join(",");
    const metas = await client.fetchAll(range, { envelope: true, headers: ["auto-submitted", "x-autoreply"] }, { uid: true });
    const out: InboxMessage[] = [];
    for (const m of metas) {
      const from = m.envelope?.from?.[0];
      const address = (from?.address ?? "").toLowerCase();
      const h = headerMap(m.headers);
      const base = {
        key: m.envelope?.messageId ? stripId(m.envelope.messageId) : `uid:${m.uid}`,
        from: address,
        fromName: from?.name || null,
        subject: m.envelope?.subject ?? "",
        date: m.envelope?.date ? new Date(m.envelope.date).getTime() : Date.now(),
        autoSubmitted: h["auto-submitted"] ?? (h["x-autoreply"] ? "auto-replied" : null),
        text: "",
      };
      // Our own messages are only needed for the thread id; don't download their bodies.
      if (address !== config.gmail.user.toLowerCase()) {
        const full = await client.fetchOne(String(m.uid), { source: { maxLength: MAX_SOURCE } }, { uid: true });
        if (full && full.source) {
          const parsed = await simpleParser(full.source);
          base.text = parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : "");
        }
      }
      out.push(base);
    }
    return out;
  }

  const search = async (q: Parameters<typeof client.search>[0]) => ((await client.search(q, { uid: true })) || []) as number[];

  return {
    async threadOf(messageId) {
      const uids = await search({ gmraw: `rfc822msgid:${stripId(messageId)}` });
      if (!uids.length) return null;
      const m = await client.fetchOne(String(uids[0]), { threadId: true }, { uid: true });
      return (m && m.threadId) || null;
    },
    async thread(threadId) {
      return load(await search({ threadId }));
    },
    async from(address, since) {
      return load(await search({ from: address, since: new Date(since - 86_400_000) })); // IMAP SINCE is day-granular
    },
    async close() {
      lock.release();
      await client.logout().catch(() => undefined);
    },
  };
}
