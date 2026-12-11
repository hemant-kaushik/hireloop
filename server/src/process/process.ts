// Runs posts through: pre-filter → screen (Gemini → Groq, SCREEN_BATCH_SIZE posts per call, 045) → rules + score,
// then drafts an email with Claude for every post you accepted that has none (012; 025: only accepted posts).
// Started only by the user (Process button / POST /api/process). One run at a time; LLM_CONCURRENCY screening
// calls at once (028) and the LLM rate limiter paces them per provider. Every decision is logged to `events`.

import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { countryOf, type Country } from "../lib/country.js";
import { loadProfile, prefsFor, skillsFromProfile, type Preferences } from "../lib/profile.js";
import { LlmBudgetError } from "../llm/gateway.js";
import { type Extraction } from "./extract.js";
import { batches, screenPosts, type ScreenResult } from "./screen.js";
import { ClaudeUnavailableError } from "../skills/claude.js";
import { EXTRACT_VERSION, PER_ROLE_VERSION, rowToExtraction, type JobRow } from "./job-row.js";
import { prefilter } from "./prefilter.js";
import { createDraft, DraftError, EMAILABLE, pendingDraftIds, retireDrafts } from "../prepare/drafts.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { applyRules } from "./rules.js";

type PostRow = { id: number; author: string | null; text: string; raw_text: string; emails: string; status: string; posted_label: string | null; phones: string | null; source: string | null };

export type RunState = {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  total: number;
  done: number;
  counts: Record<string, number>;
  lastError: string | null;
  stoppedReason: string | null;
};

// One run at a time.
const state: RunState = { running: false, startedAt: null, finishedAt: null, total: 0, done: 0, counts: {}, lastError: null, stoppedReason: null };
export const runState = (): RunState => {
  return { ...state, counts: { ...state.counts } };
};

const q = {
  post: db.prepare("SELECT id, author, text, raw_text, emails, status, posted_label, phones, source FROM posts WHERE id = ?"),
  pending: db.prepare("SELECT id FROM posts WHERE status IN ('new', 'error') ORDER BY seen_at ASC, id ASC LIMIT ?"),
  processed: db.prepare(
    "SELECT id FROM posts WHERE status IN ('blocked','rejected_prefilter','not_job','filtered_out','matched','no_email','phone','contract') ORDER BY id",
  ),
  legacy: db.prepare(
    `SELECT p.id FROM jobs j JOIN posts p ON p.id = j.post_id
     WHERE j.extract_version < ${PER_ROLE_VERSION} AND p.status IN ('not_job','filtered_out','matched','no_email','phone','contract') ORDER BY p.id`,
  ),
  setStatus: db.prepare("UPDATE posts SET status = ?, reject_reason = ? WHERE id = ?"),
  setCountry: db.prepare("UPDATE posts SET country = ? WHERE id = ? AND country IS NOT ?"), // 041
  job: db.prepare("SELECT * FROM jobs WHERE post_id = ?"),
  upsertJob: db.prepare(`
    INSERT INTO jobs (post_id, is_job_post, is_job_seeker, company, emails, apply_url, summary, roles, apply_info, provider, model, extracted_at,
                      extract_version, other_titles, tech_stack, score, match_reasons, filter_reasons, role_results, best_role)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${EXTRACT_VERSION}, '[]', '[]', NULL, '[]', '[]', '[]', NULL)
    ON CONFLICT(post_id) DO UPDATE SET
      is_job_post = excluded.is_job_post, is_job_seeker = excluded.is_job_seeker, company = excluded.company,
      emails = excluded.emails, apply_url = excluded.apply_url, summary = excluded.summary, roles = excluded.roles, apply_info = excluded.apply_info,
      provider = excluded.provider, model = excluded.model, extracted_at = excluded.extracted_at,
      extract_version = excluded.extract_version`),
  // Rules output. The flat role columns hold the best role (or the first one if none fits).
  setScore: db.prepare(`
    UPDATE jobs SET score = ?, match_reasons = ?, filter_reasons = ?, role_results = ?, best_role = ?,
      title = ?, other_titles = ?, exp_min = ?, exp_max = ?, location = ?, work_mode = ?, employment_type = ?, tech_stack = ?
    WHERE post_id = ?`), // apply_url stays post-level; each role's own link is in roles
};

type Ctx = { prefs: Preferences; skills: string[] };

