import { Router } from "express";
import { db } from "../db/index.js";
import { eventsForPost, logEvent } from "../lib/events.js";
import { ClaudeRunError, ClaudeUnavailableError } from "../skills/claude.js";
import { LlmBudgetError } from "../llm/gateway.js";
import { salaryFrom } from "../lib/salary.js";
import { COUNTRIES, japanFacts, type Country } from "../lib/country.js";
import { tailoringOn } from "../prepare/resume/source.js";
import { dequeuePost, enqueueDocs, queueRow, tailoredRow } from "../prepare/resume/store.js";
import { createDraft, DraftError, EMAILABLE, EMAILABLE_SQL, rejectDraft, reopenDraft, setDecision, DRAFTABLE_SQL, type Decision } from "../prepare/drafts.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { editNote, markApplied, notesFor, writeNote, type NoteRow } from "../prepare/notes.js";
import { refreshForDraft, reprocessOne, runState } from "../process/process.js";
import { LlmUnavailableError } from "../llm/gateway.js";

type PostRow = Record<string, unknown> & { emails: string; phones: string | null };

const COLUMNS = `id, urn, author, author_headline, author_url, text, url, emails, posted_label, page_url,
                 parse_quality, status, reject_reason, seen_at, job_url, source, phones, decision, decided_at, country`;

const toApi = (r: PostRow) => ({ ...r, emails: JSON.parse(r.emails) as string[], phones: JSON.parse(r.phones ?? "[]") as string[] });

type JobRow = Record<string, unknown> & { post_id: number };
const JSON_COLS = ["other_titles", "tech_stack", "emails", "match_reasons", "filter_reasons"];
const inList = (ids: unknown[]) => ids.map(() => "?").join(",");

/**
 * Extracted job rows (Phase 2) for these posts, JSON columns parsed. `roles` is each extracted role merged with its
 * rules result (fit, score, reasons, emails). Pre-010 rows have no roles; the UI shows their flat fields.
 */
function jobsFor(ids: number[]): Map<number, Record<string, unknown>> {
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT * FROM jobs WHERE post_id IN (${inList(ids)})`).all(...ids) as JobRow[];
  return new Map(
    rows.map((j) => {
      const { role_results, ...rest } = j;
      const out: Record<string, unknown> = { ...rest, is_job_post: !!j.is_job_post, is_job_seeker: !!j.is_job_seeker };
      for (const c of JSON_COLS) out[c] = JSON.parse(j[c] as string);
      const results = JSON.parse(role_results as string) as Record<string, unknown>[];
      out.roles = (JSON.parse(j.roles as string) as Record<string, unknown>[]).map((r, i) => ({ ...r, ...(results[i] ?? {}) }));
      return [j.post_id, out];
    }),
  );
}

type FlagRow = { post_id: number; note: string; status: string; reason: string | null; created_at: number };
function flagsFor(ids: number[]): Map<number, Omit<FlagRow, "post_id">> {
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT * FROM flags WHERE post_id IN (${inList(ids)})`).all(...ids) as FlagRow[];
  return new Map(rows.map(({ post_id, ...f }) => [post_id, f]));
}

const noteApi = (n: NoteRow | undefined) =>
  n ? { body: n.body, resume: n.resume, warnings: JSON.parse(n.warnings) as string[], hint: n.hint, provider: n.provider, updated_at: n.updated_at, applied_at: n.applied_at } : null;

type DraftRef = { id: number; status: string; role_index: number; replied_at: number | null; outcome: string | null; kind: string };
function draftsFor(ids: number[]): Map<number, DraftRef[]> {
  const out = new Map<number, DraftRef[]>();
  if (!ids.length) return out;
  const rows = db.prepare(`SELECT post_id, id, status, role_index, replied_at, outcome, kind FROM drafts WHERE post_id IN (${inList(ids)}) ORDER BY id`).all(...ids) as (DraftRef & { post_id: number })[];
  for (const { post_id, ...d } of rows) out.set(post_id, [...(out.get(post_id) ?? []), d]);
  return out;
}

