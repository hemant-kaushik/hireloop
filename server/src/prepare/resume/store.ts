// Prepare queue and tailored resumes in the database (038 / 039). No LLM here: pipeline/prepare.ts does the work.

import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { logEvent } from "../../lib/events.js";
import { resumeJaReady } from "./ja-source.js";
import type { JaKind } from "./ja-render.js";

export type QueueRow = {
  id: number; post_id: number; role_index: number; state: "waiting_jd" | "queued" | "running" | "done" | "failed";
  note: string | null; error: string | null; rev: number; created_at: number; updated_at: number;
  /** 049: the Japanese 履歴書 + 職務経歴書 (Japan jobs only). NULL = not wanted. */
  ja_state: "queued" | "running" | "done" | "failed" | null; ja_error: string | null; ja_note: string | null;
};
export type TailoredRow = {
  id: number; post_id: number; role_index: number; kind: string; variant: string; status: "ready" | "needs_review";
  choices: string; changes: string; gaps: string; warnings: string; pdf_path: string; pages: number;
  provider: string | null; model: string | null; note: string | null; created_at: number;
};
export type Attachment = { path: string; filename: string };

const q = {
  queue: db.prepare("SELECT * FROM prepare_queue WHERE post_id = ? AND role_index = ?"),
  put: db.prepare(`
    INSERT INTO prepare_queue (post_id, role_index, state, note, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?)
    ON CONFLICT (post_id, role_index) DO UPDATE SET state = 'queued', note = excluded.note, error = NULL, rev = rev + 1, updated_at = excluded.updated_at`),
  // 049: a row whose Japanese documents are still wanted is kept (English marked done) instead of deleted.
  drop: db.prepare("DELETE FROM prepare_queue WHERE post_id = ? AND role_index = ? AND (ja_state IS NULL OR ja_state IN ('done', 'failed'))"),
  dropKeepJa: db.prepare("UPDATE prepare_queue SET state = 'done', error = NULL, rev = rev + 1 WHERE post_id = ? AND role_index = ?"),
  country: db.prepare("SELECT country FROM posts WHERE id = ?"),
  wantJa: db.prepare(`UPDATE prepare_queue SET ja_state = 'queued', ja_error = NULL, ja_note = ?, updated_at = ?
    WHERE post_id = ? AND role_index = ?`),
  jaNew: db.prepare(`UPDATE prepare_queue SET ja_state = 'queued', ja_error = NULL WHERE post_id = ? AND role_index = ? AND ja_state IS NULL
    AND NOT EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.post_id = prepare_queue.post_id AND t.role_index = prepare_queue.role_index AND t.kind = 'rirekisho')`),
  putJaOnly: db.prepare(`
    INSERT INTO prepare_queue (post_id, role_index, state, ja_state, ja_note, created_at, updated_at) VALUES (?, ?, 'done', 'queued', ?, ?, ?)
    ON CONFLICT (post_id, role_index) DO UPDATE SET ja_state = 'queued', ja_error = NULL, ja_note = excluded.ja_note, updated_at = excluded.updated_at`),
  dropJa: db.prepare("UPDATE prepare_queue SET ja_state = NULL, ja_error = NULL, ja_note = NULL WHERE post_id = ? AND role_index = ?"),
  jaRows: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind IN ('rirekisho', 'shokumu')"),
  dropPost: db.prepare("DELETE FROM prepare_queue WHERE post_id = ? AND state != 'done'"),
  resume: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind = 'resume_en'"),
};

export const queueRow = (postId: number, role: number) => q.queue.get(postId, role) as QueueRow | undefined;
export const tailoredRow = (postId: number, role: number) => q.resume.get(postId, role) as TailoredRow | undefined;
export const resumeFile = (rel: string) => path.join(config.resumesDir, rel);

let listener: (() => void) | null = null;
/** The worker listens, so a new request starts at once. */
export const onEnqueue = (f: (() => void) | null) => void (listener = f);

/** 049: a Japan job gets the Japanese documents when resume_ja.yaml is ready (checked, finished, photo there). */
export const isJapan = (postId: number) => (q.country.get(postId) as { country: string | null } | undefined)?.country === "japan";
export const wantsJa = (postId: number) => isJapan(postId) && resumeJaReady();

export function enqueue(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  q.put.run(postId, role, note, now, now);
  logEvent(postId, "resume_queued", { role, note });
  // 049: the first time a Japan job is queued, its Japanese documents are queued with it (Regenerate English doesn't redo them).
  if (wantsJa(postId) && Number(q.jaNew.run(postId, role).changes)) logEvent(postId, "resume_ja_queued", { role, note: null });
  listener?.();
}

/** 049: (re)make only the Japanese documents, e.g. Regenerate with a note. */
export function enqueueJa(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  if (queueRow(postId, role)) q.wantJa.run(note, now, postId, role);
  else q.putJaOnly.run(postId, role, note, now, now);
  logEvent(postId, "resume_ja_queued", { role, note });
  listener?.();
}

/** The English resume is settled (base or your edit); the Japanese work, if any, carries on. */
export function dequeue(postId: number, role: number): void {
  if (!Number(q.drop.run(postId, role).changes)) q.dropKeepJa.run(postId, role);
}
/** The Japanese documents are settled (Use base): a running Japanese run's result is dropped. */
export function dequeueJa(postId: number, role: number): void {
  q.dropJa.run(postId, role);
  const w = queueRow(postId, role);
  if (w && w.state === "done") q.drop.run(postId, role);
}
/** A rejected post: nothing more is prepared for it. */
export const dequeuePost = (postId: number) => void q.dropPost.run(postId);

/** Why this role's resume (049: and its Japanese documents) can't be attached now, or null when they can. */
export function resumeBlock(postId: number, role: number): string | null {
  return englishBlock(postId, role) ?? jaBlock(postId, role);
}

/**
 * 049: a Japan job attaches its 履歴書 + 職務経歴書 once they were wanted (queued when resume_ja.yaml was ready, or made
 * with Use base). Never wanted (not a Japan job, or the file wasn't ready) → the English resume alone.
 */
export const jaWanted = (postId: number, role: number) =>
  isJapan(postId) && (!!queueRow(postId, role)?.ja_state || (q.jaRows.all(postId, role) as unknown[]).length > 0);

function jaBlock(postId: number, role: number): string | null {
  if (!jaWanted(postId, role)) return null;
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

/** 049: the two Japanese documents of a role, when both exist. */
export function tailoredJaRows(postId: number, role: number): Record<JaKind, TailoredRow> | null {
  const rows = q.jaRows.all(postId, role) as TailoredRow[];
  const rirekisho = rows.find((r) => r.kind === "rirekisho");
  const shokumu = rows.find((r) => r.kind === "shokumu");
  return rirekisho && shokumu ? { rirekisho, shokumu } : null;
}

/** Everything to attach, in order: 履歴書, 職務経歴書 (Japan jobs, 049), then the English resume. Null while blocked. */
export function readyAttachments(postId: number, role: number): Attachment[] | null {
  if (resumeBlock(postId, role)) return null;
  const file = (r: TailoredRow): Attachment => ({ path: r.pdf_path, filename: path.basename(r.pdf_path) });
  const ja = jaWanted(postId, role) ? tailoredJaRows(postId, role) : null;
  return [...(ja ? [file(ja.rirekisho), file(ja.shokumu)] : []), file(tailoredRow(postId, role)!)];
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
