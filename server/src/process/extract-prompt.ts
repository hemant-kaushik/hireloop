// Stage 2 prompt + schema (no DB/LLM imports, so scripts can use it without opening the DB).
// Privacy: only the post text is sent, with emails and phone numbers masked. No author, no profile.
// 010: one post can list many roles (job lists), so the LLM returns `roles[]` and the rules check each one.

import { z } from "zod";
import { EMAIL_RE, extractEmails, normalizeEmail, PHONE_RE } from "../lib/text.js";

const MAX_CHARS = 6000;
export const MAX_ROLES = 20;

// Lenient field parsers: models return "" / "N/A" / "3" for null / number.
const nullish = (v: unknown) => (v === undefined || v === "" || (typeof v === "string" && /^(n\/?a|none|null|not (mentioned|specified|stated))$/i.test(v.trim())) ? null : v);
const str = (max: number) => z.preprocess(nullish, z.string().trim().max(max).nullable()).catch(null);
const yrs = z
  .preprocess((v) => {
    const n = nullish(v);
    if (typeof n === "string" && /^\d+(\.\d+)?$/.test(n.trim())) return Number(n);
    return n;
  }, z.number().min(0).max(40).nullable())
  .catch(null);
const list = (maxItems: number) =>
  z
    .preprocess((v) => (v == null ? [] : v), z.array(z.string().trim().min(1).max(80)).transform((a) => [...new Set(a)].slice(0, maxItems)))
    .catch([]);
const oneOf = <T extends string>(values: readonly T[]) =>
  z
    .preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/[\s_]+/g, "-") : nullish(v)), z.enum(values as [T, ...T[]]).nullable())
    .catch(null);
/** [1, "2", "EMAIL3", "[EMAIL4]"] → [1, 2, 3, 4] */
const refs = z
  .preprocess(
    (v) => (v == null ? [] : Array.isArray(v) ? v : [v]),
    z.array(z.unknown()).transform((a) => [
      ...new Set(
        a
          .map((x) => (typeof x === "number" ? x : typeof x === "string" ? Number(x.match(/\d+/)?.[0]) : NaN))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ]),
  )
  .catch([]);

const WORK_MODES = ["onsite", "hybrid", "remote"] as const;
const EMPLOYMENT = ["full-time", "contract", "internship", "part-time", "freelance"] as const;

const roleFields = {
  title: str(150),
  company: str(150),
  exp_min: yrs,
  exp_max: yrs,
  location: str(200),
  work_mode: oneOf(WORK_MODES),
  employment_type: oneOf(EMPLOYMENT),
  tech_stack: list(15),
  nice_to_have: list(12), // 023: "good to have" / preferred / a plus (tech_stack = required only)
  apply_url: str(500),
};
const RoleSchema = z.object({ ...roleFields, email_refs: refs });
export type Role = z.infer<typeof RoleSchema>;

/** 023: how the post wants people to apply by email. */
const ApplySchema = z
  .preprocess(
    (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}),
    z.object({
      instructions: str(600),
      subject_format: str(200),
      details_requested: z
        .preprocess((v) => (v == null ? [] : v), z.array(z.string().trim().min(1).max(60)).transform((a) => [...new Set(a)].slice(0, 15)))
        .catch([]),
    }),
  )
  .catch({ instructions: null, subject_format: null, details_requested: [] });
export type ApplyInfo = z.infer<typeof ApplySchema>;
export const NO_APPLY_INFO: ApplyInfo = { instructions: null, subject_format: null, details_requested: [] };

const RawSchema = z.object({
  // Pre-010 flat shape (one set of fields per post). Still accepted from the LLM and read from old DB rows.
  ...roleFields,
  other_titles: list(10),
  // Post level (company / apply_url double as the flat shape's fields).
  is_job_post: z.boolean(),
  is_job_seeker: z.boolean().catch(false).default(false),
  company: str(150),
  apply_url: str(500),
  summary: str(600),
  apply: ApplySchema,
  roles: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === "object") : []),
    z.array(RoleSchema),
  ),
});

export type Extraction = {
  is_job_post: boolean;
  is_job_seeker: boolean;
  company: string | null;
  apply_url: string | null;
  summary: string | null;
  apply: ApplyInfo; // 023
  roles: Role[];
};

const hasRoleData = (r: Partial<Role>) =>
  !!(r.title || r.location || r.exp_min !== null || r.exp_max !== null || r.tech_stack?.length || r.work_mode || r.employment_type);

/** Flat (pre-010) reply → roles: the main role, plus other_titles as roles sharing its fields (the old semantics). */
function normalize(raw: z.infer<typeof RawSchema>): Extraction {
  let roles = raw.roles;
  if (!roles.length) {
    const main: Role = {
      title: raw.title, company: raw.company, exp_min: raw.exp_min, exp_max: raw.exp_max, location: raw.location,
      work_mode: raw.work_mode, employment_type: raw.employment_type, tech_stack: raw.tech_stack, nice_to_have: raw.nice_to_have,
      apply_url: raw.apply_url, email_refs: [],
    };
    roles = hasRoleData(main) ? [main, ...raw.other_titles.map((t) => ({ ...main, title: t }))] : [];
  }
  return {
    is_job_post: raw.is_job_post,
    is_job_seeker: raw.is_job_seeker,
    company: raw.company,
    apply_url: raw.apply_url,
    summary: raw.summary,
    apply: raw.apply ?? NO_APPLY_INFO,
    roles: roles.slice(0, MAX_ROLES).map((r) => ({ ...r, company: r.company ?? raw.company, apply_url: r.apply_url ?? null })),
  };
}

