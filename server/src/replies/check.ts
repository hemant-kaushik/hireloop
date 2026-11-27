// "Check now" (014): finds replies, auto-replies and bounces to emails HireLoop sent, and stores a short snippet.
// Runs only when the owner clicks. No LLM: nothing from the inbox leaves this machine.
// Every check and every new reply is logged to `events`.

import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { perProfile } from "../profiles/index.js";
import { openInbox, type Inbox, type InboxMessage } from "./inbox.js";

const LOOKBACK_MS = 90 * 86_400_000;
const SNIPPET = 600;
export const OUTCOMES = ["interview", "rejected", "other", "bounced"] as const;

export type ReplyKind = "reply" | "auto" | "bounce";

type SentDraft = { id: number; post_id: number; to_email: string; message_id: string; sent_at: number; thread_id: string | null };

/** No LLM: sender address, headers and subject only. */
export function classify(m: Pick<InboxMessage, "from" | "subject" | "autoSubmitted">): ReplyKind {
  if (/^(mailer-daemon|postmaster)@/i.test(m.from) || /delivery status notification \(failure\)|undeliverable|mail delivery (failed|subsystem)|returned mail/i.test(m.subject)) {
    return "bounce";
  }
  if ((m.autoSubmitted && m.autoSubmitted.toLowerCase() !== "no") || /^\s*(automatic reply|auto[- ]?reply|out of (the )?office|ooo\b)/i.test(m.subject)) {
    return "auto";
  }
  return "reply";
}

/** The new part of a reply: quoted history ("On … wrote:", "> …", forwarded headers) cut, whitespace squeezed. */
export function snippetOf(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{5,200}wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^\s*From:\s.+@/i.test(line)) break;
    lines.push(line);
  }
  const t = lines.join("\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > SNIPPET ? `${t.slice(0, SNIPPET - 1)}…` : t;
}

const q = {
  sent: db.prepare(
    "SELECT id, post_id, to_email, message_id, sent_at, thread_id FROM drafts WHERE kind = 'email' AND status = 'sent' AND message_id IS NOT NULL AND message_id != '' AND sent_at >= ? ORDER BY sent_at ASC",
  ),
  one: db.prepare(
    "SELECT id, post_id, to_email, message_id, sent_at, thread_id FROM drafts WHERE id = ? AND status = 'sent' AND message_id IS NOT NULL",
  ),
  setThread: db.prepare("UPDATE drafts SET thread_id = ? WHERE id = ?"),
  insert: db.prepare(
    `INSERT INTO replies (draft_id, post_id, msg_key, from_email, from_name, subject, snippet, kind, received_at, matched_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(msg_key) DO NOTHING`),
  replied: db.prepare("UPDATE drafts SET replied_at = ?, updated_at = ? WHERE id = ? AND (replied_at IS NULL OR replied_at > ?)"),
  bounced: db.prepare("UPDATE drafts SET outcome = 'bounced', outcome_at = ?, updated_at = ? WHERE id = ? AND outcome IS NULL"),
  setState: db.prepare("INSERT INTO app_state (key, value) VALUES ('reply_check', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  getState: db.prepare("SELECT value FROM app_state WHERE key = 'reply_check'"),
};

export type CheckResult = {
  at: number;
  checked: number; // sent emails looked at
  found: { reply: number; auto: number; bounce: number }; // new this time
  ms: number;
  error: string | null;
};

export function lastCheck(): CheckResult | null {
  const row = q.getState.get() as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as CheckResult) : null;
}

type Store = (d: SentDraft, m: InboxMessage, by: "thread" | "address") => void;

/** Saves a message as a reply/auto/bounce of `d` (once: msg_key is unique) and updates the draft. */
function storeFor(result: { found: Record<ReplyKind, number> }): Store {
  const self = config.gmail.user.toLowerCase();
  return (d, m, by) => {
    if (!m.from || m.from === self || m.date < d.sent_at - 60_000) return;
    const kind = classify(m);
    const info = q.insert.run(d.id, d.post_id, m.key, m.from, m.fromName, m.subject.slice(0, 300), snippetOf(m.text), kind, m.date, by, Date.now());
    if (Number(info.changes) !== 1) return; // seen in an earlier check
    result.found[kind]++;
    if (kind === "reply") q.replied.run(m.date, Date.now(), d.id, m.date);
    if (kind === "bounce") q.bounced.run(Date.now(), Date.now(), d.id);
    logEvent(d.post_id, "reply_found", { draft: d.id, kind, from: m.from, matched_by: by });
  };
}

