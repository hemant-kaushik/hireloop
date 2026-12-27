// The Prepare worker (038 + 039): for each queued job, ask Claude how to tailor the resume, check the claims, print a
// one-page PDF and store it. 045: Claude only (skills/claude.ts: shared limits, no fallback); while Claude can't run,
// jobs stay queued. Every run is logged to `events`.
// 049: a Japan job's row may also want the Japanese 履歴書 + 職務経歴書 (`ja_state`): one more Claude run in the same slot,
// after the English resume. 050: another job's row may want the English CV (`cv_state`), the same way.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askClaude, claudeBlocker, ClaudeUnavailableError, resetClaudeForTest } from "../skills/claude.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { logEvent } from "../lib/events.js";
import { renderOnePage } from "./resume/render.js";
import { loadResumeSource, sectionsOf, tailoringOn, type ResumeSource, type ResumeVariant } from "./resume/source.js";
import { addTicks, cvWanted, dequeue, dequeueCv, dequeueJa, isJapan, jaWanted, onEnqueue, queueRow, resumeFile, tailoredCvRow, tailoredJaRows, tailoredRow, type QueueRow } from "./resume/store.js";
import { checkCv, cvReady, experienceTextEn, loadCv, type CvSource } from "./resume/cv-source.js";
import { cvFileName, renderCv } from "./resume/cv-render.js";
import { applyCvChoices, baseCvChoices, buildCvPrompt, checkCvClaims, CV_SYSTEM_PROMPT, CvChoicesSchema, type CvChoices } from "./resume/cv-tailor.js";
import { checkResumeJa, experienceText, loadResumeJa, resumeJaReady, type JaSource } from "./resume/ja-source.js";
import { JA_KINDS, jaFileName, renderJa } from "./resume/ja-render.js";
import { applyJaChoices, baseJaChoices, buildJaPrompt, checkJaClaims, JaChoicesSchema, RESUME_JA_SYSTEM_PROMPT, type JaChoices } from "./resume/ja-tailor.js";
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
  // 049/050: a row is picked for its English resume, or for its Japanese documents / CV once the English one is settled.
  next: db.prepare(`SELECT * FROM prepare_queue WHERE state = 'queued' OR ((ja_state = 'queued' OR cv_state = 'queued') AND state IN ('done', 'failed'))
    ORDER BY updated_at ASC, id ASC LIMIT 1`),
  waiting: db.prepare(
    `UPDATE prepare_queue SET state = 'queued' WHERE state = 'waiting_jd'
       AND post_id IN (SELECT id FROM posts WHERE parse_quality != 'truncated')`,
  ),
  state: db.prepare("UPDATE prepare_queue SET state = ?, error = ?, updated_at = ? WHERE id = ? AND rev = ?"),
  recover: db.prepare("UPDATE prepare_queue SET state = CASE WHEN state = 'running' THEN 'queued' ELSE state END, ja_state = CASE WHEN ja_state = 'running' THEN 'queued' ELSE ja_state END, cv_state = CASE WHEN cv_state = 'running' THEN 'queued' ELSE cv_state END"),
  // Only while this run still owns it: Regenerate (back to queued) or Use base (NULL) meanwhile drops this run's result.
  jaState: db.prepare("UPDATE prepare_queue SET ja_state = ?, ja_error = ?, updated_at = ? WHERE id = ? AND ja_state = 'running'"),
  jaClaim: db.prepare("UPDATE prepare_queue SET ja_state = 'running', ja_error = NULL WHERE id = ? AND ja_state = 'queued'"),
  cvState: db.prepare("UPDATE prepare_queue SET cv_state = ?, cv_error = ?, updated_at = ? WHERE id = ? AND cv_state = 'running'"),
  cvClaim: db.prepare("UPDATE prepare_queue SET cv_state = 'running', cv_error = NULL WHERE id = ? AND cv_state = 'queued'"),
  saveCv: db.prepare(`
    INSERT INTO tailored_resumes (post_id, role_index, kind, variant, status, choices, changes, gaps, warnings, pdf_path, pages, provider, model, note, created_at)
    VALUES (?, ?, 'cv_en', 'cv', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (post_id, role_index, kind) DO UPDATE SET variant = excluded.variant, status = excluded.status, choices = excluded.choices,
      changes = excluded.changes, gaps = excluded.gaps, warnings = excluded.warnings, pdf_path = excluded.pdf_path, pages = excluded.pages,
      provider = excluded.provider, model = excluded.model, note = excluded.note, created_at = excluded.created_at`),
  saveJa: db.prepare(`
    INSERT INTO tailored_resumes (post_id, role_index, kind, variant, status, choices, changes, gaps, warnings, pdf_path, pages, provider, model, note, created_at)
    VALUES (?, ?, ?, 'ja', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (post_id, role_index, kind) DO UPDATE SET variant = excluded.variant, status = excluded.status, choices = excluded.choices,
      changes = excluded.changes, gaps = excluded.gaps, warnings = excluded.warnings, pdf_path = excluded.pdf_path, pages = excluded.pages,
      provider = excluded.provider, model = excluded.model, note = excluded.note, created_at = excluded.created_at`),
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

