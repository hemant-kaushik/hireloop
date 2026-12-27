// profile/email.yaml (012): resume links, signature title, and the subject/body templates for drafts.
// Read fresh on every call like the other profile files. Only needed for drafting, so a problem here
// shows on the Setup page but doesn't block Phase 2.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { config } from "../config.js";
import type { FileStatus } from "./profile.js";

/** `stack` (021): optional one-line core stack for this resume; fills {{resume_stack}}. */
export type Resume = { name: string; link: string; match: string[]; relevant_experience: string | null; stack: string | null };
export type FollowupSettings = { after_working_days: number; body: string };
/** 023: the owner's answers to details posts ask for (CTC, notice period…). Only labels go to the LLM. */
export type DetailAnswer = { label: string; value: string };
export type EmailSettings = {
  title: string | null;
  resumes: Resume[];
  subject: string;
  body: string;
  /** 049: optional Japanese version for Japan jobs: the email is body_ja, a line, then body. */
  subject_ja: string | null;
  body_ja: string | null;
  followup: FollowupSettings | null;
  details: DetailAnswer[];
};

/** Filled locally. `intro` and `highlights` are the only slots the LLM writes. `details` (023): the details the post asks for. */
export const PLACEHOLDERS = [
  "hr_name", "my_name", "role", "company", "intro", "highlights", "details", "relevant_experience", "resume_stack", "resume_link", "resume_attached", "signature",
  "intro_ja", "highlights_ja", "my_name_ja", // 049: Japan jobs (my_name_ja = `name` in resume_ja.yaml)
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export const LLM_SLOTS = ["intro", "highlights", "intro_ja", "highlights_ja"] as const;
/** Written per post, so a follow-up (your text only) can't use them. */
const NOT_IN_FOLLOWUP = [...LLM_SLOTS, "details"];

const file = () => path.join(config.profileDir, "email.yaml");
const rel = () => `profile/email.yaml`;
const fixCopy = () => `cp profile/email.example.yaml ${rel()}`;
const EXAMPLE_MARKERS = ["YOUR_FILE_ID", "<"]; // the example's placeholder links

export const placeholdersIn = (t: string): string[] => [...t.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]);

