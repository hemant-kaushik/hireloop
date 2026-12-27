// Prepare queue and tailored documents in the database (038 / 039 / 049 / 050). No LLM here: prepare.ts does the work.
// 050: each job (post + role) has ticks: which documents it attaches. Japan jobs: English resume, 履歴書, 職務経歴書;
// other jobs: English resume, English CV. Only ticked documents are queued, blocked on and attached.

import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { logEvent } from "../../lib/events.js";
import { cvReady } from "./cv-source.js";
import { resumeJaReady } from "./ja-source.js";
import type { JaKind } from "./ja-render.js";

type Pending = "queued" | "running" | "done" | "failed" | null;
export type QueueRow = {
  id: number; post_id: number; role_index: number; state: "waiting_jd" | "queued" | "running" | "done" | "failed";
  note: string | null; error: string | null; rev: number; created_at: number; updated_at: number;
  /** 049: the Japanese 履歴書 + 職務経歴書 (Japan jobs only). NULL = not wanted. */
  ja_state: Pending; ja_error: string | null; ja_note: string | null;
  /** 050: the English CV (other jobs only). NULL = not wanted. */
  cv_state: Pending; cv_error: string | null; cv_note: string | null;
};
export type TailoredRow = {
  id: number; post_id: number; role_index: number; kind: string; variant: string; status: "ready" | "needs_review";
  choices: string; changes: string; gaps: string; warnings: string; pdf_path: string; pages: number;
  provider: string | null; model: string | null; note: string | null; created_at: number;
};
export type Attachment = { path: string; filename: string };

/** 050: the documents a job can attach, in attachment order. */
export type DocKind = "rirekisho" | "shokumu" | "resume_en" | "cv_en";
export const DOC_ORDER: DocKind[] = ["rirekisho", "shokumu", "resume_en", "cv_en"];
export const DOC_TITLES: Record<DocKind, string> = { rirekisho: "履歴書", shokumu: "職務経歴書", resume_en: "English resume", cv_en: "English CV" };

export class TicksError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const settled = (c: string) => `(${c} IS NULL OR ${c} IN ('done', 'failed'))`;
const q = {
  queue: db.prepare("SELECT * FROM prepare_queue WHERE post_id = ? AND role_index = ?"),
  put: db.prepare(`
    INSERT INTO prepare_queue (post_id, role_index, state, note, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?)
    ON CONFLICT (post_id, role_index) DO UPDATE SET state = 'queued', note = excluded.note, error = NULL, rev = rev + 1, updated_at = excluded.updated_at`),
  // 050: a row for the Japanese documents or the CV alone (the English resume isn't ticked, or is already made).
  putIdle: db.prepare(`INSERT INTO prepare_queue (post_id, role_index, state, created_at, updated_at) VALUES (?, ?, 'done', ?, ?)
    ON CONFLICT (post_id, role_index) DO NOTHING`),
  // A row whose Japanese documents or CV are still wanted is kept (English marked done) instead of deleted.
  drop: db.prepare(`DELETE FROM prepare_queue WHERE post_id = ? AND role_index = ? AND ${settled("ja_state")} AND ${settled("cv_state")}`),
  dropKeep: db.prepare("UPDATE prepare_queue SET state = 'done', error = NULL, rev = rev + 1 WHERE post_id = ? AND role_index = ?"),
  tidy: db.prepare(`DELETE FROM prepare_queue WHERE post_id = ? AND role_index = ? AND state = 'done' AND ${settled("ja_state")} AND ${settled("cv_state")}`),
  country: db.prepare("SELECT country FROM posts WHERE id = ?"),
  wantJa: db.prepare(`UPDATE prepare_queue SET ja_state = 'queued', ja_error = NULL, ja_note = ?, updated_at = ?
    WHERE post_id = ? AND role_index = ?`),
  jaNew: db.prepare(`UPDATE prepare_queue SET ja_state = 'queued', ja_error = NULL WHERE post_id = ? AND role_index = ? AND ja_state IS NULL
    AND NOT EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.post_id = prepare_queue.post_id AND t.role_index = prepare_queue.role_index AND t.kind = 'rirekisho')`),
  dropJa: db.prepare("UPDATE prepare_queue SET ja_state = NULL, ja_error = NULL, ja_note = NULL WHERE post_id = ? AND role_index = ?"),
  wantCv: db.prepare(`UPDATE prepare_queue SET cv_state = 'queued', cv_error = NULL, cv_note = ?, updated_at = ?
    WHERE post_id = ? AND role_index = ?`),
  cvNew: db.prepare(`UPDATE prepare_queue SET cv_state = 'queued', cv_error = NULL WHERE post_id = ? AND role_index = ? AND cv_state IS NULL
    AND NOT EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.post_id = prepare_queue.post_id AND t.role_index = prepare_queue.role_index AND t.kind = 'cv_en')`),
  dropCv: db.prepare("UPDATE prepare_queue SET cv_state = NULL, cv_error = NULL, cv_note = NULL WHERE post_id = ? AND role_index = ?"),
  jaRows: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind IN ('rirekisho', 'shokumu')"),
  dropPost: db.prepare("DELETE FROM prepare_queue WHERE post_id = ? AND state != 'done'"),
  resume: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind = 'resume_en'"),
  cv: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind = 'cv_en'"),
  choice: db.prepare("SELECT kinds FROM attach_choice WHERE post_id = ? AND role_index = ?"),
  putChoice: db.prepare(`INSERT INTO attach_choice (post_id, role_index, kinds, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (post_id, role_index) DO UPDATE SET kinds = excluded.kinds, updated_at = excluded.updated_at`),
};

