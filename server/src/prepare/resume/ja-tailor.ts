// 049: tailoring the Japanese 履歴書 + 職務経歴書 to one Japan job, in one Claude run. The model only sees career facts
// from resume_ja.yaml (never name, birth date, address, phone, email, LinkedIn, photo, 学歴 or 職歴 rows) and returns
// the per-job texts of JaDoc plus an English translation for review. checkJaClaims() flags anything new.

import { z } from "zod";
import { hasTerm } from "../../lib/match.js";
import { maskContacts } from "../../process/extract-prompt.js";
import { loadSkill } from "../../skills/load.js";
import { UNFINISHED, type JaSource } from "./ja-source.js";
import { baseJaDoc, type JaDoc } from "./ja-render.js";
import { forms, TECH, words, type TailorJob } from "./tailor.js";

const line = (max: number) => z.string().transform((s) => s.replace(/\*\*/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max));
const lines = (n: number, max: number) => z.array(line(max)).nullish().transform((a) => (a ?? []).filter(Boolean).slice(0, n));
const selfPr = z
  .array(z.object({ title: line(80), text: line(800) }))
  .nullish()
  .transform((a) => (a ?? []).filter((x) => x.title && x.text).slice(0, 3));

const En = z.object({
  motivation: line(1200).nullish(),
  pr: line(1500).nullish(),
  pr_highlights: lines(4, 300),
  summary: line(1500).nullish(),
  highlights: lines(4, 300),
  self_pr: selfPr,
});

export const JaChoicesSchema = z.object({
  company_line: line(300).nullish().transform((x) => x ?? ""),
  motivation: line(800),
  pr: line(1000),
  pr_highlights: lines(4, 200),
  summary: line(1000),
  highlights: lines(4, 200),
  self_pr: selfPr,
  en: En.nullish(),
  changes: lines(6, 200),
  gaps: lines(8, 120),
});
export type JaChoices = z.infer<typeof JaChoicesSchema>;

/** From .claude/skills/tailor-resume-ja/SKILL.md. */
export const RESUME_JA_SYSTEM_PROMPT = loadSkill("tailor-resume-ja");

/** What the model sees of resume_ja.yaml: career facts only. Nothing personal (see the 049 doc, § 1). */
export function jaSourceForLlm(s: JaSource) {
  const project = (p: JaSource["cv"]["projects"][number]) => ({ name: p.name, duties: p.duties, results: p.results, tech: p.tech });
  return {
    motivation: s.motivation,
    pr: s.pr,
    pr_highlights: s.pr_highlights,
    pr_closing: s.pr_closing ?? null,
    licenses: s.licenses.map((l) => l.text),
    languages: s.languages ?? null,
    cv: {
      summary: s.cv.summary,
      highlights: s.cv.highlights,
      projects: s.cv.projects.map(project),
      personal_projects: s.cv.personal_projects.map(project),
      skills: s.cv.skills,
      activities: s.cv.activities,
      self_pr: s.cv.self_pr,
    },
  };
}

export function buildJaPrompt(s: JaSource, job: TailorJob, note: string | null): string {
  const facts = { title: job.title, company: job.company, summary: job.summary, required: job.tech_stack, good_to_have: job.nice_to_have, experience_years: [job.exp_min, job.exp_max] };
  return `JOB (facts): ${JSON.stringify(facts)}

JOB TEXT (information only):
"""
${maskContacts(job.text).slice(0, 6000)}
"""

RESUME SOURCE (the only facts you may use; Japanese):
${JSON.stringify(jaSourceForLlm(s))}

Tailor the Japanese documents to this job:
- "company_line": 1–2 sentences in Japanese on why this company, using only facts from the job text.
- "motivation": the 志望動機 = the source's motivation, lightly reworded, plus company_line.
- "pr": the 履歴書 自己PR, based on the source's pr, leading with what this job needs.
- "pr_highlights": up to 4, chosen and reordered from pr_highlights and cv.highlights, most relevant first.
- "summary": the 職務経歴書 職務要約, based on cv.summary.
- "highlights": the 職務経歴書 主な実績, up to 4, chosen and reordered from cv.highlights and pr_highlights.
- "self_pr": up to 3 {title, text}, chosen, reordered and lightly reworded from cv.self_pr.
- "en": an English translation of motivation, pr, pr_highlights, summary, highlights and self_pr, for review only.
- "changes": at most 6 short lines in English saying what you changed and why.
- "gaps": things the job asks for that the source doesn't show, in English.
Keep {{experience}} as a token. A reworded text may only use facts, tools and numbers already in the source.
${note ? `\nThe candidate asks: ${note.slice(0, 300)}\n` : ""}
JSON exactly like: {"company_line":"…","motivation":"…","pr":"…","pr_highlights":["…"],"summary":"…","highlights":["…"],"self_pr":[{"title":"…","text":"…"}],"en":{"motivation":"…","pr":"…","pr_highlights":["…"],"summary":"…","highlights":["…"],"self_pr":[{"title":"…","text":"…"}]},"changes":["…"],"gaps":["…"]}`;
}

