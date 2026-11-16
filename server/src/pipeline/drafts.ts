// Email drafts (012): one per matched post (its best role), in the owner's template from profile/email.yaml.
// The LLM fills two slots (intro, highlights); everything else (greeting, resume link, signature, recipient)
// is filled here. Nothing is sent from this file: approved drafts wait for the sender (013).
// Every action is logged to `events`.

import { db } from "../db/index.js";
import { loadEmailSettings, placeholdersIn, type EmailSettings, type Placeholder, type Resume } from "../lib/email-settings.js";
import { logEvent } from "../lib/events.js";
import { findTerms } from "../lib/match.js";
import { contactFromProfile, loadProfile, type Contact } from "../lib/profile.js";
import { normalizeEmail } from "../lib/text.js";
import { generateJSON } from "../llm/gateway.js";
import { buildDraftPrompt, checkClaims, DRAFT_SYSTEM_PROMPT, DraftSchema, MY_NAME, profileForLlm, type DraftParts, type RoleFacts } from "./draft-prompt.js";
import { rowToExtraction, type JobRow } from "./job-row.js";
import type { RoleResult } from "./rules.js";

const DAY = 86_400_000;
/** Statuses that count as "this address was (or is about to be) emailed" for the re-contact rule. */
const CONTACTED = ["approved", "sending", "sent"];

export class DraftError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type DraftRow = {
  id: number;
  post_id: number;
  role_index: number;
  role_title: string | null;
  to_email: string;
  subject: string;
  body: string;
  status: string;
  skip_reason: string | null;
  resume: string | null;
  hr_name: string | null;
  parts: string;
  warnings: string;
  edited: number;
  hint: string | null;
  provider: string | null;
  model: string | null;
  created_at: number;
  updated_at: number;
  approved_at: number | null;
  sent_at: number | null;
  message_id: string | null;
  error: string | null;
  attempts: number; // 013
  retry_at: number | null;
  thread_id: string | null;
  kind: "email" | "followup"; // 016
  parent_id: number | null; // followup → the email it follows up
  replied_at: number | null; // 014
  outcome: string | null;
};

type PostRow = { id: number; author: string | null; author_headline: string | null; emails: string; status: string };

const q = {
  post: db.prepare("SELECT id, author, author_headline, emails, status FROM posts WHERE id = ?"),
  job: db.prepare("SELECT * FROM jobs WHERE post_id = ?"),
  draft: db.prepare("SELECT * FROM drafts WHERE id = ?"),
  byRole: db.prepare("SELECT * FROM drafts WHERE post_id = ? AND role_index = ? AND kind = 'email'"),
  pending: db.prepare(
    `SELECT p.id FROM posts p JOIN jobs j ON j.post_id = p.id
     WHERE p.status = 'matched' AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)
     ORDER BY j.score DESC, p.id ASC`,
  ),
  contact: db.prepare("SELECT last_contacted_at FROM contacts WHERE email = ? AND last_contacted_at >= ?"),
  otherDraft: db.prepare(
    `SELECT post_id, status, COALESCE(sent_at, approved_at) AS at FROM drafts
     WHERE lower(to_email) = ? AND id != ? AND status IN (${CONTACTED.map((s) => `'${s}'`).join(",")})
       AND COALESCE(sent_at, approved_at) >= ? ORDER BY at DESC LIMIT 1`,
  ),
  insert: db.prepare(`
    INSERT INTO drafts (post_id, role_index, role_title, to_email, subject, body, status, skip_reason, resume, hr_name, parts,
                        warnings, edited, provider, model, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`),
  del: db.prepare("DELETE FROM drafts WHERE id = ?"),
};

// ---------- pure helpers (exported for tests) ----------

const ORG_WORDS =
  /\b(pvt|private|ltd|limited|llp|inc|corp|corporation|technolog\w*|solutions?|services|consult\w*|careers?|jobs|hiring|recruit\w*|staffing|labs?|group|global|systems|software|infotech|softech|academy|official|ventures|digital|india|team)\b/i;

