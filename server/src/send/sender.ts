// The send queue (013). Approved drafts go out one at a time from the owner's Gmail, only when:
// Gmail is set up, From = the profile.md email, not paused, inside the send window, under daily_cap,
// and a random gap_seconds after the last email. Dry run sends to the owner instead (status test_sent).
// A draft is marked `sending` before the SMTP call; one found `sending` at startup is never resent.
// Every send, failure and pause is logged to `events`.

import { toHtml, toPlainText } from "../lib/email-format.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { currentProfileId, envName, listProfileIds, perProfile, withProfile } from "../profiles/index.js";
import { contactFromProfile, loadProfile, type Preferences } from "../lib/profile.js";
import { followupStop, getDraft, recontactReason, type DraftRow } from "../pipeline/drafts.js";
import { createDueFollowups } from "../pipeline/followups.js";
import { scanOne } from "../replies/check.js";
import { classify, gmailConfigured, transport } from "./mailer.js";
import { isOpen, label, nextOpen, startOfDay, type SendWindow } from "./window.js";

const TICK_MS = 15_000;
const RETRY_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;

const q = {
  getState: db.prepare("SELECT value FROM app_state WHERE key = ?"),
  setState: db.prepare("INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  next: db.prepare(
    "SELECT * FROM drafts WHERE status = 'approved' AND (retry_at IS NULL OR retry_at <= ?) ORDER BY approved_at ASC, id ASC LIMIT 1",
  ),
  queued: db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status = 'approved'"),
  sentSince: db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status IN ('sent','test_sent') AND sent_at >= ?"),
  lastSent: db.prepare("SELECT MAX(sent_at) AS at FROM drafts WHERE sent_at IS NOT NULL"),
  claim: db.prepare("UPDATE drafts SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'approved'"),
  done: db.prepare("UPDATE drafts SET status = ?, sent_at = ?, message_id = ?, error = NULL, retry_at = NULL, updated_at = ? WHERE id = ?"),
  back: db.prepare("UPDATE drafts SET status = 'approved', attempts = ?, retry_at = ?, error = ?, updated_at = ? WHERE id = ?"),
  fail: db.prepare("UPDATE drafts SET status = 'failed', attempts = ?, error = ?, updated_at = ? WHERE id = ?"),
  skip: db.prepare("UPDATE drafts SET status = 'skipped', skip_reason = ?, approved_at = NULL, updated_at = ? WHERE id = ?"),
  contact: db.prepare(
    `INSERT INTO contacts (email, last_contacted_at, times_contacted) VALUES (?, ?, 1)
     ON CONFLICT(email) DO UPDATE SET last_contacted_at = excluded.last_contacted_at, times_contacted = times_contacted + 1`,
  ),
  stuck: db.prepare("SELECT id, post_id FROM drafts WHERE status = 'sending'"),
};

// Per profile (030): each person's queue has its own gap timer, busy flag and last error.
const memOf = perProfile(() => ({ busy: false, nextAllowedAt: 0, lastError: null as string | null }));
let timer: NodeJS.Timeout | null = null;

// ---------- pause (kept in the DB so it survives restarts) ----------

type Pause = { paused: boolean; reason: string | null; at: number | null };
export function pauseState(): Pause {
  const row = q.getState.get("send_paused") as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as Pause) : { paused: false, reason: null, at: null };
}
export function pauseSending(reason: string | null = null, by: "owner" | "sender" = "owner"): Pause {
  const p = { paused: true, reason, at: Date.now() };
  q.setState.run("send_paused", JSON.stringify(p));
  logEvent(null, "send_paused", { by, reason });
  return p;
}
export function resumeSending(): Pause {
  const p = { paused: false, reason: null, at: Date.now() };
  q.setState.run("send_paused", JSON.stringify(p));
  memOf().lastError = null;
  logEvent(null, "send_resumed", {});
  return p;
}

// ---------- status ----------

const windowOf = (p: Preferences): SendWindow => ({ days: p.send.days, hours: p.send.hours, timezone: p.send.timezone });

type Ctx = { prefs: Preferences; name: string | null; profileEmail: string | null; win: SendWindow };
function loadCtx(): Ctx {
  const { preferences, profileMd } = loadProfile();
  const c = contactFromProfile(profileMd);
  return { prefs: preferences, name: c.name, profileEmail: c.email, win: windowOf(preferences) };
}

