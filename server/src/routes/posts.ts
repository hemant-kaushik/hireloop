import { Router } from "express";
import { db } from "../db/index.js";
import { eventsForPost, logEvent } from "../lib/events.js";
import { LlmBudgetError } from "../llm/gateway.js";
import { DraftError } from "../pipeline/drafts.js";
import { editNote, markApplied, notesFor, writeNote, type NoteRow } from "../pipeline/notes.js";
import { reprocessOne } from "../pipeline/process.js";
import { LlmUnavailableError } from "../llm/gateway.js";

type PostRow = Record<string, unknown> & { emails: string; phones: string | null };

const COLUMNS = `id, urn, author, author_headline, author_url, text, url, emails, posted_label, page_url,
                 parse_quality, status, reject_reason, seen_at, job_url, source, phones`;

const toApi = (r: PostRow) => ({ ...r, emails: JSON.parse(r.emails) as string[], phones: JSON.parse(r.phones ?? "[]") as string[] });

type JobRow = Record<string, unknown> & { post_id: number };
const JSON_COLS = ["other_titles", "tech_stack", "emails", "match_reasons", "filter_reasons"];
const inList = (ids: number[]) => ids.map(() => "?").join(",");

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
    ...toApi(r), job: jobs.get(r.id as number) ?? null, flag: flags.get(r.id as number) ?? null, drafts: drafts.get(r.id as number) ?? [],
    note: noteApi(notes.get(r.id as number)),
  }));
};

export const postsRouter = Router();


/**
 * GET /api/posts?status=all|new|duplicate|…&q=text&flagged=1&sort=recent|score&limit=50&offset=0
 * status=phone (022) is the Phone tab: fitting posts with an HR phone number.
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
    req.query.sort === "score"
      ? "ORDER BY (SELECT score FROM jobs WHERE post_id = posts.id) DESC NULLS LAST, seen_at DESC, id DESC"
      : "ORDER BY seen_at DESC, id DESC";
  const rows = db.prepare(`SELECT ${COLUMNS} FROM posts ${whereSql} ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset) as PostRow[];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM posts ${whereSql}`).get(...params) as { total: number };
  const counts = Object.fromEntries(
    (db.prepare("SELECT status, COUNT(*) AS n FROM posts GROUP BY status").all() as { status: string; n: number }[]).map(
      (c) => [c.status, c.n],
    ),
  );

  const { flagged } = db.prepare("SELECT COUNT(*) AS flagged FROM flags").get() as { flagged: number };
  res.json({ ok: true, posts: withDetails(rows), total, limit, offset, counts, flagged });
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

const postStatus = (id: number) =>
  Number.isInteger(id) ? (db.prepare("SELECT status, reject_reason FROM posts WHERE id = ?").get(id) as { status: string; reject_reason: string | null } | undefined) : undefined;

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