/** "Hi Divya," for a person; "Hi there," for company pages and names we can't read. Editable on the card. */
export function greetingName(author: string | null, headline: string | null): string {
  if (!author || ORG_WORDS.test(author) || (headline && /\bfollowers\b/i.test(headline))) return "there";
  const words = author
    .replace(/[^\p{L}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(mr|mrs|ms|miss|dr|er|ca)$/i.test(w));
  const first = words[0];
  if (words.length < 2 || !first || first.length < 2 || first.length > 20) return "there";
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

/** The resume whose `match` words appear most in the role's title + stack; ties → the first in the list. */
export function pickResume(resumes: Resume[], role: Pick<RoleFacts, "title" | "tech_stack">): Resume {
  const hay = [role.title ?? "", ...role.tech_stack].join("\n");
  let best = resumes[0];
  let bestN = 0;
  for (const r of resumes) {
    const n = findTerms(hay, r.match).length;
    if (n > bestN) [best, bestN] = [r, n];
  }
  return best;
}

export function signatureFor(c: Contact, title: string | null): string {
  return [c.name, title, c.phone, c.linkedin, c.github].filter(Boolean).join("\n");
}

type Values = Record<Placeholder, string>;

/** Fills {{placeholders}}. A line with an empty placeholder is dropped; blank-line runs collapse. */
export function renderTemplate(template: string, values: Values): string {
  return template
    .split("\n")
    .filter((line) => !placeholdersIn(line).some((p) => !(values[p as Placeholder] ?? "").trim()))
    .join("\n")
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => values[k as Placeholder] ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function renderSubject(template: string, values: Values): string {
  return template
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => values[k as Placeholder] ?? "")
    .replace(/\s+/g, " ")
    .replace(/(\s*[|–—,:-]\s*)+$/, "")
    .trim();
}

// ---------- context ----------

export type Ctx = { settings: EmailSettings; profileMd: string; contact: Contact; days: number };

export function loadCtx(): Ctx {
  const settings = loadEmailSettings();
  const { profileMd, preferences } = loadProfile();
  return { settings, profileMd, contact: contactFromProfile(profileMd), days: preferences.send.recontact_after_days };
}

export type Target = { post: PostRow; role: RoleFacts; roleIndex: number; emails: string[]; company: string | null; fits: RoleResult[] };

/** The role an email (matched) or a note (no_email, 013) is written for. */
export function targetFor(postId: number, roleIndex?: number, status = "matched"): Target {
  const post = q.post.get(postId) as PostRow | undefined;
  if (!post) throw new DraftError(404, "Post not found");
  if (post.status !== status) {
    throw new DraftError(400, status === "matched" ? `Only matched posts get drafts (this one is ${post.status})` : `Notes are for Apply-manually posts (this one is ${post.status})`);
  }
  const job = q.job.get(postId) as JobRow | undefined;
  if (!job) throw new DraftError(400, "This post has no extracted job");
  const ex = rowToExtraction(job);
  const results = JSON.parse((job.role_results as string) ?? "[]") as RoleResult[];
  const idx = roleIndex ?? (job.best_role as number | null) ?? 0;
  const r = ex.roles[idx];
  if (!r) throw new DraftError(400, `No role #${idx} in this post`);
  if (roleIndex !== undefined && results[idx] && !results[idx].fit) throw new DraftError(400, "That role doesn't fit your rules");
  const emails = results[idx]?.emails ?? (JSON.parse(post.emails) as string[]);
  return {
    post,
    roleIndex: idx,
    role: { ...r, summary: ex.summary ?? null, company: r.company ?? ex.company ?? null },
    emails,
    company: r.company ?? ex.company ?? null,
    fits: results,
  };
}

/** Why this address must not get another email now, or null. */
export function recontactReason(email: string, days: number, excludeDraftId = -1): string | null {
  if (days <= 0) return null;
  const since = Date.now() - days * DAY;
  const addr = email.toLowerCase();
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const c = q.contact.get(addr, since) as { last_contacted_at: number } | undefined;
  if (c) return `Already emailed ${addr} on ${day(c.last_contacted_at)} (within ${days} days)`;
  const d = q.otherDraft.get(addr, excludeDraftId, since) as { post_id: number; status: string; at: number } | undefined;
  if (d) return `Another email to ${addr} is already ${d.status} (post #${d.post_id}, ${day(d.at)})`;
  return null;
}

function compose(ctx: Ctx, t: Target, parts: DraftParts, resume: Resume, hrName: string) {
  const name = ctx.contact.name ?? "";
  const fill = (s: string) => s.replaceAll(MY_NAME, name).trim();
  const values: Values = {
    hr_name: hrName,
    my_name: name,
    role: t.role.title ?? "the open role",
    company: t.company ?? "",
    intro: fill(parts.intro),
    highlights: fill(parts.highlights),
    relevant_experience: resume.relevant_experience ?? "",
    resume_link: resume.link,
    signature: signatureFor(ctx.contact, ctx.settings.title),
  };
  return {
    subject: renderSubject(ctx.settings.subject, values),
    body: renderTemplate(ctx.settings.body, values),
    warnings: checkClaims(parts, ctx.profileMd, t.role.tech_stack),
  };
}

async function writeParts(ctx: Ctx, t: Target, hint: string | null) {
  const res = await generateJSON({
    task: "draft",
    system: DRAFT_SYSTEM_PROMPT,
    prompt: buildDraftPrompt({ profile: profileForLlm(ctx.profileMd, ctx.contact.name), role: t.role, template: ctx.settings.body, hint }),
    schema: DraftSchema,
    postId: t.post.id,
  });
  return res;
}

// ---------- actions ----------

export const getDraft = (id: number) => q.draft.get(id) as DraftRow | undefined;
export const pendingDraftIds = (): number[] => (q.pending.all() as { id: number }[]).map((r) => r.id);

/**
 * Drafts one post (its best role, or `roleIndex`): 1 LLM call, or none if the address was contacted recently
 * (stored as `skipped`). Throws DraftError / LlmBudgetError / LlmUnavailableError / settings errors.
 */
export async function createDraft(postId: number, roleIndex?: number): Promise<DraftRow> {
  const ctx = loadCtx();
  const t = targetFor(postId, roleIndex);
  const existing = q.byRole.get(postId, t.roleIndex) as DraftRow | undefined;
  if (existing && existing.status !== "skipped") throw new DraftError(409, `Already drafted (draft #${existing.id}, ${existing.status})`);
  const to = t.emails.map(normalizeEmail).find(Boolean);
  if (!to) throw new DraftError(400, "No email address for this role: apply manually");

  const now = Date.now();
  const resume = pickResume(ctx.settings.resumes, t.role);
  const hrName = greetingName(t.post.author, t.post.author_headline);
  const skip = recontactReason(to, ctx.days, existing?.id);
  if (skip) {
    if (existing) {
      db.prepare("UPDATE drafts SET skip_reason = ?, updated_at = ? WHERE id = ?").run(skip, now, existing.id);
      return getDraft(existing.id)!;
    }
    const { lastInsertRowid } = q.insert.run(postId, t.roleIndex, t.role.title, to, "", "", "skipped", skip, resume.name, hrName, "{}", "[]", null, null, now, now);
    logEvent(postId, "draft_skipped", { to, reason: skip });
    return getDraft(Number(lastInsertRowid))!;
  }
  if (existing) q.del.run(existing.id); // was skipped, the address is free now: draft it for real

  const res = await writeParts(ctx, t, null);
  const c = compose(ctx, t, res.data, resume, hrName);
  const { lastInsertRowid } = q.insert.run(
    postId, t.roleIndex, t.role.title, to, c.subject, c.body, "drafted", null, resume.name, hrName, JSON.stringify(res.data),
    JSON.stringify(c.warnings), res.provider, res.model, now, now,
  );
  logEvent(postId, "draft_created", {
    draft: Number(lastInsertRowid), role: t.role.title, to, resume: resume.name, provider: res.provider, model: res.model, warnings: c.warnings.length,
  });
  return getDraft(Number(lastInsertRowid))!;
}

function mustBe(id: number, statuses: string[]): DraftRow {
  const d = getDraft(id);
  if (!d) throw new DraftError(404, "Draft not found");
  if (!statuses.includes(d.status)) throw new DraftError(409, `Draft is ${d.status}`);
  return d;
}

/** New intro/highlights from the LLM (1 call), optionally steered by a hint. Replaces manual edits. */
export async function regenerateDraft(id: number, hint: string | null): Promise<DraftRow> {
  const d = mustBe(id, ["drafted"]);
  if (d.kind === "followup") throw new DraftError(400, "Follow-ups use your template from email.yaml: edit the text instead.");
  const ctx = loadCtx();
  const t = targetFor(d.post_id, d.role_index);
  const resume = ctx.settings.resumes.find((r) => r.name === d.resume) ?? pickResume(ctx.settings.resumes, t.role);
  const h = hint?.trim().slice(0, 300) || null;
  const res = await writeParts(ctx, t, h);
  const c = compose(ctx, t, res.data, resume, d.hr_name ?? "there");
  db.prepare(
    `UPDATE drafts SET subject = ?, body = ?, parts = ?, warnings = ?, edited = 0, hint = ?, resume = ?, provider = ?, model = ?, updated_at = ?
     WHERE id = ?`,
  ).run(c.subject, c.body, JSON.stringify(res.data), JSON.stringify(c.warnings), h, resume.name, res.provider, res.model, Date.now(), id);
  logEvent(d.post_id, "draft_regenerated", { draft: id, hint: h, provider: res.provider, model: res.model });
  return getDraft(id)!;
}

export type DraftEdit = { to_email?: unknown; subject?: unknown; body?: unknown; resume?: unknown; hr_name?: unknown };

/** Saves the owner's edits. Changing the resume swaps its link (and relevant experience) in the body. */
export function editDraft(id: number, input: DraftEdit): DraftRow {
  const d = mustBe(id, ["drafted"]);
  let to = d.to_email;
  if (input.to_email !== undefined) {
    const n = typeof input.to_email === "string" ? normalizeEmail(input.to_email.trim()) : null;
    if (!n) throw new DraftError(400, "Not a valid email address");
    to = n;
  }
  const text = (v: unknown, max: number, field: string) => {
    if (typeof v !== "string" || !v.trim()) throw new DraftError(400, `${field} can't be empty`);
    if (v.length > max) throw new DraftError(400, `${field} is too long (max ${max} characters)`);
    return v.replace(/\r\n/g, "\n").trim();
  };
  let subject = input.subject !== undefined ? text(input.subject, 200, "Subject") : d.subject;
  let body = input.body !== undefined ? text(input.body, 10_000, "Body") : d.body;
  let edited = d.edited === 1 || subject !== d.subject || body !== d.body;
  let resumeName = d.resume;
  const changed: string[] = [];
  if (to !== d.to_email) changed.push("to");
  if (subject !== d.subject) changed.push("subject");
  if (body !== d.body) changed.push("body");

  if (typeof input.resume === "string" && input.resume !== d.resume) {
    const ctx = loadCtx();
    const next = ctx.settings.resumes.find((r) => r.name === input.resume);
    if (!next) throw new DraftError(400, `No resume named "${input.resume}" in email.yaml`);
    const prev = ctx.settings.resumes.find((r) => r.name === d.resume);
    if (!edited && d.parts !== "{}") {
      const t = targetFor(d.post_id, d.role_index);
      const c = compose(ctx, t, JSON.parse(d.parts) as DraftParts, next, d.hr_name ?? "there");
      [subject, body] = [c.subject, c.body];
    } else if (prev) {
      body = body.replaceAll(prev.link, next.link);
      if (prev.relevant_experience && next.relevant_experience) body = body.replaceAll(prev.relevant_experience, next.relevant_experience);
    }
    resumeName = next.name;
    changed.push("resume");
  }
  if (typeof input.hr_name === "string" && input.hr_name.trim() && input.hr_name.trim() !== d.hr_name) {
    const name = input.hr_name.trim().slice(0, 60);
    body = body.replace(new RegExp(`^(Hi|Hello|Dear)\\s+${(d.hr_name ?? "there").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "m"), `$1 ${name}`);
    db.prepare("UPDATE drafts SET hr_name = ? WHERE id = ?").run(name, id);
    changed.push("hr_name");
  }
  if (!changed.length) return d;
  if (changed.includes("body") || changed.includes("subject")) edited = true;
  db.prepare("UPDATE drafts SET to_email = ?, subject = ?, body = ?, resume = ?, edited = ?, updated_at = ? WHERE id = ?").run(
    to, subject, body, resumeName, edited ? 1 : 0, Date.now(), id,
  );
  logEvent(d.post_id, "draft_edited", { draft: id, fields: changed, ...(changed.includes("to") ? { to } : {}) });
  return getDraft(id)!;
}

/**
 * A post that stops being `matched` (Re-apply rules, Re-extract, a new filter like 015's post age): its unsent drafts
 * in To review move to Rejected with the reason. Queued and sent emails are left alone. Returns how many moved.
 */
export function retireDrafts(postId: number, newStatus: string, reason: string | null): number {
  const why = `Post is now ${newStatus.replace(/_/g, " ")}${reason ? `: ${reason}` : ""}`.slice(0, 500);
  const rows = db.prepare("SELECT id FROM drafts WHERE post_id = ? AND status = 'drafted' AND kind = 'email'").all(postId) as { id: number }[];
  for (const r of rows) {
    db.prepare("UPDATE drafts SET status = 'rejected', skip_reason = ?, updated_at = ? WHERE id = ?").run(why, Date.now(), r.id);
    logEvent(postId, "draft_retired", { draft: r.id, reason: why });
  }
  return rows.length;
}

/** A follow-up (016) must not go out if the first email got a reply, was tagged, or isn't a real send. Else null. */
export function followupStop(d: Pick<DraftRow, "kind" | "parent_id">): string | null {
  if (d.kind !== "followup") return null;
  const p = d.parent_id ? getDraft(d.parent_id) : undefined;
  if (!p) return "The first email no longer exists";
  if (p.replied_at) return `They replied on ${new Date(p.replied_at).toISOString().slice(0, 10)}`;
  if (p.outcome) return `You tagged the first email as ${p.outcome}`;
  if (p.status !== "sent") return `The first email is ${p.status.replace(/_/g, " ")}`;
  return null;
}

/** Why this draft can't be queued (post no longer matches, re-contact rule, follow-up stopped), or null. */
function queueBlock(d: DraftRow): string | null {
  if (d.kind === "followup") return followupStop(d); // same conversation: the re-contact rule doesn't apply
  const post = q.post.get(d.post_id) as PostRow | undefined;
  if (post && post.status !== "matched") return `This post is now ${post.status.replace(/_/g, " ")}; reject this draft or re-check the post.`;
  const { preferences } = loadProfile();
  return recontactReason(d.to_email, preferences.send.recontact_after_days, d.id);
}

/** Approve = ready for the sender (013). Re-checks the re-contact rule against other approved/sent drafts. */
export function approveDraft(id: number): DraftRow {
  const d = mustBe(id, ["drafted"]);
  if (!d.subject.trim() || !d.body.trim()) throw new DraftError(400, "Subject and body can't be empty");
  const why = queueBlock(d);
  if (why) throw new DraftError(409, why);
  const now = Date.now();
  db.prepare("UPDATE drafts SET status = 'approved', approved_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
  logEvent(d.post_id, "draft_approved", { draft: id, to: d.to_email, edited: d.edited === 1 });
  return getDraft(id)!;
}

export function rejectDraft(id: number): DraftRow {
  const d = mustBe(id, ["drafted", "approved", "failed"]);
  db.prepare("UPDATE drafts SET status = 'rejected', approved_at = NULL, updated_at = ? WHERE id = ?").run(Date.now(), id);
  logEvent(d.post_id, "draft_rejected", { draft: id, was: d.status });
  return getDraft(id)!;
}

/** Back to "To review" from Approved (before it's sent), Rejected, Failed or Test sent. */
export function reopenDraft(id: number): DraftRow {
  const d = mustBe(id, ["approved", "rejected", "failed", "test_sent"]);
  db.prepare(
    "UPDATE drafts SET status = 'drafted', skip_reason = NULL, approved_at = NULL, sent_at = NULL, message_id = NULL, error = NULL, attempts = 0, retry_at = NULL, updated_at = ? WHERE id = ?",
  ).run(Date.now(), id);
  logEvent(d.post_id, "draft_reopened", { draft: id, was: d.status });
  return getDraft(id)!;
}

/** Back into the send queue: Failed → Retry, or Test sent → Send for real (013). Re-checks the re-contact rule. */
function requeue(id: number, from: "failed" | "test_sent", event: string): DraftRow {
  const d = mustBe(id, [from]);
  const { preferences } = loadProfile();
  const why = d.kind === "followup" ? followupStop(d) : recontactReason(d.to_email, preferences.send.recontact_after_days, id);
  if (why) throw new DraftError(409, why);
  const now = Date.now();
  db.prepare(
    "UPDATE drafts SET status = 'approved', approved_at = ?, sent_at = NULL, message_id = NULL, error = NULL, attempts = 0, retry_at = NULL, updated_at = ? WHERE id = ?",
  ).run(now, now, id);
  logEvent(d.post_id, event, { draft: id, to: d.to_email, dry_run: preferences.send.dry_run });
  return getDraft(id)!;
}
export const retryDraft = (id: number) => requeue(id, "failed", "draft_retry");
export const sendRealDraft = (id: number) => requeue(id, "test_sent", "draft_send_real");