const withDetails = (rows: PostRow[]) => {
  const ids = rows.map((r) => r.id as number);
  const jobs = jobsFor(ids);
  const flags = flagsFor(ids);
  const drafts = draftsFor(ids);
  const notes = notesFor(ids);
  return rows.map((r) => ({
    ...toApi(r), job: jobs.get(r.id as number) ?? null,
    // 035: not for job lists, where a number could belong to another role
    salary: ((jobs.get(r.id as number)?.roles as unknown[] | undefined)?.length ?? 0) > 1 ? null : salaryFrom(String(r.text ?? "")), flag: flags.get(r.id as number) ?? null, drafts: drafts.get(r.id as number) ?? [],
    note: noteApi(notes.get(r.id as number)),
    japan: r.country === "japan" ? japanFacts(String(r.text ?? "")) : null, // 041: shown only, never filters
  }));
};

export const postsRouter = Router();


// 024: posts you're done with leave Matched / 📞 Phone / Apply manually for their own tabs (views, not statuses).
// 025: Matched / Phone / Contract list only posts you haven't decided on; Accepted / Rejected hold your decisions.
// The views split each status exactly once, so the "All" count stays the sum of the tabs.
/** An email for this post is queued, sent, or skipped because that address was already emailed recently. */
const EMAILED = `EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = posts.id AND d.kind = 'email' AND d.status IN ('approved', 'sending', 'sent', 'skipped'))`;
/** The Apply-manually note is marked applied. */
const APPLIED = "EXISTS (SELECT 1 FROM notes n WHERE n.post_id = posts.id AND n.applied_at IS NOT NULL)";
const OPEN = "status IN ('matched', 'phone', 'contract')";
/** 026: a Phone post with no email for its best role: nothing to draft, you call. Accepted → 📱 Mobile. */
const PHONE_ONLY = `(status = 'phone' AND NOT ${EMAILABLE_SQL("posts")})`;
/** 026: every dropped post, whatever the stage, is listed under Filtered out. */
const DROPPED = ["filtered_out", "rejected_prefilter", "blocked", "not_job"];
/** 046: Inbox → Matched filter chips (they can overlap: a post can have an email and a phone). */
const HAS_WHERE: Record<string, string> = {
  email: "(emails != '[]' AND status != 'no_email')",
  phone: "(phones IS NOT NULL AND phones != '[]')",
  apply: "status = 'no_email'",
};
/**
 * 031: views that OVERLAP the tabs above, so their counts go in `views`, not `counts` (which must add up to All).
 * to_approve = every job you can still approve (matched + phone + contract, undecided), best score first.
 */
const VIEW_WHERE: Record<string, string> = {
  // Apply-manually jobs too (most job-site / job-board jobs have no HR email)
  to_approve: `((${OPEN} AND NOT ${EMAILED}) OR (status = 'no_email' AND NOT ${APPLIED})) AND decision IS NULL`,
  // 046 Ready: approved jobs with no email to send (apply yourself, or call), until you mark them done…
  ready_manual: `decision = 'accepted' AND NOT ${APPLIED} AND (status = 'no_email' OR (${PHONE_ONLY} AND NOT ${EMAILED}))`,
  // …and the ones you marked done (applied or called).
  done_manual: `${APPLIED} AND status IN ('no_email', 'phone', 'matched', 'contract')`,
};
const TAB_WHERE: Record<string, string> = {
  matched: `status = 'matched' AND decision IS NULL AND NOT ${EMAILED}`,
  phone: `status = 'phone' AND decision IS NULL AND NOT ${EMAILED}`,
  contract: `status = 'contract' AND decision IS NULL AND NOT ${EMAILED}`,
  accepted: `${OPEN} AND decision = 'accepted' AND NOT ${EMAILED} AND NOT ${PHONE_ONLY}`,
  mobile: `${PHONE_ONLY} AND decision = 'accepted' AND NOT ${EMAILED}`,
  emailed: `${OPEN} AND ${EMAILED}`,
  rejected: `((${OPEN} AND NOT ${EMAILED}) OR (status = 'no_email' AND NOT ${APPLIED})) AND decision = 'rejected'`,
  no_email: `status = 'no_email' AND NOT ${APPLIED} AND decision IS NOT 'rejected'`,
  applied: `status = 'no_email' AND ${APPLIED}`,
  filtered_out: `status IN (${DROPPED.map((s) => `'${s}'`).join(", ")})`,
};
const LAST_EMAIL = "(SELECT MAX(COALESCE(d.sent_at, d.approved_at, d.updated_at)) FROM drafts d WHERE d.post_id = posts.id AND d.kind = 'email')";
const LAST_APPLIED = "(SELECT applied_at FROM notes n WHERE n.post_id = posts.id)";

