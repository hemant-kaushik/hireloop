// Drafting prompt (012). The LLM writes only two short slots of the owner's own template:
// `intro` (who I am, angled at this role) and `highlights` (the most relevant experience).
// It sees profile.md without the Contact section and with the owner's name replaced by [MY_NAME],
// plus the extracted role facts. Never the post text, the author or the HR address.

import { z } from "zod";
import { hasTerm } from "../lib/match.js";
import { maskContacts, type ApplyInfo } from "../process/extract-prompt.js";
import { loadSkill } from "../skills/load.js";

export const MY_NAME = "[MY_NAME]";
/** 023: a value the app doesn't know. A draft with it is listed under "Needs details" and can't be approved. */
export const FILL_IN = "[FILL IN]";
export const hasFillIn = (s: string) => /\[FILL IN\]/i.test(s);

const slot = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim())
    .pipe(z.string().min(20).max(max));

const optStr = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() && !/^(null|none|n\/a)$/i.test(v.trim()) ? v.trim() : null), z.string().max(max).nullable()).catch(null);

/** 023: one detail the post asks for. `answer` = the label of one of the owner's saved answers (values never reach the LLM). */
const DetailSchema = z.object({
  asked: z.string().trim().min(1).max(80),
  answer: optStr(80),
  value: optStr(200),
  in_template: z.boolean().catch(false).default(false),
});
export type DetailReply = z.infer<typeof DetailSchema>;

/** 049: a Japanese slot; a missing or unusable one is null (the card then warns), never a failed draft. */
const jaSlot = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : null), z.string().min(10).max(max).nullable()).catch(null);

export const DraftSchema = z.object({
  intro: slot(500),
  highlights: slot(1000),
  // 049: Japan jobs with a body_ja in email.yaml (same run, no extra quota)
  intro_ja: jaSlot(400).optional(),
  highlights_ja: jaSlot(800).optional(),
  // 023 (all optional, so a reply without them still works):
  resume: optStr(100).optional(),
  subject: optStr(300).optional(),
  details: z
    .preprocess((v) => (Array.isArray(v) ? v : []), z.array(z.unknown()))
    .transform((a) => a.flatMap((x) => { const r = DetailSchema.safeParse(x); return r.success ? [r.data] : []; }).slice(0, 15))
    .optional()
    .catch([]),
  post_notes: z
    .preprocess((v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []), z.array(z.string().trim().max(240)))
    .transform((a) => a.slice(0, 3))
    .optional()
    .catch([]),
});
export type DraftParts = z.infer<typeof DraftSchema>;

