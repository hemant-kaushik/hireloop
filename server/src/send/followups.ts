// Follow-ups (016): one per real email that got no reply, drafted from the owner's template in email.yaml
// (no LLM) once `after_working_days` working days have passed. They go through To review and the same send queue;
// the sender checks the thread for a reply right before sending. Every follow-up drafted is logged to `events`.

import { db } from "../db/index.js";
import { loadEmailSettings, type Placeholder } from "../lib/email-settings.js";
import { logEvent } from "../lib/events.js";
import { contactFromProfile, loadProfile } from "../lib/profile.js";
import { dayKey, type SendWindow } from "./window.js";
import { attachedLineEn, renderTemplate, signatureFor, type DraftRow } from "../prepare/drafts.js";
import { tickedKinds } from "../prepare/resume/store.js";
import { rowToExtraction, type JobRow } from "../process/job-row.js";

const DAY = 86_400_000;

/** `at` + n working days (days listed in the send window, in its time zone), same time of day. */
export function addWorkingDays(win: SendWindow, at: number, n: number): number {
  const weekday = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: win.timezone, weekday: "short" }).format(new Date(t)).toLowerCase().slice(0, 3);
  let t = at;
  let left = n;
  for (let i = 0; left > 0 && i < 400; i++) {
    t += DAY;
    if (win.days.includes(weekday(t))) left--;
  }
  return t;
}

/** Emails that may get a follow-up: real sends, no reply, no outcome tag, no follow-up yet. */
const candidates = db.prepare(`
  SELECT d.* FROM drafts d
  WHERE d.kind = 'email' AND d.status = 'sent' AND d.sent_at IS NOT NULL AND d.replied_at IS NULL AND d.outcome IS NULL
    AND NOT EXISTS (SELECT 1 FROM drafts f WHERE f.parent_id = d.id)
  ORDER BY d.sent_at ASC`);

const insert = db.prepare(`
  INSERT INTO drafts (post_id, role_index, role_title, to_email, subject, body, status, resume, hr_name, parts, warnings,
                      edited, created_at, updated_at, kind, parent_id, resume_mode, attachments)
  VALUES (?, ?, ?, ?, ?, ?, 'drafted', ?, ?, '{}', '[]', 0, ?, ?, 'followup', ?, ?, ?)
  ON CONFLICT DO NOTHING`);

export const followupSubject = (s: string) => (/^\s*re:/i.test(s) ? s.trim() : `Re: ${s.trim()}`);

/** Drafts every follow-up that is due. Free (no LLM). Returns how many were created. Quietly does nothing if not set up. */
export function createDueFollowups(now = Date.now()): number {
  let ctx;
  try {
    const settings = loadEmailSettings();
    if (!settings.followup) return 0;
    const { profileMd, preferences } = loadProfile();
    ctx = { settings, followup: settings.followup, contact: contactFromProfile(profileMd), win: { days: preferences.send.days, hours: preferences.send.hours, timezone: preferences.send.timezone } };
  } catch {
    return 0; // the Setup page explains what's missing
  }
  let made = 0;
  for (const d of candidates.all() as DraftRow[]) {
    const due = addWorkingDays(ctx.win, d.sent_at!, ctx.followup.after_working_days);
    if (dayKey(ctx.win, due) > dayKey(ctx.win, now)) continue; // due on that calendar day, at the latest

    const job = db.prepare("SELECT * FROM jobs WHERE post_id = ?").get(d.post_id) as JobRow | undefined;
    const ex = job ? rowToExtraction(job) : null;
    const resume = ctx.settings.resumes.find((r) => r.name === d.resume) ?? ctx.settings.resumes[0];
    const values: Record<Placeholder, string> = {
      hr_name: d.hr_name ?? "", // 021: empty → "Hi,"
      my_name: ctx.contact.name ?? "",
      role: d.role_title ?? "the open role",
      company: ex?.roles[d.role_index]?.company ?? ex?.company ?? "",
      intro: "",
      highlights: "",
      details: "",
      relevant_experience: resume.relevant_experience ?? "",
      resume_stack: resume.stack ?? "",
      resume_link: d.resume_mode === "attach" ? "" : resume.link, // 039: the PDF goes with it again
      resume_attached: d.resume_mode === "attach" ? attachedLineEn(tickedKinds(d.post_id, d.role_index)) : "", // 050: names what's attached
      signature: signatureFor(ctx.contact, ctx.settings.title),
      intro_ja: "", // 049: follow-ups stay English, your text only
      highlights_ja: "",
      my_name_ja: "",
    };
    const body = renderTemplate(ctx.followup.body, values);
    const info = insert.run(d.post_id, d.role_index, d.role_title, d.to_email, followupSubject(d.subject), body, resume.name, d.hr_name, now, now, d.id, d.resume_mode, d.attachments);
    if (Number(info.changes) === 1) {
      made++;
      logEvent(d.post_id, "followup_drafted", { draft: Number(info.lastInsertRowid), parent: d.id, to: d.to_email, sent_at: d.sent_at });
    }
  }
  return made;
}
