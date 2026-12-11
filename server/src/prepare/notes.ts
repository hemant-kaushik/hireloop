// Notes for "Apply manually" posts (013): a 3–4 line text to paste into an application form or a LinkedIn
// message. Written only when the owner clicks (1 Claude run, 045). Same privacy as drafts: masked profile + role facts.

import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { askClaude } from "../skills/claude.js";
import { buildNotePrompt, checkClaims, MY_NAME, NOTE_SYSTEM_PROMPT, NoteSchema, profileForLlm } from "./draft-prompt.js";
import { DraftError, loadCtx, pickResume, targetFor } from "./drafts.js";

export type NoteRow = {
  post_id: number; body: string; resume: string | null; parts: string; warnings: string; hint: string | null;
  provider: string | null; model: string | null; created_at: number; updated_at: number; applied_at: number | null;
};

const get = (postId: number) => db.prepare("SELECT * FROM notes WHERE post_id = ?").get(postId) as NoteRow | undefined;

export function notesFor(ids: number[]): Map<number, NoteRow> {
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT * FROM notes WHERE post_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as NoteRow[];
  return new Map(rows.map((n) => [n.post_id, n]));
}

/** Writes (or rewrites) the note for a no_email post. 1 Claude run. Keeps applied_at. */
export async function writeNote(postId: number, hint: string | null = null): Promise<NoteRow> {
  const ctx = loadCtx();
  const t = targetFor(postId, undefined, "no_email");
  const h = hint?.trim().slice(0, 300) || null;
  const res = await askClaude({
    job: "note",
    system: NOTE_SYSTEM_PROMPT,
    prompt: buildNotePrompt({ profile: profileForLlm(ctx.profileMd, ctx.contact.name), role: t.role, hint: h }),
    schema: NoteSchema,
    postId,
  });
  const resume = pickResume(ctx.settings.resumes, t.role);
  const text = res.data.note.replaceAll(MY_NAME, ctx.contact.name ?? "").trim();
  const body = `${text}\nResume: ${resume.link}`;
  const warnings = checkClaims({ intro: text, highlights: "" }, ctx.profileMd, t.role.tech_stack);
  const now = Date.now();
  db.prepare(
    `INSERT INTO notes (post_id, body, resume, parts, warnings, hint, provider, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(post_id) DO UPDATE SET body = excluded.body, resume = excluded.resume, parts = excluded.parts, warnings = excluded.warnings,
       hint = excluded.hint, provider = excluded.provider, model = excluded.model, updated_at = excluded.updated_at`,
  ).run(postId, body, resume.name, JSON.stringify(res.data), JSON.stringify(warnings), h, res.provider, res.model, now, now);
  logEvent(postId, "note_written", { role: t.role.title, resume: resume.name, provider: res.provider, model: res.model, hint: h, warnings: warnings.length });
  return get(postId)!;
}

export function editNote(postId: number, body: unknown): NoteRow {
  const n = get(postId);
  if (!n) throw new DraftError(404, "No note for this post yet");
  if (typeof body !== "string" || !body.trim()) throw new DraftError(400, "The note can't be empty");
  if (body.length > 3000) throw new DraftError(400, "The note is too long (max 3000 characters)");
  db.prepare("UPDATE notes SET body = ?, warnings = '[]', updated_at = ? WHERE post_id = ?").run(body.replace(/\r\n/g, "\n").trim(), Date.now(), postId);
  logEvent(postId, "note_edited", {});
  return get(postId)!;
}

/** "Mark applied" (or undo). Works with or without a note. */
export function markApplied(postId: number, applied: boolean): { applied_at: number | null } {
  const exists = db.prepare("SELECT 1 FROM posts WHERE id = ?").get(postId);
  if (!exists) throw new DraftError(404, "Post not found");
  const at = applied ? Date.now() : null;
  if (get(postId)) db.prepare("UPDATE notes SET applied_at = ?, updated_at = ? WHERE post_id = ?").run(at, Date.now(), postId);
  else if (applied) {
    db.prepare("INSERT INTO notes (post_id, body, created_at, updated_at, applied_at) VALUES (?, '', ?, ?, ?)").run(postId, at, at, at);
  }
  logEvent(postId, applied ? "user_applied" : "user_unapplied", {});
  return { applied_at: at };
}