/** 049: checks, prints and stores both Japanese documents (two rows, same choices and status). */
async function buildJa(postId: number, role: number, s: JaSource, job: TailorJob, choices: JaChoices, meta: Meta, stillWanted: () => boolean = () => true) {
  const doc = applyJaChoices(s, choices);
  const warnings = checkJaClaims(s, doc, choices.company_line, job);
  const today = new Date();
  const printed = [];
  for (const kind of JA_KINDS) printed.push({ kind, ...(await renderJa(kind, s, doc, today)) }); // one Chrome at a time
  if (!stillWanted()) return;
  const dir = path.join(`${postId}-${role}`, `${Date.now()}`);
  mkdirSync(resumeFile(dir), { recursive: true });
  const status = warnings.length && !meta.trusted ? "needs_review" : "ready";
  const now = Date.now();
  for (const p of printed) {
    const rel = path.join(dir, jaFileName(p.kind, s));
    writeFileSync(resumeFile(rel), p.pdf);
    q.saveJa.run(postId, role, p.kind, status, JSON.stringify(choices), JSON.stringify(choices.changes), JSON.stringify(choices.gaps), JSON.stringify(warnings), rel, p.pages, meta.provider, meta.model, meta.note, now);
  }
  logEvent(postId, "resume_ja_tailored", { role, status, provider: meta.provider, warnings: warnings.length, pages: Object.fromEntries(printed.map((p) => [p.kind, p.pages])) });
}

/** 050: checks, prints and stores the English CV (any page count). */
async function buildCv(postId: number, role: number, s: CvSource, job: TailorJob, choices: CvChoices, meta: Meta, stillWanted: () => boolean = () => true) {
  const doc = applyCvChoices(s, choices);
  const warnings = checkCvClaims(s, doc, job);
  const dropped = choices.project_order.filter((id) => !doc.project_order.includes(id));
  const { pdf, pages } = await renderCv(s, doc);
  if (!stillWanted()) return;
  const rel = path.join(`${postId}-${role}`, `${Date.now()}`, cvFileName(s));
  mkdirSync(path.dirname(resumeFile(rel)), { recursive: true });
  writeFileSync(resumeFile(rel), pdf);
  const status = warnings.length && !meta.trusted ? "needs_review" : "ready";
  const changes = [...choices.changes, ...(dropped.length ? [`Ignored unknown project ids: ${dropped.join(", ")}.`] : [])];
  q.saveCv.run(postId, role, status, JSON.stringify(choices), JSON.stringify(changes), JSON.stringify(choices.gaps), JSON.stringify(warnings), rel, pages, meta.provider, meta.model, meta.note, Date.now());
  logEvent(postId, "cv_tailored", { role, status, provider: meta.provider, warnings: warnings.length, pages });
}

// ---------- Claude ----------

export { claudeState } from "../skills/claude.js";

/** The English resume. "wait" = it can't run now (snippet only, or Claude unavailable), and neither can the Japanese one. */
async function runEnglish(w: QueueRow): Promise<"done" | "wait"> {
  const set = (state: QueueRow["state"], error: string | null = null) => q.state.run(state, error, Date.now(), w.id, w.rev);
  const current = () => queueRow(w.post_id, w.role_index)?.rev === w.rev;
  try {
    const { post, job } = jobFor(w.post_id, w.role_index);
    if (snippetOnly(post)) return (set("waiting_jd"), "wait");
    const s = loadResumeSource();
    const v = pickVariant(s, w.post_id, w.role_index, job);
    const r = await askClaude({ job: "resume", postId: w.post_id, system: RESUME_SYSTEM_PROMPT, prompt: buildResumePrompt(s, v, job, w.note), schema: ChoicesSchema });
    if (!current()) return "done"; // asked again, or you chose the base resume meanwhile
    await build(w.post_id, w.role_index, s, v, job, r.data, { provider: r.provider, model: r.model, note: w.note }, current);
    set("done");
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 600);
    if (err instanceof ClaudeUnavailableError) return (set("queued", msg), "wait"); // waits; pump() starts it once Claude is back
    set("failed", msg);
    logEvent(w.post_id, "resume_failed", { role: w.role_index, error: msg });
  }
  return "done";
}

