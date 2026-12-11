// Stage 2 prompt + schema (no DB/LLM imports, so scripts can use it without opening the DB). 045: the instructions
// are the screen-jobs skill file, and posts go in batches.
// Privacy: only the post text is sent, with emails and phone numbers masked. No author, no profile.
// 010: one post can list many roles (job lists), so the LLM returns `roles[]` and the rules check each one.

import { z } from "zod";
import { EMAIL_RE, extractEmails, normalizeEmail, PHONE_RE } from "../lib/text.js";
import { loadSkill } from "../skills/load.js";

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

/** 045: the screen-jobs skill (.claude/skills/screen-jobs/SKILL.md): rules, the batch format and every field. */
export const SYSTEM_PROMPT = loadSkill("screen-jobs");

/** One screening call: posts P1…Pn, each masked and cut like before (MAX_CHARS). */
export function buildScreenPrompt(texts: string[]): string {
  const blocks = texts.map((t, i) => `=== POST P${i + 1} ===\n"""\n${maskContacts(t).slice(0, MAX_CHARS)}\n"""`);
  const ids = texts.map((_, i) => `P${i + 1}`).join(", ");
  return `${blocks.join("\n\n")}\n\nReturn {"posts": [...]} with one entry for each of these ${texts.length} post(s): ${ids}.`;
}

/** The reply of one screening call; each entry is checked with ExtractionSchema on its own. A bare array is accepted. */
export const ScreenBatchSchema = z.preprocess(
  (v) => (Array.isArray(v) ? { posts: v } : v),
  z.object({ posts: z.array(z.unknown()) }),
);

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