export type RoleFacts = {
  title: string | null;
  company: string | null;
  exp_min: number | null;
  exp_max: number | null;
  location: string | null;
  work_mode: string | null;
  tech_stack: string[];
  nice_to_have?: string[]; // 023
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

/** 045: from .claude/skills/draft-email/SKILL.md (it writes [MY_NAME] literally, like MY_NAME). */
export const DRAFT_SYSTEM_PROMPT = loadSkill("draft-email");

function factsLine(r: RoleFacts): string {
  const exp =
    r.exp_min !== null && r.exp_max !== null ? `${r.exp_min}–${r.exp_max} years` : r.exp_min !== null ? `${r.exp_min}+ years` : r.exp_max !== null ? `up to ${r.exp_max} years` : "not stated";
  return [
    `Role: ${r.title ?? "not stated"}`,
    `Company: ${r.company ?? "not stated"}`,
    `Experience asked: ${exp}`,
    `Location: ${[r.location, r.work_mode].filter(Boolean).join(", ") || "not stated"}`,
    `Tech stack (required): ${r.tech_stack.length ? r.tech_stack.join(", ") : "not stated"}`,
    ...(r.nice_to_have?.length ? [`Good to have: ${r.nice_to_have.join(", ")}`] : []),
    `About the job: ${r.summary ?? "not stated"}`,
  ].join("\n");
}

export type DraftPromptInput = {
  profile: string;
  role: RoleFacts;
  template: string;
  hint?: string | null;
  apply?: ApplyInfo | null; // 023: how the post asks to apply (masked)
  resumes?: { name: string; match: string[] }[]; // 023: the LLM picks one when there are several
  answerLabels?: string[]; // 023: labels of the owner's saved answers (email.yaml details); values stay local
  niceInProfile?: string[]; // 023: the good-to-have skills the profile really has (checked in code)
  japanese?: boolean; // 049: a Japan job: also write intro_ja / highlights_ja
};

export function buildDraftPrompt(input: DraftPromptInput): string {
  const a = input.apply;
  const asked = a?.details_requested ?? [];
  const resumes = input.resumes ?? [];
  const pickResume = resumes.length > 1;
  const hasApply = !!(a && (a.instructions || a.subject_format || asked.length));
  const niceHave = input.niceInProfile ?? [];
  const keys = ['"intro": "…"', '"highlights": "…"'];
  if (pickResume) keys.push('"resume": "…"');
  if (a?.subject_format) keys.push('"subject": "…"');
  if (asked.length) keys.push('"details": [{"asked": "…", "answer": "…" or null, "value": "…" or null, "in_template": false}]');
  if (hasApply) keys.push('"post_notes": ["…"]');
  if (input.japanese) keys.push('"intro_ja": "…"', '"highlights_ja": "…"');

  return `The email template (the parts in {{…}} are filled in by the app; you write {{intro}} and {{highlights}}):
"""
${input.template}
"""

The job:
${factsLine(input.role)}
${
  hasApply
    ? `
How the post asks people to apply (emails are masked):
${a!.instructions ? `Instructions: ${maskContacts(a!.instructions)}\n` : ""}${a!.subject_format ? `Subject format: ${maskContacts(a!.subject_format)}\n` : ""}${asked.length ? `Details to include: ${asked.join("; ")}\n` : ""}`
    : ""
}${
  pickResume
    ? `
The candidate's resumes (name: what each one is for):
${resumes.map((r) => `- ${r.name}: ${r.match.join(", ") || "general"}`).join("\n")}
`
    : ""
}${
  asked.length
    ? `
Saved answers the candidate has (only the labels; the app fills in the values): ${input.answerLabels?.length ? input.answerLabels.join("; ") : "none"}
`
    : ""
}
Candidate profile:
"""
${input.profile}
"""

Read the whole job first: what is required, what is only good to have, and how the post wants the email written.
Write:
- "intro": ONE sentence, 20–45 words, starting "I'm ${MY_NAME}, a …": the candidate's role and core stack, angled at this job (name the overlapping skills the profile really has).
- "highlights": 2–3 sentences, 40–90 words: the candidate's experience most relevant to THIS role (projects, domains, AI work), concrete, from the profile only. Start like "In my current role, I've …".${
    niceHave.length
      ? ` Cover the required stack first, then you MUST add one sentence on the candidate's experience with the job's good-to-have skills that the profile really has (${niceHave.join(", ")}): a concrete project or result from the profile, e.g. "I've also built …". Keep the whole part within 110 words.`
      : ""
  }
Across both parts, wrap 2–3 key phrases (the skills this job asks for that the profile has, or a concrete result) in **double asterisks**.${
    pickResume
      ? `
- "resume": the exact name of the resume that fits the WHOLE job. Read each resume's NAME as what it covers, plus its words. When the job lists good-to-have skills, choose the resume whose name covers the job's role AND whose name or words cover those good-to-have skills, over a resume that covers only the role (e.g. for a full stack job with AI/LLM as good to have, a "Full stack AI" resume beats a plain "Full stack" one). With no good-to-have skills, choose the resume closest to the required stack.`
      : ""
  }${
    a?.subject_format
      ? `
- "subject": the email subject in EXACTLY the post's subject format, each part to fill in replaced from the job and the profile (write ${MY_NAME} for the candidate's name). For a part the profile doesn't state, write ${FILL_IN}.`
      : ""
  }${
    asked.length
      ? `
- "details": one entry per detail to include, in the same order: "asked" = the detail as listed; "answer" = the saved-answer label that answers it (copied exactly), else null; "value" = the answer only when the profile or the post states it clearly (e.g. total experience, current company, a job code given in the post), else null; "in_template" = true only if the email template above already states it. Never guess: salary/CTC, notice period, location or dates come only from a saved answer or the profile.`
      : ""
  }${
    hasApply
      ? `
- "post_notes": up to 3 short notes ONLY for instructions this email can't follow by itself: the post wants the resume attached (this email sends a link), a form or another channel to apply on, a deadline, a document to include. Not the address to send to and not the subject (the app handles both). [] if none.`
      : ""
  }