function loadCtx(): Ctx {
  const { preferences, profileMd } = loadProfile(); // throws a readable error if the profile isn't ready
  return { prefs: preferences, skills: skillsFromProfile(profileMd) };
}

const bodyOf = (p: PostRow) => p.text || p.raw_text;
const KEEPS_DRAFTS = ["matched", "phone", "contract", "error"];

function setStatus(id: number, status: string, reason: string | null, type: string, data: Record<string, unknown>) {
  q.setStatus.run(status, reason, id);
  logEvent(id, type, data);
  if (!KEEPS_DRAFTS.includes(status)) retireDrafts(id, status, reason); // unsent drafts leave To review (015); phone keeps them (022)
}

/** 041: the post's country, stored so the Posts page can show one country. */
function setCountry(post: PostRow): Country {
  const country = countryOf({ source: post.source, text: bodyOf(post) });
  q.setCountry.run(country, post.id, country);
  return country;
}

/** Stage 1. Returns true if the post continues to the LLM. */
function runPrefilter(post: PostRow, ctx: Ctx): boolean {
  const country = setCountry(post);
  const pre = prefilter({ author: post.author, text: bodyOf(post), posted_label: post.posted_label, source: post.source }, ctx.prefs, country);
  if (pre.pass) return true;
  setStatus(post.id, pre.status, pre.reason, pre.status === "blocked" ? "blocked" : "prefilter_reject", { rule: pre.rule, reason: pre.reason });
  return false;
}

/** Stage 3 on a stored extraction. Returns the final status. */
function runRules(post: PostRow, extraction: Extraction, ctx: Ctx): string {
  const emails = JSON.parse(post.emails) as string[];
  const phones = JSON.parse(post.phones ?? "[]") as string[];
  const country = countryOf({ source: post.source, text: bodyOf(post) });
  const out = applyRules({ text: bodyOf(post), extraction, prefs: prefsFor(ctx.prefs, country), skills: ctx.skills, emails, phones });
  const idx = out.best ?? 0;
  const main = extraction.roles[idx];
  const others = extraction.roles.filter((_, i) => i !== idx).map((r) => r.title).filter((t): t is string => !!t);
  q.setScore.run(
    out.score, JSON.stringify(out.matchReasons), JSON.stringify(out.filterReasons), JSON.stringify(out.roleResults), out.best,
    main?.title ?? null, JSON.stringify(others), main?.exp_min ?? null, main?.exp_max ?? null, main?.location ?? null,
    main?.work_mode ?? null, main?.employment_type ?? null, JSON.stringify(main?.tech_stack ?? []), post.id,
  );
  const reason = out.filterReasons.length ? out.filterReasons.join("; ") : null;
  setStatus(post.id, out.status, reason, out.status, {
    country,
    score: out.score,
    reasons: out.status === "filtered_out" || out.status === "not_job" ? out.filterReasons : out.matchReasons,
    ...(extraction.roles.length > 1 ? { roles: extraction.roles.length, fit: out.roleResults.filter((r) => r.fit).length } : {}),
  });
  return out.status;
}

/** Stage 2 result → `jobs` row → stage 3. Returns the final status. */
function applyScreen(post: PostRow, r: ScreenResult, ctx: Ctx): string {
  if (!r.ok) {
    setStatus(post.id, "error", r.error.slice(0, 500), "llm_error", { error: r.error.slice(0, 1000), unavailable: r.unavailable });
    state.lastError = r.error.slice(0, 500);
    return "error";
  }
  const e = r.data;
  q.upsertJob.run(
    post.id, e.is_job_post ? 1 : 0, e.is_job_seeker ? 1 : 0, e.company, post.emails, e.apply_url, e.summary, JSON.stringify(e.roles),
    JSON.stringify(e.apply), r.provider, r.model, Date.now(),
  );
  logEvent(post.id, "llm_extract", {
    provider: r.provider, model: r.model, is_job_post: e.is_job_post, roles: e.roles.length, title: e.roles[0]?.title ?? null,
  });
  return runRules(post, e, ctx);
}

/** Full pipeline for one post (a screening batch of one). Throws LlmBudgetError (the post stays as it was). */
export async function processPost(id: number, ctx: Ctx): Promise<string> {
  const post = q.post.get(id) as PostRow | undefined;
  if (!post) return "missing";
  if (!runPrefilter(post, ctx)) return (q.post.get(id) as PostRow).status;
  const r = (await screenPosts([{ id, text: bodyOf(post) }])).get(id)!;
  return applyScreen(post, r, ctx);
}