/** Why nothing would be sent right now (first reason only), or null if the next approved draft can go. */
function blocker(ctx: Ctx | null, now: number, ctxError: string | null): string | null {
  if (!gmailConfigured()) return `Gmail isn't set up: add ${envName("GMAIL_USER")} and ${envName("GMAIL_APP_PASSWORD")} to server/.env, then restart npm run dev.`;
  if (!ctx) return `Profile not ready: ${ctxError}`;
  if (!ctx.profileEmail) return "profile.md has no Email in its Contact section.";
  if (config.gmail.user && ctx.profileEmail.toLowerCase() !== config.gmail.user.toLowerCase()) {
    return `${envName("GMAIL_USER")} (${config.gmail.user}) is not the Email in profile.md (${ctx.profileEmail}). They must match.`;
  }
  const pause = pauseState();
  if (pause.paused) return `Paused${pause.reason ? `: ${pause.reason}` : ""}.`;
  if (!isOpen(ctx.win, now)) {
    const at = nextOpen(ctx.win, now);
    return at ? `Outside send hours; opens ${label(ctx.win, at)}.` : "The send window never opens: check send.days and send.hours.";
  }
  const sent = (q.sentSince.get(startOfDay(ctx.win, now)) as { n: number }).n;
  if (sent >= ctx.prefs.send.daily_cap) return `Daily cap reached (${sent}/${ctx.prefs.send.daily_cap}); continues tomorrow.`;
  if (now < memOf().nextAllowedAt) return `Next email at ${label(ctx.win, memOf().nextAllowedAt)} (gap between emails).`;
  return null;
}

