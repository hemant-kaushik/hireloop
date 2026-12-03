import { Router } from "express";
import { db } from "../db/index.js";
import { eventsForPost, logEvent } from "../lib/events.js";
import { LlmBudgetError } from "../llm/gateway.js";
import { createDraft, DraftError, EMAILABLE, EMAILABLE_SQL, rejectDraft, setDecision, DRAFTABLE_SQL, type Decision } from "../pipeline/drafts.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { editNote, markApplied, notesFor, writeNote, type NoteRow } from "../pipeline/notes.js";
import { refreshForDraft, reprocessOne, runState, startProcessing } from "../pipeline/process.js";
import { currentProfileId, listProfileIds, profileExists, profileName, relProfileDir, withProfile } from "../profiles/index.js";
import { LlmUnavailableError } from "../llm/gateway.js";

type PostRow = Record<string, unknown> & { emails: string; phones: string | null };

const COLUMNS = `id, urn, author, author_headline, author_url, text, url, emails, posted_label, page_url,
                 parse_quality, status, reject_reason, seen_at, job_url, source, phones, decision, decided_at`;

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

/** 031: statuses that mean "this job fits that person" (Apply manually included: it fits, it just has no email). */
const FITS = new Set([...EMAILABLE, "no_email"]);

export type OtherFit = { profile: string; name: string; status: string | null; decision: string | null; fits: boolean };

/**
 * 031: how these posts did in every OTHER profile, matched by the post's key (a capture is stored under the same key
 * in each profile). status null = that profile doesn't have the post (e.g. captured before it existed).
 */
function fitsElsewhere(urns: string[]): Map<string, OtherFit[]> {
  const out = new Map<string, OtherFit[]>();
  const others = listProfileIds().filter((id) => id !== currentProfileId());
  if (!urns.length || !others.length) return out;
  for (const id of others) {
    const rows = withProfile(id, () =>
      db.prepare(`SELECT urn, status, decision FROM posts WHERE urn IN (${inList(urns)})`).all(...urns),
    ) as { urn: string; status: string; decision: string | null }[];
    const byUrn = new Map(rows.map((r) => [r.urn, r]));
    const name = profileName(id);
    for (const urn of urns) {
      const r = byUrn.get(urn);
      out.set(urn, [...(out.get(urn) ?? []), { profile: id, name, status: r?.status ?? null, decision: r?.decision ?? null, fits: !!r && FITS.has(r.status) }]);
    }
  }
  return out;
}