/**
 * 028: runs `fn` over `ids` with `n` workers sharing one queue. `fn` returns true to stop the whole pool
 * (e.g. the daily budget ran out); workers then finish their current item and take no new one.
 */
export async function runPool<T>(ids: T[], n: number, fn: (id: T) => Promise<boolean | void>): Promise<void> {
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < ids.length) {
      if ((await fn(ids[next++])) === true) stop = true;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, ids.length)) }, worker));
}

/** Posts extracted before per-role support (010); "Re-extract older posts" re-runs them. */
export const legacyCount = (): number => q.legacy.all().length;

/** Drafts for accepted posts without one (1 Claude run each, none for skipped addresses). Stops when Claude can't run (045). */
async function draftPending(): Promise<void> {
  const settings = checkEmailSettings();
  if (!settings.settings) {
    const n = pendingDraftIds().length;
    const note = `Drafts skipped for ${n} accepted post(s): profile/email.yaml is ${settings.state}${settings.reason ? ` (${settings.reason})` : ""}`;
    if (n) state.lastError = state.lastError ? `${state.lastError} · ${note}` : note;
    return;
  }
  const ids = pendingDraftIds();
  state.total += ids.length;
  await runPool(ids, config.claude.concurrency, async (id) => {
    if (state.stoppedReason) return true;
    try {
      await refreshForDraft(id); // 023: older extractions don't have the post's good-to-have skills / instructions
      const d = await createDraft(id);
      const key = d.status === "skipped" ? "draft_skipped" : "drafted";
      state.counts[key] = (state.counts[key] ?? 0) + 1;
    } catch (err) {
      if (err instanceof LlmBudgetError) {
        state.stoppedReason = err.message;
        return true;
      }
      if (err instanceof ClaudeUnavailableError) {
        state.stoppedReason = `Drafts wait: ${err.message}`; // the accepted posts keep waiting for a draft
        return true;
      }
      const msg = err instanceof Error ? err.message : String(err);
      state.counts.draft_error = (state.counts.draft_error ?? 0) + 1;
      state.lastError = `Draft for post #${id}: ${msg.slice(0, 400)}`;
      if (!(err instanceof DraftError)) logEvent(id, "draft_error", { error: msg.slice(0, 1000) });
    }
    state.done++;
  });
}

/**
 * Starts a background run over `new` + `error` posts (and, with reextractLegacy, posts extracted before 010),
 * then drafts emails for matched posts that have none. draftsOnly: just the drafting step.
 * Throws if the profile isn't ready.
 */
export function startProcessing(limit = 500, opts: { reextractLegacy?: boolean; draftsOnly?: boolean } = {}): RunState {
  if (state.running) return runState();
  const ctx = loadCtx();
  const pending = opts.draftsOnly ? [] : (q.pending.all(limit) as { id: number }[]).map((r) => r.id);
  const legacy = opts.reextractLegacy && !opts.draftsOnly ? (q.legacy.all() as { id: number }[]).map((r) => r.id) : [];
  const ids = [...new Set([...pending, ...legacy])].slice(0, limit);
  Object.assign(state, { running: true, startedAt: Date.now(), finishedAt: null, total: ids.length, done: 0, counts: {}, lastError: null, stoppedReason: null });

  void (async () => {
    try {
      const count = (status: string) => {
        state.counts[status] = (state.counts[status] ?? 0) + 1;
        state.done++;
      };
      // Stage 1 for every post first (free), so the screening calls get full batches (045).
      const toScreen: PostRow[] = [];
      for (const id of ids) {
        try {
          const post = q.post.get(id) as PostRow | undefined;
          if (!post) count("missing");
          else if (runPrefilter(post, ctx)) toScreen.push(post);
          else count((q.post.get(id) as PostRow).status);
        } catch (err) {
          state.lastError = err instanceof Error ? err.message : String(err);
          console.error("[process] post", id, err);
          state.done++;
        }
      }
      await runPool(batches(toScreen, config.llm.screenBatch), config.llm.concurrency, async (batch) => {
        let results: Map<number, ScreenResult>;
        try {
          results = await screenPosts(batch.map((p) => ({ id: p.id, text: bodyOf(p) })));
        } catch (err) {
          if (err instanceof LlmBudgetError) {
            state.stoppedReason = err.message;
            return true; // the batch's posts stay as they were
          }
          state.lastError = err instanceof Error ? err.message : String(err);
          console.error("[process] batch", batch.map((p) => p.id), err);
          state.done += batch.length;
          return;
        }
        for (const p of batch) {
          try {
            count(applyScreen(p, results.get(p.id)!, ctx));
          } catch (err) {
            state.lastError = err instanceof Error ? err.message : String(err);
            console.error("[process] post", p.id, err);
            state.done++;
          }
        }
      });
      if (!state.stoppedReason) await draftPending();
    } finally {
      state.running = false;
      state.finishedAt = Date.now();
      console.log(`[process] done ${state.done}/${state.total}`, state.counts, state.stoppedReason ?? "");
    }
  })();
  return runState();
}

