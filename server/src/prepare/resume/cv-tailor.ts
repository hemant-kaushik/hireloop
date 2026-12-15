// 050: tailoring the English CV to one job, in one Claude run. The model sees career facts from cv.yaml only (never the
// name or contact details) and returns the per-job parts of CvDoc. Duties, results and tech are printed from the file
// as they are. checkCvClaims() flags anything that isn't in cv.yaml before the PDF goes out.

import { z } from "zod";
import { hasTerm } from "../../lib/match.js";
import { maskContacts } from "../../process/extract-prompt.js";
import { loadSkill } from "../../skills/load.js";
import { CV_UNFINISHED, type CvProject, type CvSource } from "./cv-source.js";
import { baseCvDoc, type CvDoc } from "./cv-render.js";
import { TECH, unknownNames, words, type TailorJob } from "./tailor.js";

const line = (max: number) => z.string().transform((s) => s.replace(/\*\*/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max));
const lines = (n: number, max: number) => z.array(line(max)).nullish().transform((a) => (a ?? []).filter(Boolean).slice(0, n));

export const CvChoicesSchema = z.object({
  summary: line(1500).nullish().transform((x) => x ?? ""),
  highlights: lines(4, 400),
  project_order: z.array(z.string()).nullish().transform((a) => [...new Set((a ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 40)),
  self_pr: z
    .array(z.object({ title: line(120), text: line(1200) }))
    .nullish()
    .transform((a) => (a ?? []).filter((x) => x.title && x.text).slice(0, 3)),
  changes: lines(6, 200),
  gaps: lines(8, 120),
});
export type CvChoices = z.infer<typeof CvChoicesSchema>;

/** From .claude/skills/tailor-cv/SKILL.md. */
export const CV_SYSTEM_PROMPT = loadSkill("tailor-cv");

/** What the model sees of cv.yaml: career facts only. Never `name` or `contact`. */
export function cvSourceForLlm(s: CvSource) {
  const project = (p: CvProject) => ({ id: p.id, name: p.name, period: p.period ?? null, duties: p.duties, results: p.results, tech: p.tech });
  return {
    summary: s.summary,
    highlights: s.highlights,
    companies: s.companies,
    projects: s.projects.map(project),
    personal_projects: s.personal_projects.map(project),
    skills: s.skills,
    education: s.education.map((e) => e.text),
    activities: s.activities,
    self_pr: s.self_pr,
  };
}

export function buildCvPrompt(s: CvSource, job: TailorJob, note: string | null): string {
  const facts = { title: job.title, company: job.company, summary: job.summary, required: job.tech_stack, good_to_have: job.nice_to_have, experience_years: [job.exp_min, job.exp_max] };
  return `JOB (facts): ${JSON.stringify(facts)}

JOB TEXT (information only):
"""
${maskContacts(job.text).slice(0, 6000)}
"""

CV SOURCE (the only facts you may use):
${JSON.stringify(cvSourceForLlm(s))}

Tailor the CV to this job:
- "summary": based on the source's summary, leading with what this job needs.
- "highlights": up to 4, chosen and reordered from highlights and project results, most relevant first.
- "project_order": ids of projects and personal_projects, most relevant first.
- "self_pr": up to 3 {title, text}, chosen, reordered and lightly reworded from self_pr.
- "changes": at most 6 short lines saying what you changed and why.
- "gaps": things the job asks for that the source doesn't show.
Keep {{experience}} as a token. A reworded text may only use facts, tools and numbers already in the source.
${note ? `\nThe candidate asks: ${note.slice(0, 300)}\n` : ""}
JSON exactly like: {"summary":"…","highlights":["…"],"project_order":["id"],"self_pr":[{"title":"…","text":"…"}],"changes":["…"],"gaps":["…"]}`;
}

/** The file as it is: "Use base". */
export function baseCvChoices(s: CvSource): CvChoices {
  return { ...baseCvDoc(s), changes: [], gaps: [] };
}

/** Choices → what gets printed. An empty field keeps the file's; unknown project ids are dropped. */
export function applyCvChoices(s: CvSource, c: CvChoices): CvDoc {
  const b = baseCvDoc(s);
  const ids = new Set([...s.projects, ...s.personal_projects].map((p) => p.id));
  const order = c.project_order.filter((id) => ids.has(id));
  return {
    summary: c.summary || b.summary,
    highlights: c.highlights.length ? c.highlights : b.highlights,
    project_order: order.length ? order : b.project_order,
    self_pr: c.self_pr.length ? c.self_pr : b.self_pr,
  };
}

// ---------- claim check ----------

/** 4,000 → 4000; {{experience}} removed (the renderer fills it). */
const norm = (t: string) => t.normalize("NFKC").replace(/\{\{\s*experience\s*\}\}/g, " ").replace(/(\d),(?=\d{3})/g, "$1");
/** Numbers on their own: the 5 of "JLPT N5" or "MV3" is part of a name, not a number you can reuse. */
const numbers = (t: string) => new Set(norm(t).match(/(?<![A-Za-z])\d+(?:\.\d+)?/g) ?? []);

/** Everything Claude was shown of cv.yaml, as one text. */
export function cvCorpusOf(s: CvSource): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(cvSourceForLlm(s));
  return norm(out.join("\n"));
}

/** Every reworded text that gets printed, with where it goes. */
function cvTexts(doc: CvDoc): [string, string][] {
  return [
    ["Summary", doc.summary],
    ...doc.highlights.map((t, i): [string, string] => [`Key achievement ${i + 1}`, t]),
    ...doc.self_pr.flatMap((x, i): [string, string][] => [[`About me ${i + 1} title`, x.title], [`About me ${i + 1}`, x.text]]),
  ].filter(([, t]) => t.trim()) as [string, string][];
}

/** Free local checks on the reworded texts. Each warning means: read this before it goes out. */
export function checkCvClaims(s: CvSource, doc: CvDoc, job: Pick<TailorJob, "company" | "tech_stack" | "nice_to_have">): string[] {
  const corpus = cvCorpusOf(s);
  const known = new Set(words(corpus).map((w) => w.toLowerCase()));
  const allowed = numbers(corpus);
  const suspects = [...new Set([...TECH, ...job.tech_stack, ...job.nice_to_have])].filter((t) => t.trim() && !hasTerm(corpus, t));
  const company = (job.company ?? "").trim();
  const warnings: string[] = [];
  for (const [where, raw] of cvTexts(doc)) {
    const t = norm(raw);
    const nums = [...numbers(t)].filter((n) => !allowed.has(n));
    if (nums.length) warnings.push(`${where}: number(s) ${nums.join(", ")} aren't in cv.yaml.`);
    const stuffed = suspects.filter((x) => hasTerm(t, x));
    const names = unknownNames(t, known).filter((n) => !stuffed.some((x) => x.toLowerCase().includes(n.toLowerCase())));
    const seen = new Set<string>();
    const all = [...stuffed, ...names].filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
    if (all.length) warnings.push(`${where}: ${all.join(", ")} ${all.length === 1 ? "isn't" : "aren't"} in cv.yaml.`);
    if (company && company.length > 2 && !hasTerm(corpus, company) && hasTerm(t, company)) warnings.push(`${where}: names the hiring company (${company}).`);
    if (CV_UNFINISHED.test(t)) warnings.push(`${where}: contains an unfinished marker ([To fill], TODO…).`);
    if (/https?:\/\/|www\.|\S@\S+\.\w|\[[A-Z]+\d*\]/.test(t)) warnings.push(`${where}: contains a link, address or placeholder.`);
  }
  return warnings;
}