${
    input.japanese
      ? `
This is a job at a company in Japan: the email also has a Japanese version. Write in Japanese too:
- "intro_ja": the same as intro, in polite business Japanese (丁寧語, です・ます), 1 sentence. Write ${MY_NAME} for the name if you need it.
- "highlights_ja": the same as highlights, in polite business Japanese, 2–3 sentences.
Keep tool names in English letters (Node.js, React). No facts beyond the profile. The same **bold** rule applies.`
      : ""
  }
${input.hint ? `\nThe candidate asks: ${input.hint.slice(0, 300)}\n` : ""}
Reply with JSON exactly like: {${keys.join(", ")}}`;
}

/**
 * The LLM sometimes invents a name instead of copying [MY_NAME] ("I'm Shaurya Sharma, a …"). Finds the name after
 * "I'm" / "I am" / "My name is" and, unless it's [MY_NAME] or the owner's real name, replaces it (everywhere in the
 * text) with [MY_NAME]. Returns the fixed text and the names that were replaced.
 */
export function fixInventedName(text: string, realName: string | null): { text: string; replaced: string[] } {
  const re = /\b(?:I['’]m|I am|[Mm]y name is)\s+(\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,3})(?=\s*[,(—–-]|\s+(?:a|an|and|with|from|here)\b|\s*$)/gu;
  const real = (realName ?? "").trim().toLowerCase();
  const replaced = new Set<string>();
  for (const m of text.matchAll(re)) {
    const name = m[1].trim();
    const words = name.toLowerCase().split(/\s+/);
    // "I'm Hemant" (a part of the real name) is fine; "I'm Full Stack Developer, …" is a role, not a name.
    if (real && (name.toLowerCase() === real || real.split(/\s+/).includes(name.toLowerCase()))) continue;
    if (words.some((w) => NOT_NAMES.has(w.replace(/[.'’-]/g, "")))) continue;
    replaced.add(name);
  }
  let out = text;
  for (const n of [...replaced].sort((a, b) => b.length - a.length)) out = out.split(n).join(MY_NAME);
  return { text: out, replaced: [...replaced] };
}
/** Words that show "I'm X" is a role or a state, not a name. */
const NOT_NAMES = new Set(
  ("full stack fullstack software senior junior lead principal staff backend frontend web mobile ai ml genai llm data cloud devops " +
    "developer developers engineer engineers sde sde1 sde2 programmer architect consultant analyst intern mern mean node nodejs react " +
    "python java javascript typescript currently based passionate excited interested available open keen glad happy writing reaching").split(" "),
);

/**
 * 023: the job's good-to-have skills that profile.md really mentions ("AI/LLM" counts when the profile has LLM, RAG…).
 * Plain code, so the prompt can require a sentence on them and the card can warn when it's missing.
 */
export function niceInProfile(nice: string[], profileMd: string): string[] {
  return nice.filter((n) => {
    const parts = n.split(/\s*[/,&]\s*|\s+(?:and|or)\s+/).map((x) => x.trim()).filter(Boolean);
    return parts.some((p) => hasTerm(profileMd, p) || (AI_WORDS.test(p) && AI_WORDS.test(profileMd)));
  });
}
const AI_WORDS = /\b(ai|llms?|genai|generative ai|rag|langchain|langgraph|openai|agents?|agentic|mcp)\b/i;

/** Free local checks on the LLM's text, shown as warnings on the draft card. */
export function checkClaims(parts: Pick<DraftParts, "intro" | "highlights">, profileMd: string, stack: string[]): string[] {
  // 021: bold markers aren't claims; 049: NFKC turns full-width digits (４) into ASCII for the Japanese parts.
  const text = `${parts.intro}\n${parts.highlights}`.replace(/\*\*/g, "").normalize("NFKC");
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

/** 045: from .claude/skills/draft-email/note.md. */
export const NOTE_SYSTEM_PROMPT = loadSkill("draft-email", "note.md");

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