/** 049: the Japanese 履歴書 + 職務経歴書, one Claude run for both. Only while resume_ja.yaml is ready. */
async function runJapanese(w: QueueRow): Promise<void> {
  const setJa = (state: NonNullable<QueueRow["ja_state"]>, error: string | null = null) => q.jaState.run(state, error, Date.now(), w.id);
  const stillJa = () => queueRow(w.post_id, w.role_index)?.ja_state === "running";
  try {
    const { post, job } = jobFor(w.post_id, w.role_index);
    if (snippetOnly(post)) throw new Error("Only a snippet of this job was read: open its page first.");
    const st = checkResumeJa();
    if (!resumeJaReady(st)) throw new Error("profile/resume_ja.yaml isn't ready (Settings → Profile → Japanese resume).");
    const s = st.source!;
    const r = await askClaude({ job: "resume_ja", postId: w.post_id, system: RESUME_JA_SYSTEM_PROMPT, prompt: buildJaPrompt(s, job, w.ja_note), schema: JaChoicesSchema });
    if (!stillJa()) return; // asked again, or you chose the base version meanwhile
    await buildJa(w.post_id, w.role_index, s, job, r.data, { provider: r.provider, model: r.model, note: w.ja_note }, stillJa);
    setJa("done");
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 600);
    if (err instanceof ClaudeUnavailableError) return void setJa("queued", msg);
    setJa("failed", msg);
    logEvent(w.post_id, "resume_ja_failed", { role: w.role_index, error: msg });
  }
}

/** 050: the English CV, one Claude run. Only while cv.yaml is ready. */
async function runCv(w: QueueRow): Promise<void> {
  const setCv = (state: NonNullable<QueueRow["cv_state"]>, error: string | null = null) => q.cvState.run(state, error, Date.now(), w.id);
  const stillCv = () => queueRow(w.post_id, w.role_index)?.cv_state === "running";
  try {
    const { post, job } = jobFor(w.post_id, w.role_index);
    if (snippetOnly(post)) throw new Error("Only a snippet of this job was read: open its page first.");
    const st = checkCv();
    if (!cvReady(st)) throw new Error("profile/cv.yaml isn't ready (Settings → Profile → English CV).");
    const s = st.source!;
    const r = await askClaude({ job: "cv", postId: w.post_id, system: CV_SYSTEM_PROMPT, prompt: buildCvPrompt(s, job, w.cv_note), schema: CvChoicesSchema });
    if (!stillCv()) return; // asked again, or you chose the base CV meanwhile
    await buildCv(w.post_id, w.role_index, s, job, r.data, { provider: r.provider, model: r.model, note: w.cv_note }, stillCv);
    setCv("done");
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 600);
    if (err instanceof ClaudeUnavailableError) return void setCv("queued", msg);
    setCv("failed", msg);
    logEvent(w.post_id, "cv_failed", { role: w.role_index, error: msg });
  }
}