/**
 * 023: a post extracted before the current extraction (no good-to-have skills, no how-to-apply instructions) is
 * re-read first (pre-filter → LLM → rules, 1 LLM call), so its draft can follow the post. No-op for fresh posts.
 * Throws DraftError if the post no longer gets an email (e.g. a new rule drops it; its unsent draft is then Rejected).
 */
export async function refreshForDraft(postId: number): Promise<void> {
  const j = q.job.get(postId) as JobRow | undefined;
  if (!j || j.extract_version >= EXTRACT_VERSION) return;
  logEvent(postId, "reextract_for_draft", { from_version: j.extract_version });
  const status = await processPost(postId, loadCtx());
  if (EMAILABLE.includes(status)) return;
  const why = (db.prepare("SELECT reject_reason FROM posts WHERE id = ?").get(postId) as { reject_reason: string | null } | undefined)?.reject_reason;
  throw new DraftError(
    status === "error" ? 502 : 409,
    status === "error"
      ? `Couldn't re-read the post for its instructions (LLM failed${why ? `: ${why}` : ""}). Try again later.`
      : `Re-read the post for its instructions: it's now ${status.replace(/_/g, " ")}${why ? ` (${why})` : ""}, so it gets no email. Its unsent draft moved to Rejected.`,
  );
}

/** Re-extract button: the whole pipeline on one post (pre-filter → LLM → rules). Throws LlmBudgetError / profile errors. */
export async function reprocessOne(id: number): Promise<string> {
  if (state.running) throw new Error("Wait for the current run to finish");
  return processPost(id, loadCtx());
}

/** Re-runs the pre-filter and rules on processed posts, without the LLM. Synchronous. */
export function reapplyRules(): { total: number; counts: Record<string, number> } {
  const ctx = loadCtx();
  const counts: Record<string, number> = {};
  const ids = (q.processed.all() as { id: number }[]).map((r) => r.id);
  db.exec("BEGIN");
  try {
    for (const id of ids) {
      const post = q.post.get(id) as PostRow;
      let status: string;
      if (!runPrefilter(post, ctx)) status = (q.post.get(id) as PostRow).status;
      else {
        const job = q.job.get(id) as JobRow | undefined;
        if (job) status = runRules(post, rowToExtraction(job), ctx);
        else {
          status = "new"; // passes the gate now but was never extracted: needs Process
          setStatus(id, "new", null, "reapply_reset", { reason: "passes pre-filter now; needs extraction" });
        }
      }
      counts[status] = (counts[status] ?? 0) + 1;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { total: ids.length, counts };
}

/** 041: posts stored before countries existed get theirs (runs at startup; after it, nothing is left). */
export function backfillCountries(): number {
  const rows = db.prepare("SELECT id, author, text, raw_text, emails, status, posted_label, phones, source FROM posts WHERE country IS NULL").all() as PostRow[];
  if (!rows.length) return 0;
  db.exec("BEGIN");
  try {
    for (const r of rows) setCountry(r);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return rows.length;
}

/**
 * 022: posts decided before the Phone tab existed. A matched / Apply-manually post with an HR phone becomes `phone`,
 * as the rules decide now (its email draft, if any, stays). Runs at startup; after it, nothing is left to move.
 */
export function movePhoneLeads(): number {
  const rows = db
    .prepare("SELECT id, status FROM posts WHERE status IN ('matched','no_email') AND phones IS NOT NULL AND phones != '[]'")
    .all() as { id: number; status: string }[];
  for (const r of rows) {
    q.setStatus.run("phone", null, r.id);
    logEvent(r.id, "phone_lead", { from: r.status, reason: "Has an HR phone number (022)" });
  }
  return rows.length;
}
