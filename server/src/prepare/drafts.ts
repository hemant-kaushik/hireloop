// Email drafts (012): one per matched post (its best role), in the owner's template from profile/email.yaml.
// The LLM fills two slots (intro, highlights); everything else (greeting, resume link, signature, recipient)
// is filled here. Nothing is sent from this file: approved drafts wait for the sender (013).
// Every action is logged to `events`.

import { db } from "../db/index.js";
import { loadEmailSettings, placeholdersIn, type DetailAnswer, type EmailSettings, type Placeholder, type Resume } from "../lib/email-settings.js";
import { balanceBold } from "../lib/email-format.js";
import { logEvent } from "../lib/events.js";
import { findTerms, hasTerm } from "../lib/match.js";
import { contactFromProfile, loadProfile, type Contact } from "../lib/profile.js";
import { normalizeEmail } from "../lib/text.js";
import { askClaude } from "../skills/claude.js";
import {
  buildDraftPrompt, checkClaims, DRAFT_SYSTEM_PROMPT, DraftSchema, FILL_IN, fixInventedName, hasFillIn, MY_NAME, niceInProfile, profileForLlm,
  type DetailReply, type DraftParts, type RoleFacts,
} from "./draft-prompt.js";
import { NO_APPLY_INFO, type ApplyInfo } from "../process/extract-prompt.js";
import { rowToExtraction, type JobRow } from "../process/job-row.js";
import type { RoleResult } from "../process/rules.js";
import { tailoringOn } from "./resume/source.js";
import { attachmentsOnDisk, enqueueDocs, isJapan, onTicksChanged, readyAttachments, resumeBlock, tickedKinds, type DocKind } from "./resume/store.js";
import { checkResumeJa } from "./resume/ja-source.js";

const DAY = 86_400_000;

/** Post statuses an email can be written for: matched, phone (022: call + email when the post has both), contract (025). */
export const EMAILABLE = ["matched", "phone", "contract"];
/** SQL: this post (alias `a`) can get an email draft: matched, or phone / contract with an email for its best role. */
export const EMAILABLE_SQL = (a: string) =>
  `(${a}.status = 'matched' OR (${a}.status IN ('phone', 'contract') AND EXISTS (SELECT 1 FROM jobs jd WHERE jd.post_id = ${a}.id
     AND json_array_length(json_extract(jd.role_results, '$[' || COALESCE(jd.best_role, 0) || '].emails')) > 0)))`;
/** SQL: this post needs an email draft now: emailable and you accepted it (025: nothing is drafted before that). */
export const DRAFTABLE_SQL = (a: string) => `(${a}.decision = 'accepted' AND ${EMAILABLE_SQL(a)})`;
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
  resume_mode: "link" | "attach"; // 039
  attachments: string | null; // JSON, frozen at approval
};

type PostRow = { id: number; author: string | null; author_headline: string | null; emails: string; status: string; text: string };

const q = {
  post: db.prepare("SELECT id, author, author_headline, emails, status, text FROM posts WHERE id = ?"),
  job: db.prepare("SELECT * FROM jobs WHERE post_id = ?"),
  draft: db.prepare("SELECT * FROM drafts WHERE id = ?"),
  byRole: db.prepare("SELECT * FROM drafts WHERE post_id = ? AND role_index = ? AND kind = 'email'"),
  pending: db.prepare(
    `SELECT p.id FROM posts p JOIN jobs j ON j.post_id = p.id
     WHERE ${DRAFTABLE_SQL("p")} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)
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
                        warnings, edited, provider, model, created_at, updated_at, resume_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`),
  del: db.prepare("DELETE FROM drafts WHERE id = ?"),
};

// ---------- pure helpers (exported for tests) ----------

// ---------- greeting from the HR email (021) ----------

/** Words in an address that aren't a person's name. */
const GENERIC = new Set(
  (
    "hr hrd hrs hrm hrbp human resource resources humanresources career careers job jobs hiring hire hires recruit recruits recruiter recruiters " +
    "recruitment recruiting talent talents acquisition ta people peopleops info contact contacts admin support team teams resume resumes cv cvs apply " +
    "applications application mail email emails office hello hi connect work opportunity opportunities opening openings staffing placement placements " +
    "sales marketing enquiry enquiries query queries official noreply no reply business tech it dev developer developers engineering india global " +
    "corporate management manager lead head ops operations intern interns internship campus onboarding join joinus us our the company group services " +
    "solutions accounts account finance payroll desk helpdesk care service new web online digital mgr exec executive associate sr senior junior jr " +
    "consultant consultants partner partners network networks bd " +
    // tech words used as mailbox names (node@, react.jobs@, devops@…)
    "node nodejs react reactjs angular vue java python php golang go ruby rails dotnet net js javascript typescript frontend backend fullstack " +
    "mern mean devops sde sdet qa test testing data cloud aws ai ml design designer ui ux android ios flutter mobile app apps product software"
  ).split(" "),
);
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|rediffmail|rediff|icloud|me|aol|proton|protonmail|zoho|zohomail|gmx|mail)$/;
/** Two leading consonants that a first name can start with (pr-iya, sh-weta…). Others look like an initial + surname (psharma). */
const ONSETS = new Set("bh bl br ch cl dh dr fl fr gh gl gr jh kh kl kr ph pl pr sh sm sn sr st sw th tr vr".split(" "));