async function runOne(w: QueueRow, en: boolean, ja: boolean, cv: boolean): Promise<void> {
  if (en && (await runEnglish(w)) === "wait") {
    // the others wait with the English one
    if (ja) q.jaState.run("queued", null, Date.now(), w.id);
    if (cv) q.cvState.run("queued", null, Date.now(), w.id);
    return;
  }
  if (ja) await runJapanese(w);
  if (cv) await runCv(w);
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
    const en = w.state === "queued";
    const ja = w.ja_state === "queued" && Number(q.jaClaim.run(w.id).changes) > 0;
    const cv = w.cv_state === "queued" && Number(q.cvClaim.run(w.id).changes) > 0;
    if (en) q.state.run("running", null, Date.now(), w.id, w.rev);
    const p: Promise<void> = runOne(w, en, ja, cv).finally(() => {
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

/** 049: the Japanese documents as the file has them (no Claude). */
export async function useBaseResumeJa(postId: number, role: number): Promise<void> {
  if (!resumeJaReady()) throw new PrepareError(409, "profile/resume_ja.yaml isn't ready: finish it and set `checked: true` (Settings → Profile).");
  const s = loadResumeJa();
  const { job } = jobFor(postId, role);
  await buildJa(postId, role, s, job, baseJaChoices(s), { provider: "base", model: null, note: null, trusted: true });
  addTicks(postId, role, ["rirekisho", "shokumu"]);
  dequeueJa(postId, role);
}

/** 050: the English CV as the file has it (no Claude). */
export async function useBaseCv(postId: number, role: number): Promise<void> {
  if (!cvReady()) throw new PrepareError(409, "profile/cv.yaml isn't ready: finish it and set `checked: true` (Settings → Profile).");
  const s = loadCv();
  const { job } = jobFor(postId, role);
  await buildCv(postId, role, s, job, baseCvChoices(s), { provider: "base", model: null, note: null, trusted: true });
  addTicks(postId, role, ["cv_en"]);
  dequeueCv(postId, role);
}

/** 050: Use it anyway, for the CV. */
export function acceptCv(postId: number, role: number): void {
  const row = tailoredCvRow(postId, role);
  if (!row) throw new PrepareError(404, "No English CV yet");
  q.accept.run(row.id);
  logEvent(postId, "cv_accepted", { role, warnings: JSON.parse(row.warnings) });
}

/** 049: Use it anyway, for both Japanese documents. */
export function acceptResumeJa(postId: number, role: number): void {
  const rows = tailoredJaRows(postId, role);
  if (!rows) throw new PrepareError(404, "No Japanese documents yet");
  for (const r of JA_KINDS) q.accept.run(rows[r].id);
  logEvent(postId, "resume_ja_accepted", { role, warnings: JSON.parse(rows.rirekisho.warnings) });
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

/** 049: everything the Japanese section of the resume card needs for one role. */
export function resumeJaView(postId: number, role: number) {
  const w = queueRow(postId, role);
  const rows = tailoredJaRows(postId, role);
  const c = rows ? (JSON.parse(rows.rirekisho.choices) as JaChoices) : null;
  // {{experience}} as the PDF prints it (約2年5か月), and in words for the English translation.
  const start = checkResumeJa().source?.career_start;
  const months = start ? Math.max(0, (new Date().getFullYear() - Number(start.slice(0, 4))) * 12 + new Date().getMonth() + 1 - Number(start.slice(5))) : null;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const enExp = months === null ? null : `about ${[Math.floor(months / 12) && plural(Math.floor(months / 12), "year"), months % 12 && plural(months % 12, "month")].filter(Boolean).join(" ") || "1 month"}`;
  const fill = <T,>(v: T, exp: string | null): T =>
    exp === null ? v : (JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" ? x.replace(/\{\{\s*experience\s*\}\}/g, exp) : x)) as T);
  const jaExp = start ? experienceText(start, new Date()) : null;
  return {
    japan: isJapan(postId),
    ready: resumeJaReady(), // resume_ja.yaml checked, finished, photo there
    wanted: jaWanted(postId, role), // attached to this job's email
    queue: w?.ja_state && w.ja_state !== "done" ? { state: w.ja_state, error: w.ja_error, note: w.ja_note } : null,
    docs:
      rows && c
        ? {
            status: rows.rirekisho.status === "ready" && rows.shokumu.status === "ready" ? "ready" : "needs_review",
            provider: rows.rirekisho.provider, created_at: rows.rirekisho.created_at, note: rows.rirekisho.note,
            pages: { rirekisho: rows.rirekisho.pages, shokumu: rows.shokumu.pages },
            files: { rirekisho: path.basename(rows.rirekisho.pdf_path), shokumu: path.basename(rows.shokumu.pdf_path) },
            changes: JSON.parse(rows.rirekisho.changes) as string[],
            gaps: JSON.parse(rows.rirekisho.gaps) as string[],
            warnings: JSON.parse(rows.rirekisho.warnings) as string[],
            texts: fill({ company_line: c.company_line, motivation: c.motivation, pr: c.pr, pr_highlights: c.pr_highlights, summary: c.summary, highlights: c.highlights, self_pr: c.self_pr }, jaExp),
            en: c.en ? fill(c.en, enExp) : null,
          }
        : null,
  };
}

/** 050: everything the English CV section of the card needs for one role. */
export function cvView(postId: number, role: number) {
  const w = queueRow(postId, role);
  const r = tailoredCvRow(postId, role);
  const c = r ? (JSON.parse(r.choices) as CvChoices) : null;
  const start = checkCv().source?.career_start;
  const exp = start ? experienceTextEn(start, new Date()) : null;
  const fill = (t: string) => (exp === null ? t : t.replace(/\{\{\s*experience\s*\}\}/g, exp));
  return {
    japan: isJapan(postId),
    ready: cvReady(), // cv.yaml checked and finished
    wanted: cvWanted(postId, role), // ticked: attached to this job's email
    queue: w?.cv_state && w.cv_state !== "done" ? { state: w.cv_state, error: w.cv_error, note: w.cv_note } : null,
    cv:
      r && c
        ? {
            status: r.status, pages: r.pages, provider: r.provider, created_at: r.created_at, note: r.note, file: path.basename(r.pdf_path),
            changes: JSON.parse(r.changes) as string[], gaps: JSON.parse(r.gaps) as string[], warnings: JSON.parse(r.warnings) as string[],
            texts: { summary: fill(c.summary), highlights: c.highlights.map(fill), project_order: c.project_order, self_pr: c.self_pr.map((x) => ({ title: fill(x.title), text: fill(x.text) })) },
          }
        : null,
  };
}
