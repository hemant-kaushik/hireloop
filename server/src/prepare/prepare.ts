// The Prepare worker (038 + 039): for each queued job, ask Claude how to tailor the resume, check the claims, print a
// one-page PDF and store it. 045: Claude only (skills/claude.ts: shared limits, no fallback); while Claude can't run,
// jobs stay queued. Every run is logged to `events`.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askClaude, claudeBlocker, ClaudeUnavailableError, resetClaudeForTest } from "../skills/claude.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { logEvent } from "../lib/events.js";
import { renderOnePage } from "./resume/render.js";
import { loadResumeSource, sectionsOf, tailoringOn, type ResumeSource, type ResumeVariant } from "./resume/source.js";
import { dequeue, onEnqueue, queueRow, resumeFile, tailoredRow, type QueueRow } from "./resume/store.js";
import { applyChoices, baseChoices, buildResumePrompt, checkClaims, ChoicesSchema, RESUME_SYSTEM_PROMPT, type Choices, type TailorJob } from "./resume/tailor.js";
import { pickCombinedResume, pickResume, resumeNamed } from "./drafts.js";
import { rowToExtraction, type JobRow } from "../process/job-row.js";

export class PrepareError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type PostRow = { id: number; text: string; source: string | null; parse_quality: string };
const q = {
  post: db.prepare("SELECT id, text, source, parse_quality FROM posts WHERE id = ?"),
  job: db.prepare("SELECT * FROM jobs WHERE post_id = ?"),
  draft: db.prepare("SELECT resume FROM drafts WHERE post_id = ? AND role_index = ? AND kind = 'email'"),
  next: db.prepare("SELECT * FROM prepare_queue WHERE state = 'queued' ORDER BY updated_at ASC, id ASC LIMIT 1"),
  waiting: db.prepare(
    `UPDATE prepare_queue SET state = 'queued' WHERE state = 'waiting_jd'
       AND post_id IN (SELECT id FROM posts WHERE parse_quality != 'truncated')`,
  ),
  state: db.prepare("UPDATE prepare_queue SET state = ?, error = ?, updated_at = ? WHERE id = ? AND rev = ?"),
  recover: db.prepare("UPDATE prepare_queue SET state = 'queued' WHERE state = 'running'"),
  save: db.prepare(`
    INSERT INTO tailored_resumes (post_id, role_index, kind, variant, status, choices, changes, gaps, warnings, pdf_path, pages, provider, model, note, created_at)
    VALUES (?, ?, 'resume_en', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (post_id, role_index, kind) DO UPDATE SET variant = excluded.variant, status = excluded.status, choices = excluded.choices,
      changes = excluded.changes, gaps = excluded.gaps, warnings = excluded.warnings, pdf_path = excluded.pdf_path, pages = excluded.pages,
      provider = excluded.provider, model = excluded.model, note = excluded.note, created_at = excluded.created_at`),
  accept: db.prepare("UPDATE tailored_resumes SET status = 'ready' WHERE id = ?"),
};

/** A job-board job read from a search list: only a snippet until you open its page (033). */
const snippetOnly = (p: PostRow) => p.parse_quality === "truncated" && !!p.source && !["feed", "search", "profile", "other"].includes(p.source);

function jobFor(postId: number, role: number): { post: PostRow; job: TailorJob } {
  const post = q.post.get(postId) as PostRow | undefined;
  if (!post) throw new PrepareError(404, "Post not found");
  const row = q.job.get(postId) as JobRow | undefined;
  const ex = row ? rowToExtraction(row) : null;
  const r = ex?.roles[role];
  if (!ex || !r) throw new PrepareError(400, "This post has no extracted job");
  return {
    post,
    job: {
      title: r.title, company: r.company ?? ex.company, summary: ex.summary ?? null, tech_stack: r.tech_stack, nice_to_have: r.nice_to_have ?? [],
      exp_min: r.exp_min, exp_max: r.exp_max, text: post.text,
    },
  };
}