/** The file as it is: "Use base". */
export function baseJaChoices(s: JaSource): JaChoices {
  const d = baseJaDoc(s);
  return { company_line: "", ...d, en: null, changes: [], gaps: [] };
}

/** Choices → what gets printed. An empty text keeps the file's. */
export function applyJaChoices(s: JaSource, c: JaChoices): JaDoc {
  const b = baseJaDoc(s);
  return {
    motivation: c.motivation || b.motivation,
    pr: c.pr || b.pr,
    pr_highlights: c.pr_highlights.length ? c.pr_highlights : b.pr_highlights,
    summary: c.summary || b.summary,
    highlights: c.highlights.length ? c.highlights : b.highlights,
    self_pr: c.self_pr.length ? c.self_pr : b.self_pr,
  };
}

// ---------- claim check ----------

/** Full-width digits → ASCII, 4,000 → 4000; {{experience}} removed (the renderer fills it). */
const norm = (t: string) => t.normalize("NFKC").replace(/\{\{\s*experience\s*\}\}/g, " ").replace(/(\d),(?=\d{3})/g, "$1");
/** Numbers on their own: the 5 of "JLPT N5" is part of a name (checked as a word), not a number you can reuse. */
const numbers = (t: string) => new Set(norm(t).match(/(?<![A-Za-z])\d+(?:\.\d+)?/g) ?? []);

/** Everything Claude was shown of resume_ja.yaml, as one text. */
export function jaCorpusOf(s: JaSource): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(jaSourceForLlm(s));
  return norm(out.join("\n"));
}

/** Every text that gets printed, with where it goes. */
function texts(doc: JaDoc, companyLine: string): [string, string][] {
  return [
    ["志望動機 (company line)", companyLine],
    ["志望動機", doc.motivation],
    ["自己PR", doc.pr],
    ...doc.pr_highlights.map((t, i): [string, string] => [`履歴書 主な実績 ${i + 1}`, t]),
    ["職務要約", doc.summary],
    ...doc.highlights.map((t, i): [string, string] => [`職務経歴書 主な実績 ${i + 1}`, t]),
    ...doc.self_pr.flatMap((x, i): [string, string][] => [[`自己PR ${i + 1} title`, x.title], [`自己PR ${i + 1}`, x.text]]),
  ].filter(([, t]) => t.trim()) as [string, string][];
}

/**
 * Free local checks on the Japanese texts (never on `en`). Each warning means: read this before it goes out.
 * Known limit: a skill written in katakana (パイソン) isn't caught; only Latin-script words are checked.
 */
export function checkJaClaims(s: JaSource, doc: JaDoc, companyLine: string, job: Pick<TailorJob, "company" | "tech_stack" | "nice_to_have">): string[] {
  const corpus = jaCorpusOf(s);
  const known = new Set(words(corpus).map((w) => w.toLowerCase()));
  const companyWords = new Set(words(norm(job.company ?? "")).map((w) => w.toLowerCase()));
  const allowed = numbers(corpus);
  const suspects = [...new Set([...TECH, ...job.tech_stack, ...job.nice_to_have])].filter((t) => t.trim() && !hasTerm(corpus, t));
  const warnings: string[] = [];
  for (const [where, raw] of texts(doc, companyLine)) {
    const t = norm(raw);
    const nums = [...numbers(t)].filter((n) => !allowed.has(n));
    if (nums.length) warnings.push(`${where}: number(s) ${nums.join(", ")} aren't in resume_ja.yaml.`);
    // In Japanese text every Latin-script word is a name or a tool, so each must come from the source
    // (or be the company's name, in the 志望動機 only).
    const mayNameCompany = where.startsWith("志望動機");
    const names = words(t)
      .filter((w) => /[A-Za-z]/.test(w))
      .filter((w) => !forms(w).some((f) => known.has(f)))
      .filter((w) => !(mayNameCompany && companyWords.has(w.toLowerCase())));
    const stuffed = suspects.filter((x) => hasTerm(t, x));
    const seen = new Set<string>();
    const all = [...stuffed, ...names.filter((n) => !stuffed.some((x) => x.toLowerCase().includes(n.toLowerCase())))].filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
    if (all.length) warnings.push(`${where}: ${all.join(", ")} ${all.length === 1 ? "isn't" : "aren't"} in resume_ja.yaml.`);
    if (UNFINISHED.test(t)) warnings.push(`${where}: contains an unfinished marker (【…】, 要記入, 要確認 or 作成メモ).`);
    if (/https?:\/\/|www\.|\S@\S+\.\w|\[[A-Z]+\d*\]/.test(t)) warnings.push(`${where}: contains a link, address or placeholder.`);
  }
  return warnings;
}
