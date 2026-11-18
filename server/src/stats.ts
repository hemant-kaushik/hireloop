// Stats page (017): everything computed from the local DB on request. Read-only; nothing leaves the machine.

import { db } from "./db/index.js";
import { loadProfile } from "./lib/profile.js";
import { reasonCategory } from "./lib/reasons.js";
import { llmUsage } from "./llm/gateway.js";
import { dayKey, startOfDay, type SendWindow } from "./send/window.js";

const DAY = 86_400_000;
const MAX_DAILY = 90;

function windowOrDefault(): SendWindow {
  try {
    const s = loadProfile().preferences.send;
    return { days: s.days, hours: s.hours, timezone: s.timezone };
  } catch {
    return { days: ["mon", "tue", "wed", "thu", "fri"], hours: ["09:30", "18:30"], timezone: "Asia/Kolkata" };
  }
}

type PostRow = { id: number; status: string; reject_reason: string | null; seen_at: number; emails: string };
type DraftRow = {
  id: number; post_id: number; kind: string; status: string; resume: string | null; sent_at: number | null;
  replied_at: number | null; outcome: string | null; parent_id: number | null; created_at: number;
};

export type Stats = ReturnType<typeof buildStats>;

/** days: 7 | 30 | 90 | 0 (all time). `now` for tests. */
export function buildStats(days: number, now = Date.now()) {
  const win = windowOrDefault();
  const since = days > 0 ? startOfDay(win, now - (days - 1) * DAY) : 0;
  const inRange = (t: number | null) => t !== null && t >= since;

  const posts = db.prepare("SELECT id, status, reject_reason, seen_at, emails FROM posts WHERE status != 'duplicate'").all() as PostRow[];
  const drafts = db.prepare(
    "SELECT id, post_id, kind, status, resume, sent_at, replied_at, outcome, parent_id, created_at FROM drafts",
  ).all() as DraftRow[];

  // ---- funnel: posts captured in the range, followed through ("reached at least" this stage) ----
  const cohort = posts.filter((p) => inRange(p.seen_at));
  const emailsByPost = new Map<number, DraftRow[]>();
  for (const d of drafts) if (d.kind === "email") emailsByPost.set(d.post_id, [...(emailsByPost.get(d.post_id) ?? []), d]);
  const has = (p: PostRow, f: (d: DraftRow) => boolean) => (emailsByPost.get(p.id) ?? []).some(f);
  const count = (f: (p: PostRow) => boolean) => cohort.filter(f).length;
  const drafted = (p: PostRow) => has(p, (d) => d.status !== "skipped");
  const hasEmail = (p: PostRow) => p.status === "matched" || ((p.status === "phone" || p.status === "contract") && p.emails !== "[]") || drafted(p); // a drafted post was matched at the time
  const fit = (p: PostRow) => p.status === "no_email" || p.status === "phone" || p.status === "contract" || hasEmail(p);
  const job = (p: PostRow) => p.status === "filtered_out" || fit(p);
  const passed = (p: PostRow) => p.status === "not_job" || p.status === "error" || job(p);
  const funnel = [
    { id: "captured", label: "Captured", count: cohort.length },
    { id: "passed", label: "Passed the free pre-filter", count: count(passed) },
    { id: "job", label: "Job posts (LLM)", count: count(job) },
    { id: "fit", label: "Fit your rules", count: count(fit) },
    { id: "email", label: "Has an HR email", count: count(hasEmail) },
    { id: "drafted", label: "Email drafted", count: count(drafted) },
    { id: "sent", label: "Email sent", count: count((p) => has(p, (d) => d.status === "sent")) },
    { id: "replied", label: "Replied", count: count((p) => has(p, (d) => d.replied_at !== null)) },
    { id: "interview", label: "Interview", count: count((p) => has(p, (d) => d.outcome === "interview")) },
  ];
  const waiting = count((p) => p.status === "new");

  // ---- tiles: by when the email was sent ----
  const sentEmails = drafts.filter((d) => d.kind === "email" && d.status === "sent" && inRange(d.sent_at));
  const followups = drafts.filter((d) => d.kind === "followup" && d.status === "sent" && inRange(d.sent_at));
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const replied = sentEmails.filter((d) => d.replied_at !== null).length;
  const notes = db.prepare("SELECT created_at, applied_at, body FROM notes").all() as { created_at: number; applied_at: number | null; body: string }[];
  const tiles = {
    sent: sentEmails.length,
    replied,
    replyRate: sentEmails.length ? replied / sentEmails.length : null,
    interviews: sentEmails.filter((d) => d.outcome === "interview").length,
    rejected: sentEmails.filter((d) => d.outcome === "rejected").length,
    bounced: sentEmails.filter((d) => d.outcome === "bounced").length,
    testSent: drafts.filter((d) => d.status === "test_sent" && inRange(d.sent_at)).length,
    followupsSent: followups.length,
    repliedAfterFollowup: followups.filter((f) => {
      const p = f.parent_id ? byId.get(f.parent_id) : undefined;
      return !!p?.replied_at && p.replied_at > (f.sent_at ?? 0);
    }).length,
    queued: drafts.filter((d) => d.status === "approved").length,
    toReview: drafts.filter((d) => d.status === "drafted").length,
    notesWritten: notes.filter((n) => n.body && inRange(n.created_at)).length,
    applied: notes.filter((n) => inRange(n.applied_at)).length,
    waiting,
  };

  // ---- per day ----
  const n = days > 0 ? Math.min(days, MAX_DAILY) : MAX_DAILY;
  const dayList = Array.from({ length: n }, (_, i) => dayKey(win, now - (n - 1 - i) * DAY));
  const index = new Map(dayList.map((d, i) => [d, i]));
  const zeros = () => dayList.map(() => 0);
  const bump = (arr: number[], at: number | null, by = 1) => {
    if (at === null) return;
    const i = index.get(dayKey(win, at));
    if (i !== undefined) arr[i] += by;
  };
  const captured = zeros();
  for (const p of posts) bump(captured, p.seen_at);
  const sentDaily = { email: zeros(), followup: zeros() };
  for (const d of drafts) if (d.status === "sent") bump(d.kind === "followup" ? sentDaily.followup : sentDaily.email, d.sent_at);

  const firstDay = startOfDay(win, now - (n - 1) * DAY);
  const calls = db.prepare("SELECT at, provider, task, ok FROM llm_calls WHERE at >= ?").all(Math.min(firstDay, since || firstDay)) as {
    at: number; provider: string; task: string; ok: number;
  }[];
  const providers = [...new Set(calls.filter((c) => c.at >= firstDay).map((c) => c.provider))].sort();
  const llmDaily = Object.fromEntries(providers.map((p) => [p, zeros()]));
  const failedDaily = zeros();
  for (const c of calls) {
    if (c.at < firstDay) continue;
    bump(llmDaily[c.provider], c.at);
    if (!c.ok) bump(failedDaily, c.at);
  }

  // ---- per resume ----
  const resumes = new Map<string, { resume: string; sent: number; replied: number; interviews: number }>();
  for (const d of sentEmails) {
    const key = d.resume ?? "(none)";
    const r = resumes.get(key) ?? { resume: key, sent: 0, replied: 0, interviews: 0 };
    r.sent++;
    if (d.replied_at !== null) r.replied++;
    if (d.outcome === "interview") r.interviews++;
    resumes.set(key, r);
  }

  // ---- why posts were dropped (cohort) ----
  const jobReasons = new Map(
    (db.prepare("SELECT post_id, filter_reasons FROM jobs").all() as { post_id: number; filter_reasons: string }[]).map((j) => [
      j.post_id,
      JSON.parse(j.filter_reasons) as string[],
    ]),
  );
  const STATUS = { blocked: "Blocked author", rejected_prefilter: "Pre-filter", not_job: "Not a job (LLM)", filtered_out: "Your rules" } as Record<string, string>;
  const reasonCounts = new Map<string, { stage: string; reason: string; count: number }>();
  for (const p of cohort) {
    if (!STATUS[p.status] || !p.reject_reason) continue;
    let list = [p.reject_reason];
    if (p.status === "filtered_out") {
      const r = jobReasons.get(p.id) ?? [p.reject_reason];
      list = /^None of \d+ roles fit/.test(r[0] ?? "") ? [r[0]] : r;
    }
    for (const reason of new Set(list.map(reasonCategory))) {
      const key = `${p.status}|${reason}`;
      const e = reasonCounts.get(key) ?? { stage: STATUS[p.status], reason, count: 0 };
      e.count++;
      reasonCounts.set(key, e);
    }
  }

  // ---- LLM by task ----
  const tasks = new Map<string, { task: string; ok: number; failed: number }>();
  for (const c of calls) {
    if (c.at < since) continue;
    const t = tasks.get(c.task) ?? { task: c.task, ok: 0, failed: 0 };
    if (c.ok) t.ok++;
    else t.failed++;
    tasks.set(c.task, t);
  }

  return {
    range: { days, since: since || null, timezone: win.timezone },
    funnel,
    tiles,
    daily: {
      days: dayList,
      captured,
      sent: sentDaily,
      llm: llmDaily,
      llmFailed: failedDaily,
    },
    resumes: [...resumes.values()].sort((a, b) => b.sent - a.sent),
    reasons: [...reasonCounts.values()].sort((a, b) => b.count - a.count).slice(0, 12),
    llm: { byTask: [...tasks.values()].sort((a, b) => b.ok + b.failed - (a.ok + a.failed)), ...llmUsage() },
  };
}