/** True if the word is made only of generic words: "hrteam", "talentacquisition", "careersindia". */
function allGeneric(w: string): boolean {
  const ok: boolean[] = [true];
  for (let i = 1; i <= w.length; i++) {
    ok[i] = false;
    for (let j = Math.max(0, i - 16); j < i && !ok[i]; j++) ok[i] = ok[j] && GENERIC.has(w.slice(j, i));
  }
  return ok[w.length];
}

const looksLikeFirstName = (w: string) =>
  /^[a-z]{3,12}$/.test(w) && /[aeiouy]/.test(w) && (/^[aeiouy]|^[^aeiouy][aeiouy]/.test(w) || ONSETS.has(w.slice(0, 2)));
const cap = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase();

/**
 * The first name in an HR email address, or "" when it has none (the email then starts "Hi,").
 * priya.sharma@x.com → "Priya"; hr.priya@x.com → "Priya"; hr@ / careers@ / talent.acquisition@ / acme@acme.com → "".
 * A single word (priyasharma@) uses a name from the post or author it starts with; else a short first-name-like word.
 * Never the LinkedIn poster's name on its own: the poster and the HR contact are often different people.
 */
export function greetingFromEmail(email: string | null, opts: { text?: string | null; author?: string | null; company?: string | null } = {}): string {
  if (!email || !email.includes("@")) return "";
  const [localRaw, domain = ""] = email.toLowerCase().split("@");
  const local = localRaw.replace(/\+.*$/, "");
  const labels = domain.split(".").slice(0, -1).filter((l) => l.length >= 3 && !["co", "com", "org", "net"].includes(l));
  const companyWords = (opts.company ?? "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3);
  const isCompany = (w: string) =>
    companyWords.some((c) => c === w || (c.length >= 4 && w.startsWith(c))) ||
    (!labels.some((l) => FREE_MAIL.test(l)) && labels.some((l) => (w.length >= 3 && l.includes(w)) || (l.length >= 4 && w.includes(l))));
  const skip = (w: string) => GENERIC.has(w) || allGeneric(w) || isCompany(w);

  const tokens = local.split(/[._\-]+|\d+/).filter(Boolean);
  if (!tokens.length) return "";

  if (tokens.length > 1) {
    // The first word that isn't generic is the first name, unless an initial comes before it (a.sharma → a surname).
    for (const t of tokens) {
      if (skip(t)) continue;
      if (t.length <= 2) return "";
      return /^[a-z]{3,15}$/.test(t) ? cap(t) : "";
    }
    return "";
  }

  const w = tokens[0];
  if (skip(w) || !/^[a-z]+$/.test(w)) return "";
  // A name written in the post or the author's name that the address starts with: priyasharma + "Priya Sharma" → Priya.
  const names = `${opts.author ?? ""} ${opts.text ?? ""}`.match(/\b[A-Z][a-z]{2,14}\b/g) ?? [];
  const known = names
    .map((n) => n.toLowerCase())
    .filter((n) => w.startsWith(n) && !GENERIC.has(n) && !isCompany(n))
    .sort((a, b) => b.length - a.length)[0];
  if (known) return cap(known);
  return w.length <= 8 && looksLikeFirstName(w) ? cap(w) : "";
}

/**
 * The resume whose `match` words appear most in the role's title + required stack (2 points each) and its
 * good-to-have skills (1 point each, 023); ties → the first in the list. Used when the LLM doesn't pick one.
 */
export function pickResume(resumes: Resume[], role: Pick<RoleFacts, "title" | "tech_stack" | "nice_to_have">): Resume {
  const required = [role.title ?? "", ...role.tech_stack].join("\n");
  const extra = (role.nice_to_have ?? []).join("\n");
  let best = resumes[0];
  let bestN = 0;
  for (const r of resumes) {
    const n = 2 * findTerms(required, r.match).length + findTerms(extra, r.match).length;
    if (n > bestN) [best, bestN] = [r, n];
  }
  return best;
}

/** Words and two-word phrases of a resume name: "Full stack AI" → full, stack, ai, full stack, stack ai. */
function nameTerms(name: string): string[] {
  const w = name.toLowerCase().split(/[^a-z0-9.#]+/).filter((x) => x.length >= 2);
  return [...new Set([...w, ...w.slice(1).map((x, i) => `${w[i]} ${x}`)])];
}

/**
 * 023: a job with good-to-have skills gets the resume whose NAME covers the job title and whose name or `match`
 * words cover the most good-to-have skills ("Full stack AI" for a Full Stack (MERN) job with AI/LLM as good to have).
 * Undefined when no resume does: then the LLM's pick, then pickResume, decide. Plain code, so it's the same every time.
 */
export function pickCombinedResume(resumes: Resume[], role: Pick<RoleFacts, "title" | "tech_stack" | "nice_to_have">): Resume | undefined {
  let nice = (role.nice_to_have ?? []).join("\n");
  if (!nice || !role.title) return undefined;
  if (AI_FAMILY.test(nice)) nice += "\nAI"; // "LLM" / "RAG" / "GenAI" good to have → an "… AI" resume covers it
  const required = [role.title, ...role.tech_stack].join("\n");
  let best: { r: Resume; nice: number; req: number } | undefined;
  for (const r of resumes) {
    if (!findTerms(role.title, nameTerms(r.name)).length) continue; // the name must cover the role itself
    const terms = [...new Set([...r.match, ...nameTerms(r.name)])];
    const n = findTerms(nice, terms).length;
    if (!n) continue;
    const req = findTerms(required, terms).length;
    if (!best || n > best.nice || (n === best.nice && req > best.req)) best = { r, nice: n, req };
  }
  return best?.r;
}

const AI_FAMILY = /\b(ai|ml|llms?|genai|gen ai|generative ai|rag|langchain|langgraph|openai|gpt|agents?|agentic|mcp|machine learning|nlp|vector db)\b/i;

/** Notes that only repeat what the app already does (send to the address, use the subject) aren't worth a warning. */
const NOISE_NOTE = /^(?!.*\b(attach|pdf|docx?|form|portal|deadline|before|by \d|whatsapp|link|apply (on|via|at)|google|call)\b).*\b(send|email|mail|share)\b.*\b(resume|cv)\b|subject/i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The resume the LLM named (023), if it exists in email.yaml. */
export const resumeNamed = (resumes: Resume[], name: string | null | undefined): Resume | undefined =>
  name ? resumes.find((r) => norm(r.name) === norm(name)) : undefined;

/**
 * 023: the `**Label:** value` lines for the details the post asks for, in the post's order.
 * Value: your saved answer (email.yaml `details`, matched by the LLM's label or the same label), else a value the LLM
 * read from the profile or the post, else [FILL IN]. Details the template already states are left out.
 */
export function detailLines(asked: string[], replies: DetailReply[], answers: DetailAnswer[], myName = "") {
  const lines: string[] = [];
  const missing: string[] = [];
  const llmValues: string[] = [];
  asked.forEach((label, i) => {
    const r = replies.find((x) => norm(x.asked) === norm(label)) ?? (replies[i] && !asked.some((l) => norm(l) === norm(replies[i].asked)) ? replies[i] : undefined);
    if (r?.in_template) return;
    const saved = (r?.answer ? answers.find((a) => norm(a.label) === norm(r.answer!)) : undefined) ?? answers.find((a) => norm(a.label) === norm(label));
    let value = saved?.value ?? null;
    if (!value && r?.value && !hasFillIn(r.value)) {
      value = r.value.replaceAll(MY_NAME, myName).trim() || null;
      if (value) llmValues.push(value);
    }
    if (!value) {
      value = FILL_IN;
      missing.push(label);
    }
    lines.push(`**${label}:** ${value}`);
  });
  return { lines, missing, llmValues };
}

/** A template without {{details}} gets it right after the {{highlights}} line (else before the resume link / signature). */
export function withDetailsSlot(template: string): string {
  if (placeholdersIn(template).includes("details")) return template;
  const lines = template.split("\n");
  const at = (p: string) => lines.findIndex((l) => placeholdersIn(l).includes(p));
  const h = at("highlights");
  if (h >= 0) lines.splice(h + 1, 0, "", "{{details}}");
  else {
    const before = [at("resume_link"), at("signature")].find((i) => i >= 0);
    if (before !== undefined) lines.splice(before, 0, "{{details}}", "");
    else lines.push("", "{{details}}");
  }
  return lines.join("\n");
}

/** Name, title, phone (021: no LinkedIn/GitHub links). */
export function signatureFor(c: Contact, title: string | null): string {
  return [c.name, title, c.phone].filter(Boolean).join("\n");
}

type Values = Record<Placeholder, string>;

/** 039: {{resume_attached}} is filled when the tailored PDFs are attached; empty (line dropped) when the email links the resume. */
/**
 * 050: {{resume_attached}} names the ticked documents. English: "I've attached my resume and CV." / "my CV." /
 * "my resume, along with my 履歴書 (rirekisho) and 職務経歴書 (shokumu keirekisho) in Japanese."
 */
export function attachedLineEn(kinds: readonly DocKind[]): string {
  const en = [kinds.includes("resume_en") && "resume", kinds.includes("cv_en") && "CV"].filter(Boolean).join(" and ");
  const ja = [kinds.includes("rirekisho") && "履歴書 (rirekisho)", kinds.includes("shokumu") && "職務経歴書 (shokumu keirekisho)"].filter(Boolean).join(" and ");
  if (!en && !ja) return "";
  if (!ja) return `I've attached my ${en}.`;
  return en ? `I've attached my ${en}, along with my ${ja} in Japanese.` : `I've attached my ${ja} in Japanese.`;
}
/** 050: the Japanese version: 履歴書・職務経歴書・英文レジュメ・英文CVを添付いたします。(the ticked ones only). */
export function attachedLineJa(kinds: readonly DocKind[]): string {
  const names: Record<DocKind, string> = { rirekisho: "履歴書", shokumu: "職務経歴書", resume_en: "英文レジュメ", cv_en: "英文CV" };
  const list = (["rirekisho", "shokumu", "resume_en", "cv_en"] as DocKind[]).filter((k) => kinds.includes(k)).map((k) => names[k]);
  return list.length ? `${list.join("・")}を添付いたします。` : "";
}

/** 049: between the Japanese and the English version of a Japan email. */
export const JA_SEPARATOR = "――――――――――――";

/** 049: a Japan job whose email has a Japanese version (email.yaml body_ja). */
export const bilingual = (settings: EmailSettings, postId: number) => !!settings.body_ja && isJapan(postId);

/** Placeholders whose line is kept when empty: "Hi {{hr_name}}," → "Hi," (021). */
const KEEP_LINE: string[] = ["hr_name"];

/** Fills {{placeholders}}. A line with an empty placeholder is dropped (except the greeting); blank-line runs collapse. */
export function renderTemplate(template: string, values: Values): string {
  return template
    .split("\n")
    .filter((line) => !placeholdersIn(line).some((p) => !KEEP_LINE.includes(p) && !(values[p as Placeholder] ?? "").trim()))
    .join("\n")
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => values[k as Placeholder] ?? "")
    .replace(/^(Hi|Hello|Dear)[ \t]+([,!.:])/im, "$1$2") // "Hi ," → "Hi,"
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Puts a new name in the greeting line ("Hi Priya," ⇄ "Hi,"). Returns the body unchanged if there's no Hi/Hello/Dear line. */
export function setGreeting(body: string, oldName: string, newName: string): string {
  const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^(Hi|Hello|Dear)${oldName ? `\\s+${esc}` : ""}(?=[ \\t]*[,!.:]|[ \\t]*$)`, "im");
  return body.replace(re, (_m, hi: string) => (newName ? `${hi} ${newName}` : hi));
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

export type Target = {
  post: PostRow;
  role: RoleFacts;
  roleIndex: number;
  emails: string[];
  company: string | null;
  fits: RoleResult[];
  apply: ApplyInfo; // 023
};

/** The role an email (matched or phone, 022) or a note (no_email, 013) is written for. */
export function targetFor(postId: number, roleIndex?: number, purpose: "email" | "no_email" = "email"): Target {
  const post = q.post.get(postId) as PostRow | undefined;
  if (!post) throw new DraftError(404, "Post not found");
  if (purpose === "email" ? !EMAILABLE.includes(post.status) : post.status !== "no_email") {
    throw new DraftError(400, purpose === "email" ? `Only matched or phone posts get drafts (this one is ${post.status})` : `Notes are for Apply-manually posts (this one is ${post.status})`);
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
    apply: ex.apply ?? NO_APPLY_INFO,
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

/** The greeting name for a draft to this address (021): from the address, helped by names written in the post. */
const hrNameFor = (to: string, post: Pick<PostRow, "author" | "text"> | undefined, company?: string | null) =>
  greetingFromEmail(to, { text: post?.text, author: post?.author, company });

function compose(ctx: Ctx, t: Target, llmParts: DraftParts, resume: Resume, hrName: string, mode: DraftRow["resume_mode"]) {
  const name = ctx.contact.name ?? "";
  // The LLM never sees your name; if it made one up instead of writing [MY_NAME], put [MY_NAME] back (→ your name).
  const fixedIntro = fixInventedName(llmParts.intro, ctx.contact.name);
  const fixedHighlights = fixInventedName(llmParts.highlights, ctx.contact.name);
  const parts: DraftParts = { ...llmParts, intro: fixedIntro.text, highlights: fixedHighlights.text };
  const invented = [...new Set([...fixedIntro.replaced, ...fixedHighlights.replaced])];
  const fill = (s: string, as = name) => balanceBold(s.replaceAll(MY_NAME, as).trim()); // 021: LLM may bold key phrases
  // 049: a Japan job: the Japanese version first. Three PDFs when its Japanese documents are (or will be) made.
  const ja = bilingual(ctx.settings, t.post.id);
  const kinds = mode === "attach" ? tickedKinds(t.post.id, t.roleIndex) : []; // 050: the sentence names the ticked documents
  const nameJa = (ja && checkResumeJa().source?.name) || name;
  // 023: the details the post asks for, and its subject format.
  const d = detailLines(t.apply.details_requested, parts.details ?? [], ctx.settings.details, name);
  const llmSubject = t.apply.subject_format && parts.subject ? parts.subject.replaceAll(MY_NAME, name).replace(/\s+/g, " ").trim() : "";
  const postSubject = llmSubject && llmSubject.length <= 200 ? llmSubject : "";
  const values: Values = {
    hr_name: hrName,
    my_name: name,
    role: t.role.title ?? "the open role",
    company: t.company ?? "",
    intro: fill(parts.intro),
    highlights: fill(parts.highlights),
    details: d.lines.join("\n"),
    relevant_experience: resume.relevant_experience ?? "",
    resume_stack: resume.stack ?? "",
    resume_link: mode === "attach" ? "" : resume.link, // 039: an empty value drops the template line
    resume_attached: attachedLineEn(kinds), // 039: only when the PDFs go with the email
    signature: signatureFor(ctx.contact, ctx.settings.title),
    intro_ja: ja && parts.intro_ja ? fill(parts.intro_ja, nameJa) : "",
    highlights_ja: ja && parts.highlights_ja ? fill(parts.highlights_ja, nameJa) : "",
    my_name_ja: nameJa,
  };
  const valuesJa: Values = { ...values, resume_attached: attachedLineJa(kinds) };
  const warnings = checkClaims(parts, ctx.profileMd, t.role.tech_stack);
  if (ja) {
    if (!parts.intro_ja && !parts.highlights_ja) warnings.push("Claude didn't write the Japanese parts ({{intro_ja}}, {{highlights_ja}}): Regenerate, or write them in the Japanese version yourself.");
    else warnings.push(...checkClaims({ intro: parts.intro_ja ?? "", highlights: parts.highlights_ja ?? "" }, ctx.profileMd, t.role.tech_stack).map((w) => `Japanese: ${w}`));
  }
  if (invented.length) {
    warnings.unshift(`The LLM wrote the name ${invented.map((n) => `"${n}"`).join(", ")} instead of yours; it was replaced with ${name || "your name"}. Check the intro.`);
  }
  if (d.missing.length) {
    warnings.unshift(`The post asks for ${d.missing.join(", ")}: replace each ${FILL_IN} before approving (or add them under \`details:\` in email.yaml).`);
  }
  if (t.apply.subject_format && !postSubject) warnings.push(`The post asks for this subject format: "${t.apply.subject_format}". Check the subject.`);
  // Numbers in values the LLM wrote (details, subject) must come from the profile or the post's own instructions.
  const known = [ctx.profileMd, t.apply.instructions, t.apply.subject_format, t.role.title, t.company].filter(Boolean).join("\n");
  const knownNums = new Set(known.match(/\d+(?:\.\d+)?/g) ?? []);
  const newNums = [...new Set([...d.llmValues, postSubject].join("\n").match(/\d+(?:\.\d+)?/g) ?? [])].filter((n) => !knownNums.has(n));
  if (newNums.length) warnings.push(`Number(s) ${newNums.join(", ")} in the details or subject aren't in profile.md or the post; check them.`);
  for (const n of parts.post_notes ?? []) if (!NOISE_NOTE.test(n)) warnings.push(`The post says: ${n}`);
  // 023: good-to-have skills you have should be in the email; say so when the LLM left them out.
  const have = niceInProfile(t.role.nice_to_have ?? [], ctx.profileMd);
  const text = `${parts.intro}\n${parts.highlights}`;
  const mentioned = (n: string) => n.split(/\s*[/,&]\s*|\s+(?:and|or)\s+/).some((p) => p.trim() && (hasTerm(text, p.trim()) || (/^ai$/i.test(p.trim()) && /\b(ai|llms?|rag|genai|agents?)\b/i.test(text))));
  if (have.length && !have.some(mentioned)) {
    warnings.push(`The post lists ${have.join(", ")} as good to have and your profile has it, but the email doesn't mention it: Regenerate or add a line.`);
  }
  const english = renderTemplate(d.lines.length ? withDetailsSlot(ctx.settings.body) : ctx.settings.body, values);
  return {
    subject: postSubject || (ja && ctx.settings.subject_ja ? renderSubject(ctx.settings.subject_ja, valuesJa) : renderSubject(ctx.settings.subject, values)),
    body: ja ? `${renderTemplate(ctx.settings.body_ja!, valuesJa)}\n\n${JA_SEPARATOR}\n\n${english}` : english,
    warnings,
  };
}

async function writeParts(ctx: Ctx, t: Target, hint: string | null) {
  const res = await askClaude({
    job: "draft",
    system: DRAFT_SYSTEM_PROMPT,
    prompt: buildDraftPrompt({
      profile: profileForLlm(ctx.profileMd, ctx.contact.name),
      role: t.role,
      template: ctx.settings.body,
      hint,
      apply: t.apply,
      resumes: ctx.settings.resumes.map((r) => ({ name: r.name, match: r.match })),
      answerLabels: ctx.settings.details.map((a) => a.label), // labels only: the values never leave the laptop
      niceInProfile: niceInProfile(t.role.nice_to_have ?? [], ctx.profileMd),
      japanese: bilingual(ctx.settings, t.post.id), // 049: same run, no extra quota
    }),
    schema: DraftSchema,
    postId: t.post.id,
  });
  return res;
}

/**
 * 023: the resume the app picks: one covering the role + its good-to-have skills (plain code), else the LLM's pick
 * (it reads the whole job), else the most `match` words. Stored as parts.resume so a later hand pick can be told apart.
 */
function autoResume(ctx: Ctx, t: Target, parts: DraftParts): Resume {
  const all = ctx.settings.resumes;
  return pickCombinedResume(all, t.role) ?? resumeNamed(all, parts.resume) ?? pickResume(all, t.role);
}

// ---------- actions ----------

export const getDraft = (id: number) => q.draft.get(id) as DraftRow | undefined;
export const pendingDraftIds = (): number[] => (q.pending.all() as { id: number }[]).map((r) => r.id);

/**
 * Drafts one post (its best role, or `roleIndex`): 1 Claude run, or none if the address was contacted recently
 * (stored as `skipped`). Throws DraftError / ClaudeUnavailableError / settings errors (045: no fallback).
 */
export async function createDraft(postId: number, roleIndex?: number): Promise<DraftRow> {
  const ctx = loadCtx();
  const t = targetFor(postId, roleIndex);
  setDecision(postId, "accepted", "drafted"); // 025: drafting a post (or another of its roles) means you want it
  const existing = q.byRole.get(postId, t.roleIndex) as DraftRow | undefined;
  if (existing && existing.status !== "skipped") throw new DraftError(409, `Already drafted (draft #${existing.id}, ${existing.status})`);
  const to = t.emails.map(normalizeEmail).find(Boolean);
  if (!to) throw new DraftError(400, "No email address for this role: apply manually");

  const now = Date.now();
  const resume = pickCombinedResume(ctx.settings.resumes, t.role) ?? pickResume(ctx.settings.resumes, t.role); // used as is when skipped (no LLM)
  const hrName = hrNameFor(to, t.post, t.company);
  const skip = recontactReason(to, ctx.days, existing?.id);
  if (skip) {
    if (existing) {
      db.prepare("UPDATE drafts SET skip_reason = ?, updated_at = ? WHERE id = ?").run(skip, now, existing.id);
      return getDraft(existing.id)!;
    }
    const { lastInsertRowid } = q.insert.run(postId, t.roleIndex, t.role.title, to, "", "", "skipped", skip, resume.name, hrName, "{}", "[]", null, null, now, now, "link");
    logEvent(postId, "draft_skipped", { to, reason: skip });
    return getDraft(Number(lastInsertRowid))!;
  }
  if (existing) q.del.run(existing.id); // was skipped, the address is free now: draft it for real

  const res = await writeParts(ctx, t, null);
  const chosen = autoResume(ctx, t, res.data);
  const mode = tailoringOn() ? "attach" : "link";
  const c = compose(ctx, t, res.data, chosen, hrName, mode);
  const { lastInsertRowid } = q.insert.run(
    postId, t.roleIndex, t.role.title, to, c.subject, c.body, "drafted", null, chosen.name, hrName, JSON.stringify({ ...res.data, resume: chosen.name }),
    JSON.stringify(c.warnings), res.provider, res.model, now, now, mode,
  );
  logEvent(postId, "draft_created", {
    draft: Number(lastInsertRowid), role: t.role.title, to, resume: chosen.name, llm_resume: res.data.resume ?? null,
    details_missing: hasFillIn(`${c.subject}\n${c.body}`) || undefined, provider: res.provider, model: res.model, warnings: c.warnings.length,
  });
  if (mode === "attach") enqueueDocs(postId, t.roleIndex); // 038/050: the ticked documents are prepared in the background
  return getDraft(Number(lastInsertRowid))!;
}

function mustBe(id: number, statuses: string[]): DraftRow {
  const d = getDraft(id);
  if (!d) throw new DraftError(404, "Draft not found");
  if (!statuses.includes(d.status)) throw new DraftError(409, `Draft is ${d.status}`);
  return d;
}

/** New intro/highlights from Claude (1 run), optionally steered by a hint. Replaces manual edits. */
export async function regenerateDraft(id: number, hint: string | null): Promise<DraftRow> {
  const d = mustBe(id, ["drafted"]);
  if (d.kind === "followup") throw new DraftError(400, "Follow-ups use your template from email.yaml: edit the text instead.");
  const ctx = loadCtx();
  const t = targetFor(d.post_id, d.role_index);
  const current = ctx.settings.resumes.find((r) => r.name === d.resume);
  // 023: keep a resume you picked by hand; otherwise take the LLM's new pick.
  const old = JSON.parse(d.parts || "{}") as Partial<DraftParts>;
  // What the app chose last time (stored in parts since 023); a different current resume means you picked it by hand.
  const autoPicked = (old.resume ? resumeNamed(ctx.settings.resumes, old.resume) : pickResume(ctx.settings.resumes, t.role))?.name ?? null;
  const h = hint?.trim().slice(0, 300) || null;
  const res = await writeParts(ctx, t, h);
  const auto = autoResume(ctx, t, res.data);
  const resume = current && current.name !== autoPicked ? current : auto;
  const c = compose(ctx, t, res.data, resume, d.hr_name ?? "", d.resume_mode);
  db.prepare(
    `UPDATE drafts SET subject = ?, body = ?, parts = ?, warnings = ?, edited = 0, hint = ?, resume = ?, provider = ?, model = ?, updated_at = ?
     WHERE id = ?`,
  ).run(c.subject, c.body, JSON.stringify({ ...res.data, resume: auto.name }), JSON.stringify(c.warnings), h, resume.name, res.provider, res.model, Date.now(), id);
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
  let hrName = d.hr_name ?? "";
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
      const c = compose(ctx, t, JSON.parse(d.parts) as DraftParts, next, hrName, d.resume_mode);
      [subject, body] = [c.subject, c.body];
    } else if (prev) {
      body = body.replaceAll(prev.link, next.link);
      if (prev.relevant_experience && next.relevant_experience) body = body.replaceAll(prev.relevant_experience, next.relevant_experience);
      if (prev.stack && next.stack) body = body.replaceAll(prev.stack, next.stack);
    }
    resumeName = next.name;
    changed.push("resume");
  }
  // Greeting (021): typed by hand (may be empty → "Hi,"), or re-read from a new To address if it was never typed.
  let nextName: string | null = null;
  if (typeof input.hr_name === "string") nextName = input.hr_name.trim().slice(0, 60);
  else if (to !== d.to_email) {
    const post = q.post.get(d.post_id) as PostRow | undefined;
    const job = q.job.get(d.post_id) as JobRow | undefined;
    const company = job ? (rowToExtraction(job).roles[d.role_index]?.company ?? rowToExtraction(job).company) : null;
    if ((d.hr_name ?? "") === hrNameFor(d.to_email, post, company)) nextName = hrNameFor(to, post, company);
  }
  if (nextName !== null && nextName !== (d.hr_name ?? "")) {
    body = setGreeting(body, d.hr_name ?? "", nextName);
    hrName = nextName;
    changed.push("hr_name");
  }
  if (!changed.length) return d;
  if (changed.includes("body") || changed.includes("subject")) edited = true;
  db.prepare("UPDATE drafts SET to_email = ?, subject = ?, body = ?, resume = ?, hr_name = ?, edited = ?, updated_at = ? WHERE id = ?").run(
    to, subject, body, resumeName, hrName, edited ? 1 : 0, Date.now(), id,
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
  if (post && !EMAILABLE.includes(post.status)) return `This post is now ${post.status.replace(/_/g, " ")}; reject this draft or re-check the post.`;
  const { preferences } = loadProfile();
  return recontactReason(d.to_email, preferences.send.recontact_after_days, d.id);
}

/** 039: the PDF(s) an attach-mode draft is approved with (049: three for a Japan job). A follow-up repeats the first email's files. */
function filesFor(d: DraftRow) {
  if (d.kind === "followup") {
    const files = attachmentsOnDisk(d.attachments);
    if (!files) throw new DraftError(409, "The resume attached to the first email is missing.");
    return files;
  }
  const why = resumeBlock(d.post_id, d.role_index);
  if (why) throw new DraftError(409, why);
  return readyAttachments(d.post_id, d.role_index)!;
}

/** 039: a draft in To review that links the resume switches to attaching a tailored PDF. */
export function attachInstead(id: number): DraftRow {
  const d = mustBe(id, ["drafted"]);
  if (d.kind !== "email") throw new DraftError(400, "A follow-up repeats what the first email had.");
  if (!tailoringOn()) throw new DraftError(409, "Check profile/resume.yaml first and set `checked: true` (Setup page).");
  if (d.resume_mode === "attach") return d;
  const settings = loadEmailSettings();
  const links = settings.resumes.map((r) => r.link);
  // The link line goes; if the template has {{resume_attached}}, its sentence takes the first link line's place.
  const line = attachedLineEn(tickedKinds(d.post_id, d.role_index));
  const say = placeholdersIn(settings.body).includes("resume_attached") && !d.body.includes(line);
  let replaced = false;
  const body = d.body
    .split("\n")
    .flatMap((l) => {
      if (!links.some((x) => l.includes(x))) return [l];
      if (say && !replaced) return (replaced = true), [line];
      return [];
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  db.prepare("UPDATE drafts SET resume_mode = 'attach', body = ?, updated_at = ? WHERE id = ?").run(body, Date.now(), id);
  logEvent(d.post_id, "draft_attach_mode", { draft: id });
  return getDraft(id)!;
}

/** Approve = ready for the sender (013). Re-checks the re-contact rule against other approved/sent drafts. */
export function approveDraft(id: number): DraftRow {
  const d = mustBe(id, ["drafted"]);
  if (!d.subject.trim() || !d.body.trim()) throw new DraftError(400, "Subject and body can't be empty");
  if (hasFillIn(`${d.subject}\n${d.body}`)) throw new DraftError(400, `Replace every ${FILL_IN} with your answer first (the post asks for those details).`);
  const why = queueBlock(d);
  if (why) throw new DraftError(409, why);
  const files = d.resume_mode === "attach" ? filesFor(d) : null;
  const now = Date.now();
  db.prepare("UPDATE drafts SET status = 'approved', approved_at = ?, attachments = ?, updated_at = ? WHERE id = ?").run(now, files && JSON.stringify(files), now, id);
  logEvent(d.post_id, "draft_approved", { draft: id, to: d.to_email, edited: d.edited === 1, ...(files && { attached: files.map((f) => f.path) }) });
  return getDraft(id)!;
}

export function rejectDraft(id: number): DraftRow {
  const d = mustBe(id, ["drafted", "approved", "failed"]);
  db.prepare("UPDATE drafts SET status = 'rejected', approved_at = NULL, updated_at = ? WHERE id = ?").run(Date.now(), id);
  logEvent(d.post_id, "draft_rejected", { draft: id, was: d.status });
  // 025: no other email of this post is still alive → the post moves to Rejected on Posts.
  const live = db
    .prepare("SELECT 1 FROM drafts WHERE post_id = ? AND kind = 'email' AND status NOT IN ('rejected') LIMIT 1")
    .get(d.post_id);
  if (d.kind === "email" && !live) setDecision(d.post_id, "rejected", "email rejected");
  return getDraft(id)!;
}

export type Decision = "accepted" | "rejected";

/** 025: your Accept / Reject on a post (null = undecided). Logged to events when it changes. Returns true if it changed. */
export function setDecision(postId: number, decision: Decision | null, why: string): boolean {
  const cur = db.prepare("SELECT decision FROM posts WHERE id = ?").get(postId) as { decision: string | null } | undefined;
  if (!cur || cur.decision === decision) return false;
  db.prepare("UPDATE posts SET decision = ?, decided_at = ? WHERE id = ?").run(decision, decision ? Date.now() : null, postId);
  logEvent(postId, decision ? `post_${decision}` : "post_undecided", { was: cur.decision, why });
  return true;
}

/** Back to "To review" from Approved (before it's sent), Rejected, Failed or Test sent. */
export function reopenDraft(id: number): DraftRow {
  const d = mustBe(id, ["approved", "rejected", "failed", "test_sent"]);
  db.prepare(
    "UPDATE drafts SET status = 'drafted', skip_reason = NULL, approved_at = NULL, sent_at = NULL, message_id = NULL, error = NULL, attempts = 0, retry_at = NULL, attachments = CASE WHEN kind = 'followup' THEN attachments END, updated_at = ? WHERE id = ?",
  ).run(Date.now(), id);
  logEvent(d.post_id, "draft_reopened", { draft: id, was: d.status });
  if (d.kind === "email") setDecision(d.post_id, "accepted", "email reopened"); // 025: back out of Rejected on Posts
  return getDraft(id)!;
}

/** Back into the send queue: Failed → Retry, or Test sent → Send for real (013). Re-checks the re-contact rule. */
function requeue(id: number, from: "failed" | "test_sent", event: string): DraftRow {
  const d = mustBe(id, [from]);
  const { preferences } = loadProfile();
  const why = d.kind === "followup" ? followupStop(d) : recontactReason(d.to_email, preferences.send.recontact_after_days, id);
  if (why) throw new DraftError(409, why);
  if (d.resume_mode === "attach" && !attachmentsOnDisk(d.attachments)) throw new DraftError(409, "The attached resume is missing: move it back to review and approve again.");
  const now = Date.now();
  db.prepare(
    "UPDATE drafts SET status = 'approved', approved_at = ?, sent_at = NULL, message_id = NULL, error = NULL, attempts = 0, retry_at = NULL, updated_at = ? WHERE id = ?",
  ).run(now, now, id);
  logEvent(d.post_id, event, { draft: id, to: d.to_email, dry_run: preferences.send.dry_run });
  return getDraft(id)!;
}
export const retryDraft = (id: number) => requeue(id, "failed", "draft_retry");
export const sendRealDraft = (id: number) => requeue(id, "test_sent", "draft_send_real");

/**
 * 050: you changed a job's ticks. Its email in To review (attaching, not linking) gets the new attachment sentence in
 * place of the old one, in both languages; if you edited that sentence, a warning asks you to check it instead.
 */
export function retextAttachLine(postId: number, role: number, before: readonly DocKind[], after: readonly DocKind[]): void {
  const d = db.prepare("SELECT * FROM drafts WHERE post_id = ? AND role_index = ? AND kind = 'email' AND status = 'drafted' AND resume_mode = 'attach'").get(postId, role) as DraftRow | undefined;
  if (!d) return;
  let settings: EmailSettings | null = null;
  try {
    settings = loadEmailSettings();
  } catch {
    /* email.yaml broke: replace what we find, warn about nothing */
  }
  const uses = (t: string | null | undefined) => !!t && placeholdersIn(t).includes("resume_attached");
  let body = d.body;
  const missed: string[] = [];
  const pairs: [string, string, boolean][] = [
    [attachedLineJa(before), attachedLineJa(after), body.includes(JA_SEPARATOR) && uses(settings?.body_ja)],
    [attachedLineEn(before), attachedLineEn(after), uses(settings?.body)],
  ];
  for (const [from, to, expected] of pairs) {
    if (!from || from === to) continue;
    if (body.includes(from)) body = body.replace(from, to);
    else if (expected) missed.push(to);
  }
  const old = JSON.parse(d.warnings) as string[];
  const warnings = [...old.filter((w) => !w.startsWith(CHECK_LINE)), ...(missed.length ? [`${CHECK_LINE} it should now say: ${missed.map((x) => `"${x}"`).join(" / ")}`] : [])];
  db.prepare("UPDATE drafts SET body = ?, warnings = ?, updated_at = ? WHERE id = ?").run(body, JSON.stringify(warnings), Date.now(), d.id);
  logEvent(postId, "draft_attach_line", { draft: d.id, kinds: after, replaced: body !== d.body, warned: missed.length > 0 });
}
const CHECK_LINE = "Check the attachment sentence (you edited it):";
onTicksChanged(retextAttachLine);
