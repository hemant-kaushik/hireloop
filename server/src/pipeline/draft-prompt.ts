// Drafting prompt (012). The LLM writes only two short slots of the owner's own template:
// `intro` (who I am, angled at this role) and `highlights` (the most relevant experience).
// It sees profile.md without the Contact section and with the owner's name replaced by [MY_NAME],
// plus the extracted role facts. Never the post text, the author or the HR address.

import { z } from "zod";
import { hasTerm } from "../lib/match.js";
import { maskContacts } from "./extract-prompt.js";

export const MY_NAME = "[MY_NAME]";

const slot = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim())
    .pipe(z.string().min(20).max(max));

export const DraftSchema = z.object({ intro: slot(500), highlights: slot(1000) });
export type DraftParts = z.infer<typeof DraftSchema>;

export type RoleFacts = {
  title: string | null;
  company: string | null;
  exp_min: number | null;
  exp_max: number | null;
  location: string | null;
  work_mode: string | null;
  tech_stack: string[];
  summary: string | null;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** profile.md as the LLM may see it: no Contact section, no heading name, name → [MY_NAME], no emails/phones/links. */
export function profileForLlm(md: string, name: string | null): string {
  let t = md.replace(/<!--[\s\S]*?-->/g, "");
  t = t.replace(/^##\s*contact\b[^\n]*\n[\s\S]*?(?=^##\s|(?![\s\S]))/im, "");
  t = t.replace(/^#\s+.+\n/m, "");
  if (name) {
    t = t.replace(new RegExp(escapeRe(name), "gi"), MY_NAME);
    const first = name.split(/\s+/)[0];
    if (first && first.length > 2) t = t.replace(new RegExp(`\\b${escapeRe(first)}\\b`, "g"), MY_NAME);
  }
  t = maskContacts(t).replace(/https?:\/\/\S+/g, "[LINK]");
  return t.trim();
}

export const DRAFT_SYSTEM_PROMPT = `You write two short parts of a job application email for a software developer in India, in first person.
Use ONLY facts from the candidate profile you are given. Never invent skills, tools, companies, numbers, dates or degrees.
Write plain text: no bullet points, no headings, no emojis, no greeting, no sign-off, no links, no email addresses.
The only formatting allowed is **double asterisks** around 2–3 key phrases in total (a skill that matches the job, or a concrete result), e.g. **10 organisations in production**. Never bold whole sentences.
Refer to the candidate as "I"; if you need the full name write exactly ${MY_NAME}.
Reply with ONE JSON object only.`;

function factsLine(r: RoleFacts): string {
  const exp =
    r.exp_min !== null && r.exp_max !== null ? `${r.exp_min}–${r.exp_max} years` : r.exp_min !== null ? `${r.exp_min}+ years` : r.exp_max !== null ? `up to ${r.exp_max} years` : "not stated";
  return [
    `Role: ${r.title ?? "not stated"}`,
    `Company: ${r.company ?? "not stated"}`,
    `Experience asked: ${exp}`,
    `Location: ${[r.location, r.work_mode].filter(Boolean).join(", ") || "not stated"}`,
    `Tech stack: ${r.tech_stack.length ? r.tech_stack.join(", ") : "not stated"}`,
    `About the job: ${r.summary ?? "not stated"}`,
  ].join("\n");
}

export function buildDraftPrompt(input: { profile: string; role: RoleFacts; template: string; hint?: string | null }): string {
  return `The email template (the parts in {{…}} are filled in by the app; you write {{intro}} and {{highlights}}):
"""
${input.template}
"""

The job:
${factsLine(input.role)}

Candidate profile:
"""
${input.profile}
"""

Write:
- "intro": ONE sentence, 20–45 words, starting "I'm ${MY_NAME}, a …": the candidate's role and core stack, angled at this job (name the overlapping skills the profile really has).
- "highlights": 2–3 sentences, 40–90 words: the candidate's experience most relevant to THIS role (projects, domains, AI work), concrete, from the profile only. Start like "In my current role, I've …".
Across both parts, wrap 2–3 key phrases (the skills this job asks for that the profile has, or a concrete result) in **double asterisks**.
${input.hint ? `\nThe candidate asks: ${input.hint.slice(0, 300)}\n` : ""}
Reply with JSON exactly like: {"intro": "…", "highlights": "…"}`;
}

/** Free local checks on the LLM's text, shown as warnings on the draft card. */
export function checkClaims(parts: DraftParts, profileMd: string, stack: string[]): string[] {
  const text = `${parts.intro}\n${parts.highlights}`.replace(/\*\*/g, ""); // 021: bold markers aren't claims
  const warnings: string[] = [];
  const missing = stack.filter((t) => hasTerm(text, t) && !hasTerm(profileMd, t));
  if (missing.length) warnings.push(`Mentions ${missing.join(", ")}, which isn't in profile.md.`);
  const profileNums = new Set(profileMd.match(/\d+(?:\.\d+)?/g) ?? []);
  const nums = [...new Set(text.match(/\d+(?:\.\d+)?/g) ?? [])].filter((n) => !profileNums.has(n));
  if (nums.length) warnings.push(`Number(s) ${nums.join(", ")} not found in profile.md; check them.`);
  if (/\[(?!MY_NAME\])[A-Z_]+\d*\]|\{\{|\}\}/.test(text)) warnings.push("Contains a leftover placeholder like [EMAIL] or {{…}}.");
  if (/https?:\/\/|@\S+\.\w/.test(text)) warnings.push("The LLM text contains a link or email address.");
  return warnings;
}

// ---------- notes for Apply-manually posts (013) ----------

export const NoteSchema = z.object({ note: slot(600) });
export type NoteParts = z.infer<typeof NoteSchema>;

export const NOTE_SYSTEM_PROMPT = `You write a very short note a software developer in India pastes into a job application form or a LinkedIn message to a recruiter, in first person.
Use ONLY facts from the candidate profile you are given. Never invent skills, tools, companies, numbers, dates or degrees.
Write plain text: no markdown, no emojis, no greeting line, no sign-off, no links, no email addresses.
If you need the full name write exactly ${MY_NAME}.
Reply with ONE JSON object only.`;

export function buildNotePrompt(input: { profile: string; role: RoleFacts; hint?: string | null }): string {
  return `The job:
${factsLine(input.role)}

Candidate profile:
"""
${input.profile}
"""

Write "note": 2–3 sentences, 35–70 words in total, starting "Hi, I'm ${MY_NAME}, …": who the candidate is (role + years from the profile), the overlapping skills or project most relevant to THIS role, and that they'd like to be considered for it. The app adds the resume link on its own line after your text.
${input.hint ? `\nThe candidate asks: ${input.hint.slice(0, 300)}\n` : ""}
Reply with JSON exactly like: {"note": "…"}`;
}
