// GET /api/today (019): everything the Today page and the side menu need, in one read-only call.

import { Router } from "express";
import { db } from "../db/index.js";
import { sendStatus } from "../send/sender.js";
import { DRAFTABLE_SQL } from "../pipeline/drafts.js";
import { buildStats } from "../stats.js";

export const todayRouter = Router();

const DAY = 86_400_000;
const n = (sql: string, ...p: (string | number)[]) => (db.prepare(sql).get(...p) as { n: number }).n;

type EventRow = { at: number; type: string; post_id: number | null; data: string | null };

/** Events worth showing to a person, as one short sentence each. Everything else (LLM calls, filters…) is left out. */
function sentence(e: EventRow, role: string | null): { text: string; tone: "ok" | "accent" | "warn" | "bad" | "muted" } | null {
  const d = (e.data ? JSON.parse(e.data) : {}) as Record<string, unknown>;
  const forRole = role ? ` (${role})` : "";
  switch (e.type) {
    case "reply_found":
      if (d.kind === "bounce") return { text: `An email bounced${forRole}: the address doesn't exist`, tone: "bad" };
      if (d.kind === "auto") return { text: `Auto-reply from ${d.from}${forRole}`, tone: "muted" };
      return { text: `${d.from} replied${forRole}`, tone: "ok" };
    case "email_sent":
      return { text: `Email sent to ${d.to}${forRole}`, tone: "accent" };
    case "email_test_sent":
      return { text: `Dry-run test sent to you for ${d.hr}${forRole}`, tone: "muted" };
    case "email_failed":
      return { text: `Sending failed${forRole}: ${String(d.error ?? d.kind ?? "").slice(0, 80)}`, tone: "bad" };
    case "email_skipped":
      return { text: `Skipped an email to ${d.to}: ${String(d.reason ?? "").slice(0, 80)}`, tone: "warn" };
    case "followup_drafted":
      return { text: `Follow-up drafted for ${d.to}${forRole} (no reply in 5 working days)`, tone: "accent" };
    case "outcome_set":
      return d.outcome ? { text: `You tagged ${role ?? "an email"} as ${d.outcome}`, tone: d.outcome === "interview" ? "ok" : "muted" } : null;
    case "user_applied":
      return { text: `You applied manually${forRole}`, tone: "ok" };
    case "send_paused":
      return { text: `Sending paused${d.reason ? `: ${String(d.reason).slice(0, 80)}` : ""}`, tone: "warn" };
    case "send_resumed":
      return { text: "Sending resumed", tone: "muted" };
    default:
      return null;
  }
}

const SHOWN = ["reply_found", "email_sent", "email_test_sent", "email_failed", "email_skipped", "followup_drafted", "outcome_set", "user_applied", "send_paused", "send_resumed"];

todayRouter.get("/", (_req, res) => {
  const now = Date.now();
  const roleOf = db.prepare("SELECT title FROM jobs WHERE post_id = ?");
  const events = db
    .prepare(`SELECT at, type, post_id, data FROM events WHERE type IN (${SHOWN.map(() => "?").join(",")}) ORDER BY id DESC LIMIT 40`)
    .all(...SHOWN) as EventRow[];
  const activity = [];
  for (const e of events) {
    const role = e.post_id ? ((roleOf.get(e.post_id) as { title: string | null } | undefined)?.title ?? null) : null;
    const s = sentence(e, role);
    if (s) activity.push({ at: e.at, ...s });
    if (activity.length >= 8) break;
  }

  const upNext = db
    .prepare(
      `SELECT d.id, d.kind, d.role_title, d.to_email, j.company, j.location, j.exp_min, j.exp_max, j.score
       FROM drafts d LEFT JOIN jobs j ON j.post_id = d.post_id
       WHERE d.status = 'drafted' ORDER BY (d.kind = 'followup') DESC, j.score DESC NULLS LAST, d.id ASC LIMIT 4`,
    )
    .all();

  const send = sendStatus(now);
  const week = buildStats(7, now);
  res.json({
    ok: true,
    counts: {
      newPosts: n("SELECT COUNT(*) AS n FROM posts WHERE status IN ('new','error')"),
      toReview: n("SELECT COUNT(*) AS n FROM drafts WHERE status = 'drafted'"),
      queued: n("SELECT COUNT(*) AS n FROM drafts WHERE status = 'approved'"),
      replies: n("SELECT COUNT(*) AS n FROM replies WHERE kind = 'reply' AND received_at >= ?", now - 7 * DAY),
      interviews: n("SELECT COUNT(*) AS n FROM drafts WHERE outcome = 'interview'"),
      needsDraft: n(`SELECT COUNT(*) AS n FROM posts p WHERE ${DRAFTABLE_SQL("p")} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)`),
      phoneLeads: n("SELECT COUNT(*) AS n FROM posts WHERE status = 'phone' AND decision IS NULL"), // 022
      // 025: Matched + Phone + Contract on Posts (not decided, not emailed)
      toDecide: n(`SELECT COUNT(*) AS n FROM posts p WHERE p.status IN ('matched', 'phone', 'contract') AND p.decision IS NULL
        AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id AND d.kind = 'email' AND d.status IN ('approved', 'sending', 'sent', 'skipped'))`),
    },
    funnel: week.funnel,
    // Guide page (020): has each end-to-end step really happened? All-time counts, no LLM.
    progress: {
      posts: n("SELECT COUNT(*) AS n FROM posts WHERE status != 'duplicate'"),
      processed: n("SELECT COUNT(*) AS n FROM posts WHERE status NOT IN ('new','duplicate')"),
      lastCapturedAt: (db.prepare("SELECT MAX(seen_at) AS at FROM posts").get() as { at: number | null }).at,
      drafts: n("SELECT COUNT(*) AS n FROM drafts WHERE kind = 'email' AND status != 'skipped'"),
      testSent: n("SELECT COUNT(*) AS n FROM drafts WHERE status = 'test_sent'"),
      sent: n("SELECT COUNT(*) AS n FROM drafts WHERE status = 'sent' AND kind = 'email'"),
      replies: n("SELECT COUNT(*) AS n FROM replies WHERE kind = 'reply'"),
      replyChecks: n("SELECT COUNT(*) AS n FROM events WHERE type = 'reply_check'"),
      outcomes: n("SELECT COUNT(*) AS n FROM drafts WHERE outcome IS NOT NULL AND outcome != 'bounced'"),
      followups: n("SELECT COUNT(*) AS n FROM drafts WHERE kind = 'followup'"),
      notes: n("SELECT COUNT(*) AS n FROM notes WHERE body != ''"),
      noEmail: n("SELECT COUNT(*) AS n FROM posts WHERE status = 'no_email'"),
    },
    upNext,
    activity,
    send: {
      configured: send.configured,
      dryRun: send.dryRun,
      paused: send.paused,
      open: send.window?.open ?? false,
      until: send.window ? send.window.hours[1] : null,
      nextOpen: send.window?.nextOpenLabel ?? null,
      queued: send.queued,
      blocker: send.blocker,
    },
  });
});
