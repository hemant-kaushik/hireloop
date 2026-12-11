// Prepare queue and tailored resumes in the database (038 / 039). No LLM here: pipeline/prepare.ts does the work.

import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { logEvent } from "../../lib/events.js";

export type QueueRow = {
  id: number; post_id: number; role_index: number; state: "waiting_jd" | "queued" | "running" | "done" | "failed";
  note: string | null; error: string | null; rev: number; created_at: number; updated_at: number;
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
  drop: db.prepare("DELETE FROM prepare_queue WHERE post_id = ? AND role_index = ?"),
  dropPost: db.prepare("DELETE FROM prepare_queue WHERE post_id = ? AND state != 'done'"),
  resume: db.prepare("SELECT * FROM tailored_resumes WHERE post_id = ? AND role_index = ? AND kind = 'resume_en'"),
};

export const queueRow = (postId: number, role: number) => q.queue.get(postId, role) as QueueRow | undefined;
export const tailoredRow = (postId: number, role: number) => q.resume.get(postId, role) as TailoredRow | undefined;
export const resumeFile = (rel: string) => path.join(config.resumesDir, rel);

let listener: (() => void) | null = null;
/** The worker listens, so a new request starts at once. */
export const onEnqueue = (f: (() => void) | null) => void (listener = f);

export function enqueue(postId: number, role: number, note: string | null = null): void {
  const now = Date.now();
  q.put.run(postId, role, note, now, now);
  logEvent(postId, "resume_queued", { role, note });
  listener?.();
}
export const dequeue = (postId: number, role: number) => void q.drop.run(postId, role);
/** A rejected post: nothing more is prepared for it. */
export const dequeuePost = (postId: number) => void q.dropPost.run(postId);

/** Why this role's resume can't be attached now, or null when it can. */
export function resumeBlock(postId: number, role: number): string | null {
  const w = queueRow(postId, role);
  if (w?.state === "queued" || w?.state === "running") return "The tailored resume is still being prepared.";
  if (w?.state === "waiting_jd") return "The resume waits for the full job description: open the job's page, or use the base resume.";
  const r = tailoredRow(postId, role);
  if (!r) return w?.state === "failed" ? `Preparing the resume failed (${w.error ?? "unknown error"}): try again or use the base resume.` : "No tailored resume yet.";
  if (r.status !== "ready") return "Check the resume's warnings first (Use it anyway, Edit, or Regenerate).";
  if (!existsSync(resumeFile(r.pdf_path))) return "The resume PDF file is missing: regenerate it.";
  return null;
}

export function readyAttachment(postId: number, role: number): Attachment | null {
  if (resumeBlock(postId, role)) return null;
  const r = tailoredRow(postId, role)!;
  return { path: r.pdf_path, filename: path.basename(r.pdf_path) };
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