export const queueRow = (postId: number, role: number) => q.queue.get(postId, role) as QueueRow | undefined;
export const tailoredRow = (postId: number, role: number) => q.resume.get(postId, role) as TailoredRow | undefined;
export const tailoredCvRow = (postId: number, role: number) => q.cv.get(postId, role) as TailoredRow | undefined;
export const resumeFile = (rel: string) => path.join(config.resumesDir, rel);

let listener: (() => void) | null = null;
type TicksListener = (postId: number, role: number, before: DocKind[], after: DocKind[]) => void;
let ticksListener: TicksListener | null = null;
/** 050: drafts.ts listens, so a draft's attachment sentence follows the ticks. */
export const onTicksChanged = (f: TicksListener | null) => void (ticksListener = f);
const same = (a: DocKind[], b: DocKind[]) => a.length === b.length && a.every((k, i) => k === b[i]);
/** The worker listens, so a new request starts at once. */
export const onEnqueue = (f: (() => void) | null) => void (listener = f);

/** 049: a Japan job gets the Japanese documents when resume_ja.yaml is ready (checked, finished, photo there). */
export const isJapan = (postId: number) => (q.country.get(postId) as { country: string | null } | undefined)?.country === "japan";
export const wantsJa = (postId: number) => isJapan(postId) && resumeJaReady();

// ---------- ticks (050) ----------

/** The documents a job type can attach: Japan → English resume + 履歴書 + 職務経歴書; others → English resume + CV. */
export const allowedKinds = (postId: number): DocKind[] => (isJapan(postId) ? ["rirekisho", "shokumu", "resume_en"] : ["resume_en", "cv_en"]);
/** Whether a document's source file is ready (resume.yaml is checked before anything is queued at all). */
export const sourceReady = (k: DocKind): boolean => (k === "rirekisho" || k === "shokumu" ? resumeJaReady() : k === "cv_en" ? cvReady() : true);
/** New jobs: every allowed document whose source is ready. */
export const defaultKinds = (postId: number): DocKind[] => allowedKinds(postId).filter(sourceReady);

const ordered = (postId: number, list: readonly string[]) => DOC_ORDER.filter((k) => allowedKinds(postId).includes(k) && list.includes(k));

/** A job prepared before 050 has no ticks: what 049 attached (English resume, plus the Japanese ones if they were wanted). */
function legacyKinds(postId: number, role: number): DocKind[] | null {
  const w = queueRow(postId, role);
  const ja = !!w?.ja_state || (q.jaRows.all(postId, role) as unknown[]).length > 0;
  if (!w && !tailoredRow(postId, role) && !ja) return null;
  return ordered(postId, ["resume_en", ...(ja ? ["rirekisho", "shokumu"] : []), ...(w?.cv_state || tailoredCvRow(postId, role) ? ["cv_en"] : [])]);
}

/** The ticked documents of a job, in attachment order. Never saved yet → the defaults. */
export function tickedKinds(postId: number, role: number): DocKind[] {
  const row = q.choice.get(postId, role) as { kinds: string } | undefined;
  if (row) {
    try {
      return ordered(postId, JSON.parse(row.kinds) as string[]);
    } catch {
      /* fall through to the defaults */
    }
  }
  return legacyKinds(postId, role) ?? defaultKinds(postId);
}

/** The ticks are saved the first time a job is queued, so a source file finished later doesn't change an old job. */
function freezeTicks(postId: number, role: number): DocKind[] {
  const kinds = tickedKinds(postId, role);
  if (!q.choice.get(postId, role)) q.putChoice.run(postId, role, JSON.stringify(kinds), Date.now());
  return kinds;
}