/** The variant named like the draft's resume (or the email.yaml resume the app would pick), else the best `match`. */
export function pickVariant(s: ResumeSource, postId: number, role: number, job: TailorJob): ResumeVariant {
  const as = (list: { name: string; match: string[] }[]) => list.map((x) => ({ ...x, link: "", relevant_experience: null, stack: null }));
  const variants = as(s.variants.map((v) => ({ name: v.name, match: v.match.map((m) => m.toLowerCase()) })));
  const draft = (q.draft.get(postId, role) as { resume: string | null } | undefined)?.resume;
  const email = checkEmailSettings().settings?.resumes;
  const wanted = draft ?? (email && (pickCombinedResume(email, job) ?? pickResume(email, job)).name);
  const chosen = resumeNamed(variants, wanted) ?? pickCombinedResume(variants, job) ?? pickResume(variants, job);
  return s.variants.find((v) => v.name === chosen.name)!;
}

const fileName = (name: string) => `${name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "My"}_Resume.pdf`;

type Meta = { provider: string; model: string | null; note: string | null; trusted?: boolean };

/** Checks, prints and stores one resume. `trusted` (your base resume or your own edit) is ready even with warnings. */
async function build(postId: number, role: number, s: ResumeSource, v: ResumeVariant, job: TailorJob, choices: Choices, meta: Meta, stillWanted: () => boolean = () => true) {
  const applied = applyChoices(s, v, choices);
  const { pdf, pages, dropped, doc } = await renderOnePage(s, applied.doc);
  const warnings = [...applied.warnings, ...checkClaims(s, v, doc, job)];
  if (pages > 1) warnings.push(`The resume is ${pages} pages long: remove or shorten bullets.`);
  if (!stillWanted()) return;
  const changes = [...choices.changes, ...(dropped.length ? [`Left out to fit one page: ${dropped.join(", ")}.`] : [])];
  const rel = path.join(`${postId}-${role}`, `${Date.now()}`, fileName(s.name));
  mkdirSync(path.dirname(resumeFile(rel)), { recursive: true });
  writeFileSync(resumeFile(rel), pdf);
  const status = warnings.length && !meta.trusted ? "needs_review" : "ready";
  const stored: Choices = { ...choices, sections: sectionsOf(s).map((sec) => ({ id: sec.id, bullets: (doc.bullets[sec.id] ?? []).map((b) => ({ id: b.id, text: b.text === b.source ? null : b.text })) })) };
  q.save.run(postId, role, v.id, status, JSON.stringify(stored), JSON.stringify(changes), JSON.stringify(choices.gaps), JSON.stringify(warnings), rel, pages, meta.provider, meta.model, meta.note, Date.now());
  logEvent(postId, "resume_tailored", { role, variant: v.id, status, provider: meta.provider, warnings: warnings.length, pages });
}

// ---------- Claude ----------

export { claudeState } from "../skills/claude.js";

async function runOne(w: QueueRow): Promise<void> {
  const set = (state: QueueRow["state"], error: string | null = null) => q.state.run(state, error, Date.now(), w.id, w.rev);
  const current = () => queueRow(w.post_id, w.role_index)?.rev === w.rev;
  try {
    const { post, job } = jobFor(w.post_id, w.role_index);
    if (snippetOnly(post)) return void set("waiting_jd");
    const s = loadResumeSource();
    const v = pickVariant(s, w.post_id, w.role_index, job);
    const r = await askClaude({ job: "resume", postId: w.post_id, system: RESUME_SYSTEM_PROMPT, prompt: buildResumePrompt(s, v, job, w.note), schema: ChoicesSchema });
    if (!current()) return; // asked again, or you chose the base resume meanwhile
    await build(w.post_id, w.role_index, s, v, job, r.data, { provider: r.provider, model: r.model, note: w.note }, current);
    set("done");
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 600);
    if (err instanceof ClaudeUnavailableError) return void set("queued", msg); // waits; pump() starts it once Claude is back
    set("failed", msg);
    logEvent(w.post_id, "resume_failed", { role: w.role_index, error: msg });
  }
}

const running = new Set<Promise<void>>();

/** Starts as many queued jobs as the concurrency limit allows. */
export function pump(): void {
  if (!tailoringOn()) return;
  q.waiting.run();
  if (claudeBlocker()) return; // 045: no fallback, queued jobs wait
  while (running.size < config.claude.concurrency) {
    const w = q.next.get() as QueueRow | undefined;
    if (!w) return;
    q.state.run("running", null, Date.now(), w.id, w.rev);
    const p: Promise<void> = runOne(w).finally(() => {
      running.delete(p);
      if (auto) pump();
    });
    running.add(p);
  }
}