export const ExtractionSchema = RawSchema.transform(normalize);

/**
 * What the LLM sees: emails → [EMAIL1], [EMAIL2]… numbered like posts.emails (the server regex, in order of
 * appearance), so the LLM can say which email belongs to which role without seeing an address. Phones → [PHONE].
 */
export function maskContacts(text: string): string {
  const t = text.normalize("NFKC");
  const emails = extractEmails(t);
  return t
    .replace(EMAIL_RE, (m) => {
      const n = emails.indexOf(normalizeEmail(m) ?? "");
      return n >= 0 ? `[EMAIL${n + 1}]` : "[EMAIL]";
    })
    .replace(PHONE_RE, "[PHONE]");
}

export const SYSTEM_PROMPT = `You extract structured data from one job post (a LinkedIn post or a job board listing) for a software developer who is looking for a job in India or Japan.
Reply with ONE JSON object and nothing else. Use only facts written in the post; never guess or invent. Use null when something isn't stated.
Emails in the post are replaced by numbered placeholders [EMAIL1], [EMAIL2]…, and phone numbers by [PHONE].`;

export function buildExtractPrompt(text: string): string {
  return `POST:
"""
${maskContacts(text).slice(0, MAX_CHARS)}
"""

Return this JSON object:
{
  "is_job_post": true/false — true if the author, their company or a recruiter is offering at least one job opening. Recruiter posts and job lists ("Today's openings", "Here are 10 jobs…") are job posts, even when they open with a question like "Looking for a new opportunity?" or "Looking for your next role?",
  "is_job_seeker": true/false — true ONLY if the author is looking for a job for themselves (#OpenToWork, "I am looking for opportunities", "please refer me"); then is_job_post is false. A recruiter asking readers "looking for a job?" is NOT a job seeker,
  "company": the hiring company if the whole post is for one company, else null,
  "apply_url": an http(s) link for applying that applies to the whole post, copied exactly, or null,
  "summary": at most 2 short sentences: what is offered, key requirements, anything notable,
  "apply": how the post asks people to apply by email: {
    "instructions": the post's instructions for applying (where to send, what to write, what to attach, deadlines, "mention the job code…"), in short and in the post's own words; null if the post only gives an email or link,
    "subject_format": the exact email subject the post asks for, copied as written, keeping the parts to fill in as written (e.g. "Application for Node.js Developer - <Name> - <Experience>"); null if no subject is asked for,
    "details_requested": the details the post asks applicants to include in the email or share in a format, as short labels in the post's order (e.g. ["Total experience", "Current CTC", "Expected CTC", "Notice period", "Current location"]); [] if none. Not the resume itself
  },
  "roles": one entry per distinct role offered (a single-role post has exactly one; a job list has one per listed job, at most ${MAX_ROLES}). Put roles most relevant to a software/web developer first. Each entry:
  {
    "title": the role as written, e.g. "Full Stack Developer (MERN)",
    "company": that role's company if stated, else null,
    "exp_min": minimum years of experience as a number ("3-5 yrs" → 3, "3+ yrs" → 3, "fresher"/"0-1" → 0) or null,
    "exp_max": maximum years ("3-5 yrs" → 5, "3+ yrs" → null, "fresher" → 1) or null,
    "location": that role's location(s) as written, e.g. "Noida" or "Bangalore, Pune" or "PAN India"; null if not stated,
    "work_mode": "onsite" | "hybrid" | "remote" | null,
    "employment_type": "full-time" | "contract" | "internship" | "part-time" | "freelance" | null,
    "tech_stack": up to 12 technology names REQUIRED for that role (e.g. "React", "Node.js", "PostgreSQL"); no soft skills; [] if none,
    "nice_to_have": technologies listed as good to have / preferred / a plus / bonus for that role (e.g. ["LLM", "LangChain", "RAG"]), not repeated in tech_stack; [] if none,
    "apply_url": an http(s) link for applying to THIS role, copied exactly, or null,
    "email_refs": numbers of the [EMAILn] placeholders written for THIS role (e.g. [2] for [EMAIL2]); [] if the post has one email for everything or none
  }
}
Use the same experience/location/stack for every role only when the post states them once for all roles.`;
}

/** Links must appear in the post text (same rule as emails); email refs must exist; seekers are never job posts. */
export function sanitizeExtraction(e: Extraction, text: string): Extraction {
  const cleanUrl = (url: string | null) => {
    if (!url) return null;
    const clean = url.replace(/[).,;]+$/, "");
    return /^https?:\/\//i.test(clean) && text.includes(clean) ? clean : null;
  };
  const nEmails = extractEmails(text).length;
  return {
    ...e,
    is_job_post: e.is_job_post && !e.is_job_seeker,
    apply_url: cleanUrl(e.apply_url),
    roles: e.roles.map((r) => ({ ...r, apply_url: cleanUrl(r.apply_url), email_refs: r.email_refs.filter((n) => n <= nEmails) })),
  };
}