const withDetails = (rows: PostRow[]) => {
  const ids = rows.map((r) => r.id as number);
  const jobs = jobsFor(ids);
  const flags = flagsFor(ids);
  const drafts = draftsFor(ids);
  const notes = notesFor(ids);
  const others = fitsElsewhere(rows.map((r) => r.urn as string));
  return rows.map((r) => ({
    ...toApi(r), job: jobs.get(r.id as number) ?? null, flag: flags.get(r.id as number) ?? null, drafts: drafts.get(r.id as number) ?? [],
    note: noteApi(notes.get(r.id as number)), others: others.get(r.urn as string) ?? [],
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
/**
 * 031: views that OVERLAP the tabs above, so their counts go in `views`, not `counts` (which must add up to All).
 * to_approve = every job you can still approve (matched + phone + contract, undecided), best score first.
 */
const VIEW_WHERE: Record<string, string> = {
  // 034: Apply-manually jobs too (most job-site / job-board jobs have no HR email)
  to_approve: `((${OPEN} AND NOT ${EMAILED}) OR (status = 'no_email' AND NOT ${APPLIED})) AND decision IS NULL`,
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
 */
postsRouter.get("/", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "all";
  const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const where: string[] = [];
  const params: (string | number)[] = [];
  if (status === "all") where.push("status != 'duplicate'");
  else if (TAB_WHERE[status] ?? VIEW_WHERE[status]) where.push(TAB_WHERE[status] ?? VIEW_WHERE[status]);
  else {
    where.push("status = ?");
    params.push(status);
  }
  if (req.query.flagged === "1") where.push("id IN (SELECT post_id FROM flags)");
  if (search) {
    where.push("(text LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR author_headline LIKE ? ESCAPE '\\')");
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    params.push(like, like, like);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const order =
    status === "emailed" ? `ORDER BY ${LAST_EMAIL} DESC, id DESC`
    : status === "applied" ? `ORDER BY ${LAST_APPLIED} DESC, id DESC`
    : status === "accepted" || status === "rejected" ? "ORDER BY decided_at DESC, id DESC"
    : req.query.sort === "score" || status === "to_approve"
      ? "ORDER BY (SELECT score FROM jobs WHERE post_id = posts.id) DESC NULLS LAST, seen_at DESC, id DESC"
      : "ORDER BY seen_at DESC, id DESC";
  const rows = db.prepare(`SELECT ${COLUMNS} FROM posts ${whereSql} ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset) as PostRow[];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM posts ${whereSql}`).get(...params) as { total: number };
  const counts = Object.fromEntries(
    (db.prepare("SELECT status, COUNT(*) AS n FROM posts GROUP BY status").all() as { status: string; n: number }[]).map(
      (c) => [c.status, c.n],
    ),
  );
  for (const [tab, sql] of Object.entries(TAB_WHERE)) counts[tab] = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE ${sql}`).get() as { n: number }).n;
  for (const s of DROPPED) if (s !== "filtered_out") delete counts[s]; // counted in Filtered out (026)

  const { flagged } = db.prepare("SELECT COUNT(*) AS flagged FROM flags").get() as { flagged: number };
  const views = Object.fromEntries(Object.entries(VIEW_WHERE).map(([v, sql]) => [v, (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE ${sql}`).get() as { n: number }).n]));
  res.json({ ok: true, posts: withDetails(rows), total, limit, offset, counts, views, flagged });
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
  // 034: Apply-manually jobs can be accepted too (nothing is drafted for them; a job-site one gets its full JD read)
  if (decision === "accepted" && ![...EMAILABLE, "no_email"].includes(status)) return `Only matched, phone, contract or Apply-manually posts can be accepted (this one is ${status.replace(/_/g, " ")})`;
  if (decision === "rejected" && ![...EMAILABLE, "no_email"].includes(status)) return `Nothing to reject: this post is ${status.replace(/_/g, " ")}`;
  return null;
}

/** Stores the decision; a rejection also moves the post's unsent emails to Rejected. Returns how many were moved. */
function applyDecision(id: number, decision: Decision | null, why: string): number {
  setDecision(id, decision, why);
  if (decision !== "rejected") return 0;
  const live = db.prepare("SELECT id FROM drafts WHERE post_id = ? AND kind = 'email' AND status IN ('drafted', 'approved', 'failed')").all(id) as { id: number }[];
  for (const d of live) rejectDraft(d.id);
  return live.length;
}

/** Accepted posts still without an email draft, in the current profile. */
const awaitingDraft = (): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM posts p WHERE p.decision = 'accepted' AND ${DRAFTABLE_SQL("p")} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id AND d.kind = 'email')`).get() as { n: number }).n;

/** 031: after a bulk Accept, drafts are written by a background "drafts only" run (same as "Draft accepted posts"). */
function startDrafting(): { started: boolean; note: string | null } {
  const n = awaitingDraft();
  if (!n) return { started: false, note: null };
  const settings = checkEmailSettings();
  if (!settings.settings) return { started: false, note: `${n} accepted post(s) wait for a draft: ${relProfileDir()}/email.yaml is ${settings.state}.` };
  if (runState().running) return { started: false, note: `A run is in progress: use “Draft accepted posts” on Drafts when it's done (${n} waiting).` };
  try {
    startProcessing(500, { draftsOnly: true });
    return { started: true, note: `Drafting ${n} email(s) in the background: they appear on Drafts as they're written.` };
  } catch (err) {
    return { started: false, note: `${n} accepted post(s) wait for a draft: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export const MAX_BULK = 200;

type BulkResult = { profile: string; name: string; done: number; skipped: { id: number; reason: string }[]; drafting: boolean; note: string | null };

/**
 * POST /api/posts/decisions { ids: number[], decision: "accepted" | "rejected" | null, also_for?: string[] } — 031.
 * Applies one decision to many posts at once. Accept doesn't wait for the drafts: a background run writes them.
 * also_for: the same decision in other profiles, for the same posts (matched by key), only where that profile can
 * take it (Accept only where the job fits them) and hasn't decided yet. Each profile drafts in its own run.
 */
postsRouter.post("/decisions", (req, res) => {
  const body = (req.body ?? {}) as { ids?: unknown; decision?: unknown; also_for?: unknown };
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (!ids.length) return void res.status(400).json({ ok: false, error: "ids must be a list of post ids" });
  if (ids.length > MAX_BULK) return void res.status(413).json({ ok: false, error: `At most ${MAX_BULK} posts at once` });
  const raw = body.decision ?? null;
  if (raw !== null && raw !== "accepted" && raw !== "rejected") return void res.status(400).json({ ok: false, error: "decision must be accepted, rejected or null" });
  const decision = raw as Decision | null;
  const me = currentProfileId();
  const alsoFor = Array.isArray(body.also_for) ? [...new Set(body.also_for.map((x) => String(x).trim().toLowerCase()))].filter((x) => x !== me) : [];
  if (alsoFor.length && decision === null) return void res.status(400).json({ ok: false, error: "also_for works with accepted or rejected, not undo" });
  const unknown = alsoFor.filter((x) => !profileExists(x));
  if (unknown.length) return void res.status(404).json({ ok: false, error: `Unknown profile(s): ${unknown.join(", ")}` });

  // This profile: every listed post, each checked like a single decision.
  const mine: BulkResult = { profile: me, name: profileName(me), done: 0, skipped: [], drafting: false, note: null };
  const urns: string[] = [];
  db.exec("BEGIN");
  try {
    for (const id of ids) {
      const p = db.prepare("SELECT status, urn FROM posts WHERE id = ?").get(id) as { status: string; urn: string } | undefined;
      if (!p) {
        mine.skipped.push({ id, reason: "Post not found" });
        continue;
      }
      const why = cannotDecide(p.status, decision);
      if (why) {
        mine.skipped.push({ id, reason: why });
        continue;
      }
      applyDecision(id, decision, "you (bulk)");
      urns.push(p.urn);
      mine.done++;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (decision === "accepted") Object.assign(mine, (({ started, note }) => ({ drafting: started, note }))(startDrafting()));

  // Other profiles: the same posts by key, only where they can take it and are still undecided (never overrides theirs).
  const others: BulkResult[] = alsoFor.map((other) =>
    withProfile(other, () => {
      const r: BulkResult = { profile: other, name: profileName(other), done: 0, skipped: [], drafting: false, note: null };
      for (const urn of urns) {
        const p = db.prepare("SELECT id, status, decision FROM posts WHERE urn = ?").get(urn) as { id: number; status: string; decision: string | null } | undefined;
        if (!p) continue; // that profile never got this post
        if (p.decision !== null) {
          r.skipped.push({ id: p.id, reason: `already ${p.decision} there` });
          continue;
        }
        const why = cannotDecide(p.status, decision);
        if (why) {
          r.skipped.push({ id: p.id, reason: why });
          continue;
        }
        applyDecision(p.id, decision, `${me} (bulk, for both)`);
        r.done++;
      }
      if (decision === "accepted") Object.assign(r, (({ started, note }) => ({ drafting: started, note }))(startDrafting()));
      return r;
    }),
  );
  res.json({ ok: true, decision, results: [mine, ...others] });
});

const postStatus = (id: number) =>
  Number.isInteger(id) ? (db.prepare("SELECT status, reject_reason FROM posts WHERE id = ?").get(id) as { status: string; reject_reason: string | null } | undefined) : undefined;

/**
 * POST /api/posts/:id/decision { decision: "accepted" | "rejected" | null } — 025.
 * accepted: drafts the email right away when the post has one (1 LLM call; 2 for a post read before 023). If drafting
 *   can't happen now, the post stays accepted and "Draft N accepted posts" on Drafts picks it up.
 * rejected: its unsent emails (to review, queued, failed) move to Rejected on Drafts. null: undecided again.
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

  // Accepted: draft it now if it needs one.
  const needs = db.prepare(`SELECT 1 FROM posts p WHERE p.id = ? AND ${DRAFTABLE_SQL("p")} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id AND d.kind = 'email')`).get(id);
  if (!needs) {
    const note =
      p.status === "phone" ? "Moved to 📱 Mobile: no email in this post, so call them."
      : p.status === "no_email" ? "Accepted: apply through its link (Apply manually). A snippet-only Naukri / Indeed / Wellfound job gets its full JD read next time you're on that site."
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
    res.json({ ok: true, decision, draft: null, note: "Accepted. A run is in progress: use “Draft accepted posts” on Drafts when it's done." });
    return;
  }
  try {
    await refreshForDraft(id); // 023: an older post is re-read first, so its draft follows the post
    const d = await createDraft(id);
    res.json({ ok: true, decision, draft: { id: d.id, status: d.status } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logEvent(id, "draft_error", { error: msg.slice(0, 1000), on: "accept" });
    res.json({ ok: true, decision, draft: null, note: `Accepted, but the draft failed: ${msg.slice(0, 300)}. Try “Draft accepted posts” on Drafts later.` });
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
  const status = err instanceof DraftError ? err.status : err instanceof LlmBudgetError ? 429 : err instanceof LlmUnavailableError ? 502 : 400;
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