export function validateEmailSettings(raw: unknown): { settings?: EmailSettings; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { errors: ["The file must be a YAML mapping."], warnings };
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["title", "resumes", "subject", "body", "subject_ja", "body_ja", "followup", "details"].includes(k)) warnings.push(`Unknown key \`${k}\` is ignored.`);

  const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
  const title = str(o.title) || null;

  const resumes: Resume[] = [];
  if (!Array.isArray(o.resumes) || o.resumes.length === 0) errors.push("`resumes` must list at least one resume (name + link).");
  else {
    o.resumes.forEach((r, i) => {
      const at = `resumes[${i + 1}]`;
      if (r === null || typeof r !== "object" || Array.isArray(r)) return void errors.push(`${at} must have \`name\` and \`link\`.`);
      const x = r as Record<string, unknown>;
      const name = str(x.name);
      const link = str(x.link);
      if (!name) errors.push(`${at}: \`name\` is required.`);
      if (!/^https:\/\/\S+$/.test(link)) errors.push(`${at}: \`link\` must be an https:// link (your Google Drive share link).`);
      else if (EXAMPLE_MARKERS.some((m) => link.includes(m))) errors.push(`${at}: \`link\` is still the example; paste your Drive link.`);
      else if (!/^https:\/\/(drive|docs)\.google\.com\//.test(link)) warnings.push(`${at}: not a Google Drive link; make sure anyone with the link can open it.`);
      if (x.match !== undefined && !Array.isArray(x.match)) errors.push(`${at}: \`match\` must be a list, e.g. [react, node].`);
      if (typeof x.relevant_experience === "number") warnings.push(`${at}: write relevant_experience in quotes ("2.10 years"); YAML reads 2.10 as 2.1.`);
      if (name && resumes.some((y) => y.name.toLowerCase() === name.toLowerCase())) errors.push(`${at}: duplicate name "${name}".`);
      resumes.push({
        name,
        link,
        match: Array.isArray(x.match) ? x.match.map((m) => String(m).trim().toLowerCase()).filter(Boolean) : [],
        relevant_experience: str(x.relevant_experience) || null,
        stack: str(x.stack) || null,
      });
    });
  }

  const subject = str(o.subject);
  const body = typeof o.body === "string" ? o.body.replace(/\r\n/g, "\n").trim() : "";
  if (!subject) errors.push("`subject` is required, e.g. \"Application for {{role}} | {{my_name}}\".");
  if (!body) errors.push("`body` is required (the email template).");
  const unknown = [...new Set([...placeholdersIn(subject), ...placeholdersIn(body)])].filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p));
  if (unknown.length) errors.push(`Unknown placeholder(s): ${unknown.map((p) => `{{${p}}}`).join(", ")}. Valid: ${PLACEHOLDERS.join(", ")}.`);
  if (body && !placeholdersIn(body).includes("resume_link")) warnings.push("The body has no {{resume_link}}, so drafts won't include your resume.");
  if (body && !placeholdersIn(body).includes("signature")) warnings.push("The body has no {{signature}}.");
  if (/[{}]{2}/.test(`${subject}\n${body}`.replace(/\{\{\s*[a-z_]+\s*\}\}/g, ""))) warnings.push("Stray `{{` or `}}` in the template.");

  // 049: the Japanese version (optional). Same placeholders; {{intro_ja}} / {{highlights_ja}} are written by Claude.
  const subject_ja = str(o.subject_ja) || null;
  const body_ja = typeof o.body_ja === "string" ? o.body_ja.replace(/\r\n/g, "\n").trim() || null : null;
  if (o.body_ja !== undefined && o.body_ja !== null && typeof o.body_ja !== "string") errors.push("`body_ja` must be text (use `body_ja: |`).");
  const unknownJa = [...new Set([...placeholdersIn(subject_ja ?? ""), ...placeholdersIn(body_ja ?? "")])].filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p));
  if (unknownJa.length) errors.push(`Unknown placeholder(s) in subject_ja / body_ja: ${unknownJa.map((p) => `{{${p}}}`).join(", ")}.`);
  if (subject_ja && !body_ja) warnings.push("`subject_ja` is set but `body_ja` isn't: Japan emails stay English only.");
  if (body_ja && !placeholdersIn(body_ja).some((p) => p === "intro_ja" || p === "highlights_ja")) warnings.push("`body_ja` has no {{intro_ja}} or {{highlights_ja}}, so its text is the same for every job.");

  // followup (016): optional; without it, follow-ups are off.
  let followup: FollowupSettings | null = null;
  if (o.followup === undefined || o.followup === null) warnings.push("No `followup:` block, so follow-ups are off (see email.example.yaml).");
  else if (typeof o.followup !== "object" || Array.isArray(o.followup)) errors.push("`followup` must be a mapping with `after_working_days` and `body`.");
  else {
    const f = o.followup as Record<string, unknown>;
    const days = f.after_working_days === undefined ? 5 : f.after_working_days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 30) errors.push("`followup.after_working_days` must be a whole number 1–30.");
    const fb = typeof f.body === "string" ? f.body.replace(/\r\n/g, "\n").trim() : "";
    if (!fb) errors.push("`followup.body` is required (the follow-up text).");
    const used = placeholdersIn(fb);
    const llm = used.filter((p) => NOT_IN_FOLLOWUP.includes(p));
    if (llm.length) errors.push(`\`followup.body\` can't use ${llm.map((p) => `{{${p}}}`).join(", ")}: follow-ups use your text only, no LLM.`);
    const unk = used.filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p));
    if (unk.length) errors.push(`\`followup.body\`: unknown placeholder(s) ${unk.map((p) => `{{${p}}}`).join(", ")}.`);
    if (typeof days === "number" && fb) followup = { after_working_days: days, body: fb };
  }

  // details (023): optional `Label: value` map, e.g. "Current CTC: 12 LPA".
  const details: DetailAnswer[] = [];
  if (o.details !== undefined && o.details !== null) {
    if (typeof o.details !== "object" || Array.isArray(o.details)) errors.push("`details` must be a mapping of `Label: value`, e.g. `Current CTC: 12 LPA`.");
    else {
      for (const [label, v] of Object.entries(o.details as Record<string, unknown>)) {
        const value = str(v);
        if (!label.trim() || label.length > 60) errors.push(`details: label "${label.slice(0, 60)}" must be 1–60 characters.`);
        else if (value) details.push({ label: label.trim(), value });
      }
    }
  }

  return errors.length ? { errors, warnings } : { settings: { title, resumes, subject, body, subject_ja, body_ja, followup, details }, errors, warnings };
}

export function checkEmailSettings(): FileStatus & { settings?: EmailSettings } {
  const p = file();
  if (!existsSync(p)) return { path: rel(), state: "missing", reason: "File not found.", fix: fixCopy() };
  return emailContentStatus(readFileSync(p, "utf8"));
}

/** Validates email.yaml text (from disk, or from the Settings editor before saving: 018). */
export function emailContentStatus(text: string): FileStatus & { settings?: EmailSettings } {
  const base = { path: rel() };
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    const where = err instanceof YAMLParseError && err.linePos ? ` (line ${err.linePos[0].line})` : "";
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ...base, state: "invalid", reason: `YAML syntax error${where}: ${msg}`, fix: `Fix the syntax in ${rel()}.` };
  }
  const { settings, errors, warnings } = validateEmailSettings(raw);
  const w = warnings.length ? { warnings } : {};
  if (!settings) {
    const template = errors.some((e) => e.includes("still the example"));
    return { ...base, ...w, state: template ? "template" : "invalid", reason: errors.join(" "), fix: `Edit ${rel()} (see email.example.yaml).` };
  }
  return { ...base, ...w, state: "ok", settings };
}

/** Throws a readable error if email.yaml isn't usable. */
export function loadEmailSettings(): EmailSettings {
  const s = checkEmailSettings();
  if (!s.settings) throw new Error(`${rel()} is ${s.state}${s.reason ? `: ${s.reason}` : ""}`);
  return s.settings;
}