/** Your ticks from the card. Newly ticked documents that aren't made yet are queued (when `queue`). */
export function setTicks(postId: number, role: number, input: unknown, queue = true): DocKind[] {
  if (!Array.isArray(input) || !input.every((x) => typeof x === "string")) throw new TicksError(400, "kinds must be a list of document names");
  const allowed = allowedKinds(postId);
  const bad = input.filter((k) => !allowed.includes(k as DocKind));
  if (bad.length) throw new TicksError(400, `${isJapan(postId) ? "A Japan job" : "This job"} can't attach ${bad.join(", ")} (it can: ${allowed.join(", ")}).`);
  const kinds = ordered(postId, input);
  if (!kinds.length) throw new TicksError(400, "Tick at least one document.");
  const before = tickedKinds(postId, role);
  const notReady = kinds.filter((k) => !before.includes(k) && !sourceReady(k));
  if (notReady.length) throw new TicksError(409, `${notReady.map((k) => DOC_TITLES[k]).join(" and ")}: the source file isn't ready (Settings → Profile).`);
  q.putChoice.run(postId, role, JSON.stringify(kinds), Date.now());
  logEvent(postId, "attach_choice", { role, kinds, before });
  if (!same(before, kinds)) ticksListener?.(postId, role, before, kinds);
  if (queue) enqueueDocs(postId, role);
  return kinds;
}

/** Adds documents to the ticks (you made them by hand: Regenerate or Use base). */
export function addTicks(postId: number, role: number, add: DocKind[]): void {
  const kinds = tickedKinds(postId, role);
  const next = ordered(postId, [...kinds, ...add]);
  if (next.length !== kinds.length || !q.choice.get(postId, role)) q.putChoice.run(postId, role, JSON.stringify(next), Date.now());
  if (!same(kinds, next)) ticksListener?.(postId, role, kinds, next);
}

// ---------- queueing ----------

/**
 * 050: queue every ticked document of a job that isn't made or on its way yet: when a draft is written, a job you
 * apply to by hand is accepted, or you tick another document. The English resume, the Japanese pair (one run) and the
 * CV each have their own state in the same row.
 */
export function enqueueDocs(postId: number, role: number): void {
  const kinds = freezeTicks(postId, role);
  const now = Date.now();
  q.putIdle.run(postId, role, now, now);
  const w = queueRow(postId, role)!;
  let queued = false;
  if (kinds.includes("resume_en") && !tailoredRow(postId, role) && !["queued", "running", "waiting_jd"].includes(w.state)) {
    q.put.run(postId, role, null, now, now);
    logEvent(postId, "resume_queued", { role, note: null });
    queued = true;
  }
  if ((kinds.includes("rirekisho") || kinds.includes("shokumu")) && Number(q.jaNew.run(postId, role).changes)) {
    logEvent(postId, "resume_ja_queued", { role, note: null });
    queued = true;
  }
  if (kinds.includes("cv_en") && Number(q.cvNew.run(postId, role).changes)) {
    logEvent(postId, "cv_queued", { role, note: null });
    queued = true;
  }
  if (queued) listener?.();
  else q.tidy.run(postId, role);
}

/** (Re)make the English resume, e.g. Regenerate with a note. */
export function enqueue(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  q.put.run(postId, role, note, now, now);
  logEvent(postId, "resume_queued", { role, note });
  listener?.();
}

/** 049: (re)make only the Japanese documents, e.g. Regenerate with a note. */
export function enqueueJa(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  addTicks(postId, role, ["rirekisho", "shokumu"]);
  q.putIdle.run(postId, role, now, now);
  q.wantJa.run(note, now, postId, role);
  logEvent(postId, "resume_ja_queued", { role, note });
  listener?.();
}

/** 050: (re)make only the English CV, e.g. Regenerate with a note. */
export function enqueueCv(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  addTicks(postId, role, ["cv_en"]);
  q.putIdle.run(postId, role, now, now);
  q.wantCv.run(note, now, postId, role);
  logEvent(postId, "cv_queued", { role, note });
  listener?.();
}

/** The English resume is settled (base or your edit); the other documents' work, if any, carries on. */
export function dequeue(postId: number, role: number): void {
  if (!Number(q.drop.run(postId, role).changes)) q.dropKeep.run(postId, role);
}
/** The Japanese documents are settled (Use base): a running Japanese run's result is dropped. */
export function dequeueJa(postId: number, role: number): void {
  q.dropJa.run(postId, role);
  q.tidy.run(postId, role);
}
/** 050: the CV is settled (Use base): a running CV run's result is dropped. */
export function dequeueCv(postId: number, role: number): void {
  q.dropCv.run(postId, role);
  q.tidy.run(postId, role);
}
/** A rejected post: nothing more is prepared for it. */
export const dequeuePost = (postId: number) => void q.dropPost.run(postId);

// ---------- attaching ----------