export function sendStatus(now = Date.now()) {
  let ctx: Ctx | null = null;
  let err: string | null = null;
  try {
    ctx = loadCtx();
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  const pause = pauseState();
  const queued = (q.queued.get() as { n: number }).n;
  const open = ctx ? isOpen(ctx.win, now) : false;
  const next = ctx ? nextOpen(ctx.win, now) : null;
  return {
    configured: gmailConfigured(),
    gmailUser: config.gmail.user || null,
    profileEmail: ctx?.profileEmail ?? null,
    fromOk: !!ctx?.profileEmail && !!config.gmail.user && ctx.profileEmail.toLowerCase() === config.gmail.user.toLowerCase(),
    paused: pause.paused,
    pausedReason: pause.reason,
    dryRun: ctx?.prefs.send.dry_run ?? true,
    window: ctx ? { ...ctx.win, open, nextOpenAt: next, nextOpenLabel: next ? label(ctx.win, next) : null } : null,
    sentToday: ctx ? (q.sentSince.get(startOfDay(ctx.win, now)) as { n: number }).n : 0,
    cap: ctx?.prefs.send.daily_cap ?? 0,
    queued,
    nextSendAt: memOf().nextAllowedAt > now ? memOf().nextAllowedAt : null,
    blocker: queued ? blocker(ctx, now, err) : null,
    lastError: memOf().lastError,
  };
}

// ---------- sending ----------

const fromHeader = (name: string | null) => (name ? `"${name.replace(/["\\\r\n]/g, "")}" <${config.gmail.user}>` : config.gmail.user);
const randomGap = ([lo, hi]: [number, number]) => (lo + Math.random() * (hi - lo)) * 1000;

/** One step of the queue: sends at most one email. Returns what happened (for tests and logs). */
export async function tick(now = Date.now()): Promise<string> {
  if (memOf().busy) return "busy";
  memOf().busy = true;
  try {
    let ctx: Ctx | null = null;
    let err: string | null = null;
    try {
      ctx = loadCtx();
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    const d = q.next.get(now) as DraftRow | undefined;
    if (!d) return "idle";
    const why = blocker(ctx, now, err);
    if (why || !ctx) return `blocked: ${why}`;

    const dry = ctx.prefs.send.dry_run;
    const skip = (why: string) => {
      q.skip.run(why, now, d.id);
      logEvent(d.post_id, "email_skipped", { draft: d.id, to: d.to_email, reason: why, kind: d.kind });
      return "skipped";
    };
    let parent: DraftRow | undefined;
    if (d.kind === "followup") {
      // Reply guard (016): read this email's thread right before the follow-up; never send it blind.
      if (followupStop(d)) return skip(followupStop(d)!);
      try {
        await scanOne(d.parent_id!);
      } catch (e) {
        const msg = `Couldn't check Gmail for a reply before this follow-up; will try again in 5 min (${e instanceof Error ? e.message : String(e)})`.slice(0, 500);
        q.back.run(d.attempts, now + RETRY_MS, msg, now, d.id);
        memOf().lastError = msg;
        logEvent(d.post_id, "followup_held", { draft: d.id, error: msg });
        return "held";
      }
      const stop = followupStop(d);
      if (stop) return skip(stop);
      parent = getDraft(d.parent_id!);
    } else if (!dry) {
      const again = recontactReason(d.to_email, ctx.prefs.send.recontact_after_days, d.id);
      if (again) return skip(again);
    }
    if (Number(q.claim.run(now, d.id).changes) !== 1) return "raced";

    const mail = {
      from: fromHeader(ctx.name),
      to: dry ? config.gmail.user : d.to_email,
      subject: dry ? `[DRY RUN → ${d.to_email}] ${d.subject}` : d.subject,
      text: toPlainText(d.body),
      html: toHtml(d.body), // 021: **bold** and links
      ...(parent?.message_id ? { inReplyTo: parent.message_id, references: parent.message_id } : {}),
    };
    try {
      const { messageId } = await transport().send(mail);
      const at = now; // the caller's clock (real time in production; fixed in tests)
      q.done.run(dry ? "test_sent" : "sent", at, messageId, at, d.id);
      if (!dry) q.contact.run(d.to_email.toLowerCase(), at);
      logEvent(d.post_id, dry ? "email_test_sent" : "email_sent", { draft: d.id, to: mail.to, hr: d.to_email, message_id: messageId });
      memOf().nextAllowedAt = at + randomGap(ctx.prefs.send.gap_seconds);
      memOf().lastError = null;
      return dry ? "test_sent" : "sent";
    } catch (e) {
      const se = classify(e);
      const attempts = d.attempts + 1;
      const at = now;
      memOf().lastError = se.message;
      if (se.kind === "auth" || se.kind === "quota") {
        q.back.run(d.attempts, null, se.message, at, d.id); // not the draft's fault: don't count the attempt
        pauseSending(se.message, "sender");
      } else if (se.kind === "temporary" && attempts < MAX_ATTEMPTS) {
        q.back.run(attempts, at + RETRY_MS, se.message, at, d.id);
      } else {
        q.fail.run(attempts, se.message, at, d.id);
      }
      logEvent(d.post_id, "email_failed", { draft: d.id, to: mail.to, kind: se.kind, attempts, error: se.message });
      return `failed: ${se.kind}`;
    }
  } finally {
    memOf().busy = false;
  }
}

/** Sends one email to yourself to check the Gmail setup. Not tied to a draft; not counted toward the cap. */
export async function sendTestEmail(): Promise<{ to: string; messageId: string }> {
  if (!gmailConfigured()) throw new Error(`Gmail isn't set up: add ${envName("GMAIL_USER")} and ${envName("GMAIL_APP_PASSWORD")} to server/.env, then restart.`);
  const ctx = loadCtx();
  try {
    const { messageId } = await transport().send({
      from: fromHeader(ctx.name),
      to: config.gmail.user,
      subject: "HireLoop test email",
      text: "This is a test from HireLoop. If you can read this, sending through Gmail works.\n\nNothing was sent to anyone else.",
    });
    logEvent(null, "email_test", { ok: true });
    return { to: config.gmail.user, messageId };
  } catch (e) {
    const se = classify(e);
    logEvent(null, "email_test", { ok: false, error: se.message });
    throw se;
  }
}

/** Drafts left `sending` by a crash are marked failed: never resent automatically (it may have gone out). */
export function recoverInterrupted(): number {
  const rows = q.stuck.all() as { id: number; post_id: number }[];
  for (const r of rows) {
    q.fail.run(1, "The server stopped while sending this email. Check your Gmail Sent folder before retrying.", Date.now(), r.id);
    logEvent(r.post_id, "email_failed", { draft: r.id, kind: "interrupted" });
  }
  return rows.length;
}

/** First time a profile's queue is seen: recover crashed sends and restore the gap after the last email. */
function initQueue(): void {
  recoverInterrupted();
  const last = (q.lastSent.get() as { at: number | null }).at;
  if (last) {
    try {
      memOf().nextAllowedAt = last + loadProfile().preferences.send.gap_seconds[0] * 1000;
    } catch {
      /* profile not ready: blocker() reports it */
    }
  }
}

/** Called once from index.ts. One timer walks every profile's queue (030); a profile added later joins on its next tick. */
export function startSender(): void {
  const seen = new Set<string>();
  const each = (fn: () => void) => {
    for (const id of listProfileIds()) {
      withProfile(id, () => {
        if (!seen.has(id)) {
          seen.add(id);
          initQueue();
        }
        fn();
      });
    }
  };
  each(() => {});
  if (timer) return;
  let lastFollowups = 0;
  timer = setInterval(() => {
    const followups = Date.now() - lastFollowups > 10 * 60_000;
    if (followups) lastFollowups = Date.now();
    each(() => {
      const who = listProfileIds().length > 1 ? `[send:${currentProfileId()}]` : "[send]";
      if (followups) {
        try {
          const n = createDueFollowups(); // 016: free, no LLM
          if (n) console.log(`${who} ${n} follow-up draft(s) ready to review`);
        } catch (e) {
          console.error(`${who} follow-ups`, e);
        }
      }
      tick().then(
        (r) => {
          if (r === "sent" || r === "test_sent" || r.startsWith("failed") || r === "skipped") console.log(`${who} ${r}`);
        },
        (e) => console.error(`${who} tick error`, e),
      );
    });
  }, TICK_MS);
  timer.unref();
}

/** For tests. */
export function resetSenderForTest(): void {
  memOf().nextAllowedAt = 0;
  memOf().lastError = null;
  memOf().busy = false;
}