async function scanThread(inbox: Inbox, d: SentDraft, store: Store): Promise<void> {
  let tid = d.thread_id;
  if (!tid) {
    tid = await inbox.threadOf(d.message_id);
    if (tid) q.setThread.run(tid, d.id);
  }
  if (tid) for (const m of await inbox.thread(tid)) store(d, m, "thread");
}

/**
 * Reply guard before a follow-up (016): reads only this email's thread and messages from its HR address (read-only),
 * stores anything new like "Check now" does, and returns the reply/bounce date if there is one. Throws if Gmail fails.
 */
export async function scanOne(draftId: number): Promise<{ found: Record<ReplyKind, number> }> {
  const d = q.one.get(draftId) as SentDraft | undefined;
  const result = { found: { reply: 0, auto: 0, bounce: 0 } };
  if (!d) return result;
  const inbox = await openInbox();
  try {
    const store = storeFor(result);
    await scanThread(inbox, d, store);
    for (const m of await inbox.from(d.to_email.toLowerCase(), d.sent_at)) store(d, m, "address");
  } finally {
    await inbox.close();
  }
  logEvent(d.post_id, "reply_guard", { draft: d.id, ...result.found });
  return result;
}

// One check at a time per profile (030): each person's Gmail is checked separately.
const runningOf = perProfile(() => ({ on: false }));
export const checkRunning = () => runningOf().on;

export async function checkReplies(now = Date.now()): Promise<CheckResult> {
  const running = runningOf();
  if (running.on) throw Object.assign(new Error("A check is already running"), { status: 409 });
  running.on = true;
  const t0 = Date.now();
  const result: CheckResult = { at: now, checked: 0, found: { reply: 0, auto: 0, bounce: 0 }, ms: 0, error: null };
  try {
    const sent = q.sent.all(now - LOOKBACK_MS) as SentDraft[];
    result.checked = sent.length;
    if (!sent.length) return result;

    const inbox = await openInbox();
    try {
      const store = storeFor(result);
      // 1. Same Gmail thread as the email we sent (catches answers from any address).
      for (const d of sent) await scanThread(inbox, d, store);
      // 2. Messages from an address we emailed, in a new thread: credited to the latest email sent to it before the message.
      const byAddress = new Map<string, SentDraft[]>();
      for (const d of sent) byAddress.set(d.to_email.toLowerCase(), [...(byAddress.get(d.to_email.toLowerCase()) ?? []), d]);
      for (const [addr, list] of byAddress) {
        for (const m of await inbox.from(addr, list[0].sent_at)) {
          const d = [...list].reverse().find((x) => x.sent_at <= m.date + 60_000);
          if (d) store(d, m, "address");
        }
      }
    } finally {
      await inbox.close();
    }
    return result;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    result.ms = Date.now() - t0;
    q.setState.run(JSON.stringify(result));
    logEvent(null, "reply_check", { checked: result.checked, ...result.found, ms: result.ms, ...(result.error ? { error: result.error.slice(0, 300) } : {}) });
    running.on = false;
  }
}

/** The owner's tag for how it went. null clears it. */
export function setOutcome(draftId: number, outcome: unknown): { outcome: string | null } {
  const d = db.prepare("SELECT id, post_id, status FROM drafts WHERE id = ?").get(draftId) as { id: number; post_id: number; status: string } | undefined;
  if (!d) throw Object.assign(new Error("Draft not found"), { status: 404 });
  if (d.status !== "sent") throw Object.assign(new Error("Only sent emails have an outcome"), { status: 409 });
  if (outcome !== null && !(OUTCOMES as readonly unknown[]).includes(outcome)) {
    throw Object.assign(new Error(`outcome must be one of ${OUTCOMES.join(", ")} or null`), { status: 400 });
  }
  const now = Date.now();
  db.prepare("UPDATE drafts SET outcome = ?, outcome_at = ?, updated_at = ? WHERE id = ?").run(outcome as string | null, outcome ? now : null, now, draftId);
  logEvent(d.post_id, "outcome_set", { draft: draftId, outcome });
  return { outcome: outcome as string | null };
}