/** 049: the Japanese pair is attached when ticked (Japan jobs only). */
export const jaWanted = (postId: number, role: number) => {
  const k = tickedKinds(postId, role);
  return k.includes("rirekisho") || k.includes("shokumu");
};
/** 050: the CV is attached when ticked (non-Japan jobs only). */
export const cvWanted = (postId: number, role: number) => tickedKinds(postId, role).includes("cv_en");

/** Why this job's ticked documents can't be attached now, or null when they can. */
export function resumeBlock(postId: number, role: number): string | null {
  const k = tickedKinds(postId, role);
  return (
    (k.includes("rirekisho") || k.includes("shokumu") ? jaBlock(postId, role) : null) ??
    (k.includes("resume_en") ? englishBlock(postId, role) : null) ??
    (k.includes("cv_en") ? cvBlock(postId, role) : null)
  );
}

function jaBlock(postId: number, role: number): string | null {
  const w = queueRow(postId, role);
  if (w?.ja_state === "queued" || w?.ja_state === "running") return "The Japanese 履歴書 and 職務経歴書 are still being prepared.";
  if (w?.ja_state === "failed") return `Preparing the Japanese 履歴書 and 職務経歴書 failed (${w.ja_error ?? "unknown error"}): regenerate them or use the base version.`;
  const ja = tailoredJaRows(postId, role);
  if (!ja) return "No Japanese 履歴書 and 職務経歴書 yet.";
  if (ja.rirekisho.status !== "ready" || ja.shokumu.status !== "ready") return "Check the Japanese documents' warnings first (Use it anyway, or Regenerate).";
  if (![ja.rirekisho, ja.shokumu].every((r) => existsSync(resumeFile(r.pdf_path)))) return "A Japanese PDF file is missing: regenerate them.";
  return null;
}

function englishBlock(postId: number, role: number): string | null {
  const w = queueRow(postId, role);
  if (w?.state === "queued" || w?.state === "running") return "The tailored resume is still being prepared.";
  if (w?.state === "waiting_jd") return "The resume waits for the full job description: open the job's page, or use the base resume.";
  const r = tailoredRow(postId, role);
  if (!r) return w?.state === "failed" ? `Preparing the resume failed (${w.error ?? "unknown error"}): try again or use the base resume.` : "No tailored resume yet.";
  if (r.status !== "ready") return "Check the resume's warnings first (Use it anyway, Edit, or Regenerate).";
  if (!existsSync(resumeFile(r.pdf_path))) return "The resume PDF file is missing: regenerate it.";
  return null;
}

function cvBlock(postId: number, role: number): string | null {
  const w = queueRow(postId, role);
  if (w?.cv_state === "queued" || w?.cv_state === "running") return "The English CV is still being prepared.";
  if (w?.cv_state === "failed") return `Preparing the English CV failed (${w.cv_error ?? "unknown error"}): regenerate it or use the base CV.`;
  const r = tailoredCvRow(postId, role);
  if (!r) return "No English CV yet.";
  if (r.status !== "ready") return "Check the CV's warnings first (Use it anyway, or Regenerate).";
  if (!existsSync(resumeFile(r.pdf_path))) return "The CV PDF file is missing: regenerate it.";
  return null;
}

/** 049: the two Japanese documents of a role, when both exist. */
export function tailoredJaRows(postId: number, role: number): Record<JaKind, TailoredRow> | null {
  const rows = q.jaRows.all(postId, role) as TailoredRow[];
  const rirekisho = rows.find((r) => r.kind === "rirekisho");
  const shokumu = rows.find((r) => r.kind === "shokumu");
  return rirekisho && shokumu ? { rirekisho, shokumu } : null;
}

/** The ticked documents to attach, in order: 履歴書, 職務経歴書, English resume, English CV. Null while blocked. */
export function readyAttachments(postId: number, role: number): Attachment[] | null {
  if (resumeBlock(postId, role)) return null;
  const file = (r: TailoredRow): Attachment => ({ path: r.pdf_path, filename: path.basename(r.pdf_path) });
  const ja = tailoredJaRows(postId, role);
  const row = (k: DocKind) => (k === "resume_en" ? tailoredRow(postId, role) : k === "cv_en" ? tailoredCvRow(postId, role) : ja?.[k]);
  return tickedKinds(postId, role).map((k) => file(row(k)!));
}

export function parseAttachments(json: string | null | undefined): Attachment[] {
  try {
    return json ? (JSON.parse(json) as Attachment[]) : [];
  } catch {
    return [];
  }
}
/** Frozen attachments of a draft, if every file is still there. */
export function attachmentsOnDisk(json: string | null | undefined): Attachment[] | null {
  const list = parseAttachments(json);
  return list.length && list.every((a) => existsSync(resumeFile(a.path))) ? list : null;
}