let auto = false;
let timer: NodeJS.Timeout | null = null;
/** Called once from index.ts. */
export function startPreparer(): void {
  q.recover.run(); // a run cut off by a restart starts again
  auto = true;
  const safe = () => {
    try {
      pump();
    } catch (e) {
      console.error("[prepare]", e);
    }
  };
  onEnqueue(() => setImmediate(safe));
  timer ??= setInterval(safe, 15_000);
  timer.unref();
  safe();
}

/** For tests: work until nothing is queued or running. */
export async function drainPrepare(): Promise<void> {
  for (;;) {
    pump();
    if (!running.size) return;
    await Promise.race(running);
  }
}
export const resetPrepareForTest = resetClaudeForTest;

// ---------- your actions (no model call) ----------

export async function useBaseResume(postId: number, role: number): Promise<void> {
  const s = loadResumeSource();
  const { job } = jobFor(postId, role);
  const v = pickVariant(s, postId, role, job);
  await build(postId, role, s, v, job, baseChoices(s, v), { provider: "base", model: null, note: null, trusted: true });
  dequeue(postId, role);
}

export async function editResume(postId: number, role: number, input: unknown): Promise<void> {
  const row = tailoredRow(postId, role);
  if (!row) throw new PrepareError(404, "No resume to edit yet");
  const old = JSON.parse(row.choices) as Choices;
  const parsed = ChoicesSchema.safeParse({ ...old, ...(input as object) });
  if (!parsed.success) throw new PrepareError(400, "Not a valid resume edit");
  const s = loadResumeSource();
  const v = s.variants.find((x) => x.id === row.variant);
  if (!v) throw new PrepareError(409, "That variant is no longer in resume.yaml: regenerate");
  const { job } = jobFor(postId, role);
  await build(postId, role, s, v, job, parsed.data, { provider: "you", model: null, note: null, trusted: true });
  dequeue(postId, role);
}

export function acceptResume(postId: number, role: number): void {
  const row = tailoredRow(postId, role);
  if (!row) throw new PrepareError(404, "No resume yet");
  if (row.pages > 1) throw new PrepareError(409, "It's longer than one page: edit or regenerate it.");
  q.accept.run(row.id);
  logEvent(postId, "resume_accepted", { role, warnings: JSON.parse(row.warnings) });
}

/** The base resume of a variant, for checking resume.yaml before you tick it. */
export async function previewVariant(variantId: string): Promise<{ pdf: Buffer; pages: number; dropped: string[] }> {
  const s = loadResumeSource();
  const v = s.variants.find((x) => x.id === variantId);
  if (!v) throw new PrepareError(404, "No such variant");
  return renderOnePage(s, applyChoices(s, v, baseChoices(s, v)).doc);
}

/** Everything the resume card needs for one role. */
export function resumeView(postId: number, role: number) {
  const w = queueRow(postId, role);
  const r = tailoredRow(postId, role);
  let edit: { summary: string; sections: { id: string; title: string; bullets: { id: string; text: string; on: boolean }[] }[] } | null = null;
  let variantName: string | null = r?.variant ?? null;
  if (r) {
    try {
      const s = loadResumeSource();
      const c = JSON.parse(r.choices) as Choices;
      variantName = s.variants.find((v) => v.id === r.variant)?.name ?? r.variant;
      edit = {
        summary: c.summary,
        sections: sectionsOf(s).map((sec) => {
          const picked = c.sections.find((x) => x.id === sec.id)?.bullets ?? [];
          const on = picked.flatMap((p) => {
            const b = sec.bullets.find((x) => x.id === p.id);
            return b ? [{ id: b.id, text: p.text ?? b.text, on: true }] : [];
          });
          const off = sec.bullets.filter((b) => !picked.some((p) => p.id === b.id)).map((b) => ({ id: b.id, text: b.text, on: false }));
          return { id: sec.id, title: sec.title, bullets: [...on, ...off] };
        }),
      };
    } catch {
      /* resume.yaml broke: the stored PDF is still viewable */
    }
  }
  return {
    queue: w && w.state !== "done" ? { state: w.state, error: w.error, note: w.note } : null,
    resume: r
      ? {
          variant: variantName, status: r.status, pages: r.pages, provider: r.provider, created_at: r.created_at, note: r.note,
          changes: JSON.parse(r.changes) as string[], gaps: JSON.parse(r.gaps) as string[], warnings: JSON.parse(r.warnings) as string[],
          file: path.basename(r.pdf_path), edit,
        }
      : null,
  };
}