/**
 * GET /api/posts?status=all|new|duplicate|…&q=text&flagged=1&sort=recent|score&limit=50&offset=0
 * status=phone (022) is the Phone tab: fitting posts with an HR phone number.
 * 024: matched / phone / no_email list only posts still to do; emailed / applied list the done ones.
 * status=all (default) means every post except duplicates. sort=score: best job score first.
 * 046: has=email|phone|apply narrows the list; has_counts gives each chip's count for the same status and country.
 */
postsRouter.get("/", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "all";
  const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  // 041: the All / Japan / India switch narrows every tab, and the counts with it.
  const country = (COUNTRIES as readonly string[]).includes(String(req.query.country)) ? (req.query.country as Country) : null;
  const inCountry = country ? ` AND country = '${country}'` : ""; // from a fixed list, never the raw query

  const where: string[] = [];
  const params: (string | number)[] = [];
  if (country) where.push(`country = '${country}'`);
  if (status === "all") where.push("status != 'duplicate'");
  else if (TAB_WHERE[status] ?? VIEW_WHERE[status]) where.push(TAB_WHERE[status] ?? VIEW_WHERE[status]);
  else {
    where.push("status = ?");
    params.push(status);
  }
  if (req.query.flagged === "1") where.push("id IN (SELECT post_id FROM flags)");
  const statusSql = [...where]; // before the chip and search: what the chip counts are counted over
  const statusParams = [...params];
  const has = typeof req.query.has === "string" && HAS_WHERE[req.query.has] ? req.query.has : null;
  if (has) where.push(HAS_WHERE[has]);
  if (search) {
    where.push("(text LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR author_headline LIKE ? ESCAPE '\\')");
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    params.push(like, like, like);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const order =
    status === "emailed" ? `ORDER BY ${LAST_EMAIL} DESC, id DESC`
    : status === "applied" || status === "done_manual" ? `ORDER BY ${LAST_APPLIED} DESC, id DESC`
    : status === "ready_manual" ? "ORDER BY decided_at ASC, id ASC"
    : status === "accepted" || status === "rejected" ? "ORDER BY decided_at DESC, id DESC"
    : req.query.sort === "score" || (status === "to_approve" && req.query.sort !== "recent") // 046: Inbox → New asks for recent
      ? "ORDER BY (SELECT score FROM jobs WHERE post_id = posts.id) DESC NULLS LAST, seen_at DESC, id DESC"
      : "ORDER BY seen_at DESC, id DESC";
  const rows = db.prepare(`SELECT ${COLUMNS} FROM posts ${whereSql} ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset) as PostRow[];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM posts ${whereSql}`).get(...params) as { total: number };
  const counts = Object.fromEntries(
    (db.prepare(`SELECT status, COUNT(*) AS n FROM posts WHERE 1${inCountry} GROUP BY status`).all() as { status: string; n: number }[]).map(
      (c) => [c.status, c.n],
    ),
  );
  for (const [tab, sql] of Object.entries(TAB_WHERE)) counts[tab] = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE (${sql})${inCountry}`).get() as { n: number }).n;
  for (const s of DROPPED) if (s !== "filtered_out") delete counts[s]; // counted in Filtered out (026)

  const { flagged } = db.prepare("SELECT COUNT(*) AS flagged FROM flags").get() as { flagged: number };
  const views = Object.fromEntries(Object.entries(VIEW_WHERE).map(([v, sql]) => [v, (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE (${sql})${inCountry}`).get() as { n: number }).n]));
  const country_counts = Object.fromEntries(
    COUNTRIES.map((c) => [c, (db.prepare("SELECT COUNT(*) AS n FROM posts WHERE country = ? AND status != 'duplicate'").get(c) as { n: number }).n]),
  );
  const has_counts = Object.fromEntries(
    Object.entries(HAS_WHERE).map(([k, sql]) => [k, (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE ${[...statusSql, sql].join(" AND ")}`).get(...statusParams) as { n: number }).n]),
  );
  res.json({ ok: true, posts: withDetails(rows), total, limit, offset, counts, views, flagged, country, country_counts, has_counts });
});

/** GET /api/posts/:id → the post with its full text and its event log. */
postsRouter.get("/:id", (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) ? (db.prepare(`SELECT ${COLUMNS}, raw_text, text_hash FROM posts WHERE id = ?`).get(id) as PostRow | undefined) : undefined;
  if (!row) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }
  res.json({ ok: true, post: withDetails([row])[0], events: eventsForPost(id) });
});

/** 025: why this post can't take this decision, or null. */
function cannotDecide(status: string, decision: Decision | null): string | null {
  // Apply-manually jobs can be accepted too (nothing is drafted for them)
  if (decision === "accepted" && ![...EMAILABLE, "no_email"].includes(status)) return `Only matched, phone, contract or Apply-manually posts can be accepted (this one is ${status.replace(/_/g, " ")})`;
  if (decision === "rejected" && ![...EMAILABLE, "no_email"].includes(status)) return `Nothing to reject: this post is ${status.replace(/_/g, " ")}`;
  return null;
}

/** Stores the decision; a rejection also moves the post's unsent emails to Rejected. Returns how many were moved. */
function applyDecision(id: number, decision: Decision | null, why: string): number {
  setDecision(id, decision, why);
  if (decision !== "rejected") return 0;
  dequeuePost(id); // 038
  const live = db.prepare("SELECT id FROM drafts WHERE post_id = ? AND kind = 'email' AND status IN ('drafted', 'approved', 'failed')").all(id) as { id: number }[];
  for (const d of live) rejectDraft(d.id);
  return live.length;
}

const postStatus = (id: number) =>
  Number.isInteger(id) ? (db.prepare("SELECT status, reject_reason FROM posts WHERE id = ?").get(id) as { status: string; reject_reason: string | null } | undefined) : undefined;

/**
 * POST /api/posts/:id/decision { decision: "accepted" | "rejected" | null } — 025.
 * accepted: drafts the email right away when the post has one (1 LLM call; 2 for a post read before 023). If drafting
 *   can't happen now, the post stays accepted and "Draft them" on Ready (046) picks it up.
 * rejected: its unsent emails (to review, queued, failed) are rejected too (Inbox → History). null: undecided again.
 */
postsRouter.post("/:id/decision", async (req, res) => {
  const id = Number(req.params.id);
  const p = postStatus(id);
  if (!p) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }
  const raw = (req.body as { decision?: unknown } | undefined)?.decision ?? null;
  if (raw !== null && raw !== "accepted" && raw !== "rejected") {
    res.status(400).json({ ok: false, error: "decision must be accepted, rejected or null" });
    return;
  }
  const decision = raw as Decision | null;
  const why = cannotDecide(p.status, decision);
  if (why) {
    res.status(400).json({ ok: false, error: why });
    return;
  }
  const rejectedDrafts = applyDecision(id, decision, "you");

  if (decision === "rejected") {
    res.json({ ok: true, decision, rejected_drafts: rejectedDrafts });
    return;
  }
  if (decision !== "accepted") {
    res.json({ ok: true, decision });
    return;
  }

  // 038: a job you apply to by hand has no draft, so its resume is queued here.
  if (p.status === "no_email" && tailoringOn()) {
    const job = db.prepare("SELECT best_role FROM jobs WHERE post_id = ?").get(id) as { best_role: number | null } | undefined;
    const role = job?.best_role ?? 0;
    if (job && !tailoredRow(id, role) && !queueRow(id, role)) enqueueDocs(id, role); // 050: every ticked document
  }

  // 046: rejected emails have no list of their own any more, so approving the job again brings its email back to To review.
  const rejected = db
    .prepare(`SELECT id FROM drafts WHERE post_id = ? AND kind = 'email' AND status = 'rejected'
              AND NOT EXISTS (SELECT 1 FROM drafts x WHERE x.post_id = ? AND x.kind = 'email' AND x.status <> 'rejected') ORDER BY id DESC LIMIT 1`)
    .get(id, id) as { id: number } | undefined;
  if (rejected) {
    const d = reopenDraft(rejected.id);
    res.json({ ok: true, decision, draft: { id: d.id, status: d.status }, note: "Approved: its email is back in Ready → To review." });
    return;
  }

  // Accepted: draft it now if it needs one.
  const needs = db.prepare(`SELECT 1 FROM posts p WHERE p.id = ? AND ${DRAFTABLE_SQL("p")} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id AND d.kind = 'email')`).get(id);
  if (!needs) {
    const note =
      p.status === "phone" ? "Approved: it's in Ready → To review under Apply yourself / Call. No email in this post, so call them."
      : p.status === "no_email" ? "Approved: it's in Ready → To review under Apply yourself / Call; apply through its link. For a snippet-only job, open its page to get the full description."
      : null;
    res.json({ ok: true, decision, draft: null, note });
    return;
  }
  const settings = checkEmailSettings();
  if (!settings.settings) {
    res.json({ ok: true, decision, draft: null, note: `Accepted. No draft yet: profile/email.yaml is ${settings.state}${settings.reason ? ` (${settings.reason})` : ""}.` });
    return;
  }
  if (runState().running) {
    res.json({ ok: true, decision, draft: null, note: "Approved. A run is in progress: use “Draft them” on Ready when it's done." });
    return;
  }
  try {
    await refreshForDraft(id); // 023: an older post is re-read first, so its draft follows the post
    const d = await createDraft(id);
    res.json({ ok: true, decision, draft: { id: d.id, status: d.status } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logEvent(id, "draft_error", { error: msg.slice(0, 1000), on: "accept" });
    res.json({ ok: true, decision, draft: null, note: `Accepted, but the draft failed: ${msg.slice(0, 300)}. Try “Draft them” on Ready later.` });
  }
});

/** POST /api/posts/:id/reextract — pre-filter → LLM → rules on this one post (1 LLM call). Waits for the result. */
postsRouter.post("/:id/reextract", async (req, res) => {
  const id = Number(req.params.id);
  const p = postStatus(id);
  if (!p) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }
  if (p.status === "duplicate") {
    res.status(400).json({ ok: false, error: "Duplicates are not processed" });
    return;
  }
  try {
    const status = await reprocessOne(id);
    res.json({ ok: true, status });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(/finish/.test(msg) ? 409 : err instanceof LlmBudgetError ? 429 : 400).json({ ok: false, error: msg });
  }
});

/** PUT /api/posts/:id/flag { note } — "this decision is wrong". Kept with the status/reason at the time. */
postsRouter.put("/:id/flag", (req, res) => {
  const id = Number(req.params.id);
  const p = postStatus(id);
  if (!p) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }
  const raw = (req.body as { note?: unknown } | undefined)?.note;
  const note = typeof raw === "string" ? raw.trim().slice(0, 1000) : "";
  db.prepare(
    `INSERT INTO flags (post_id, note, status, reason, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(post_id) DO UPDATE SET note = excluded.note, status = excluded.status, reason = excluded.reason, created_at = excluded.created_at`,
  ).run(id, note, p.status, p.reject_reason, Date.now());
  logEvent(id, "user_flag", { note, status: p.status, reason: p.reject_reason });
  res.json({ ok: true });
});

postsRouter.delete("/:id/flag", (req, res) => {
  const id = Number(req.params.id);
  const { changes } = db.prepare("DELETE FROM flags WHERE post_id = ?").run(id);
  if (changes) logEvent(id, "user_unflag", {});
  res.json({ ok: true, removed: Number(changes) });
});

// ---------- notes for Apply-manually posts (013) ----------

const noteFail = (res: import("express").Response, err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  const status = err instanceof DraftError ? err.status : err instanceof LlmBudgetError ? 429 : err instanceof LlmUnavailableError || err instanceof ClaudeRunError ? 502 : err instanceof ClaudeUnavailableError ? 503 : 400;
  res.status(status).json({ ok: false, error: msg });
};
const noteOf = (id: number) => noteApi(notesFor([id]).get(id));

/** POST /api/posts/:id/note { hint? } — write (or rewrite) the paste-in note for a no_email post. 1 LLM call. */
postsRouter.post("/:id/note", async (req, res) => {
  const hint = (req.body as { hint?: unknown } | undefined)?.hint;
  try {
    const id = Number(req.params.id);
    await writeNote(id, typeof hint === "string" ? hint : null);
    res.json({ ok: true, note: noteOf(id) });
  } catch (err) {
    noteFail(res, err);
  }
});

postsRouter.put("/:id/note", (req, res) => {
  try {
    const id = Number(req.params.id);
    editNote(id, (req.body as { body?: unknown } | undefined)?.body);
    res.json({ ok: true, note: noteOf(id) });
  } catch (err) {
    noteFail(res, err);
  }
});

/** POST /api/posts/:id/applied { applied: boolean } — you applied through the link (or undo). */
postsRouter.post("/:id/applied", (req, res) => {
  try {
    res.json({ ok: true, ...markApplied(Number(req.params.id), (req.body as { applied?: unknown } | undefined)?.applied !== false) });
  } catch (err) {
    noteFail(res, err);
  }
});
