// profile/resume.yaml (039): the only source a tailored resume is built from. Gitignored; resume.example.yaml is the
// template. Read fresh on every call. Attach mode is on only while the file is valid and says `checked: true`.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { z } from "zod";
import { config } from "../../config.js";
import type { FileStatus } from "../../lib/profile.js";

const text = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1));
const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "ids use letters, numbers, - and _");
const url = z.string().regex(/^https:\/\/\S+$/, "must be an https:// link");

const Bullet = z.strictObject({ id, label: text.optional(), text });
const Project = z.strictObject({ id, name: text, tech: z.array(text).default([]), bullets: z.array(Bullet).min(1) });
const Job = z.strictObject({
  id, title: text, company: text, dates: text,
  projects: z.array(Project).default([]),
  bullets: z.array(Bullet).default([]),
});
const Variant = z.strictObject({
  id,
  name: text,
  match: z.array(text).default([]),
  summary: text,
  skills: z.array(id).min(1),
  project_names: z.record(z.string(), text).default({}),
  bullets: z.record(z.string(), z.array(id)).default({}),
});
const Source = z.strictObject({
  checked: z.boolean().default(false),
  name: text,
  contact: z.strictObject({ phone: text, email: text, linkedin: url.optional(), github: url.optional(), portfolio: url.optional() }),
  skills: z.array(z.strictObject({ id, label: text, items: z.array(text).min(1) })).min(1),
  experience: z.array(Job).min(1),
  education: z.array(z.strictObject({ degree: text, school: text, dates: text.optional(), detail: text.optional() })).default([]),
  variants: z.array(Variant).min(1),
});

export type ResumeSource = z.infer<typeof Source>;
export type ResumeVariant = ResumeSource["variants"][number];
export type ResumeBullet = z.infer<typeof Bullet>;
/** A block of bullets: a project, or a job that lists bullets itself. */
export type Section = { id: string; title: string; bullets: ResumeBullet[] };

export const sectionsOf = (s: ResumeSource): Section[] =>
  s.experience.flatMap((j) => [
    ...(j.bullets.length ? [{ id: j.id, title: `${j.title} | ${j.company}`, bullets: j.bullets }] : []),
    ...j.projects.map((p) => ({ id: p.id, title: p.name, bullets: p.bullets })),
  ]);

/** The variant's bullet ids for a section (every bullet when the variant doesn't list the section). */
export function variantBullets(v: ResumeVariant, s: Section): string[] {
  const listed = v.bullets[s.id];
  return listed?.length ? listed : s.bullets.map((b) => b.id);
}

function crossChecks(s: ResumeSource): string[] {
  const errors: string[] = [];
  const unique = (ids: string[], what: string) => {
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (dup.length) errors.push(`${what} ids are repeated: ${[...new Set(dup)].join(", ")}.`);
  };
  const sections = sectionsOf(s);
  unique(sections.map((x) => x.id), "Job / project");
  unique(sections.flatMap((x) => x.bullets.map((b) => b.id)), "Bullet");
  unique(s.skills.map((x) => x.id), "Skill group");
  unique(s.variants.map((x) => x.id), "Variant");
  for (const v of s.variants) {
    for (const g of v.skills) if (!s.skills.some((x) => x.id === g)) errors.push(`variant ${v.id}: no skill group "${g}".`);
    for (const [sid, list] of Object.entries(v.bullets)) {
      const sec = sections.find((x) => x.id === sid);
      if (!sec) errors.push(`variant ${v.id}: no job or project "${sid}".`);
      else for (const b of list) if (!sec.bullets.some((x) => x.id === b)) errors.push(`variant ${v.id}: "${sid}" has no bullet "${b}".`);
    }
  }
  return errors;
}

export type ResumeStatus = FileStatus & { source?: ResumeSource; checked: boolean };

const rel = "profile/resume.yaml";
const NOT_CHECKED = "Not checked yet: read it, then set `checked: true`. Until then emails keep linking your resume.";

export function resumeContentStatus(content: string): ResumeStatus {
  const bad = (reason: string): ResumeStatus => ({ path: rel, state: "invalid", reason, fix: `Fix ${rel} (see resume.example.yaml).`, checked: false });
  let raw: unknown;
  try {
    raw = parseYaml(content);
  } catch (err) {
    const where = err instanceof YAMLParseError && err.linePos ? ` (line ${err.linePos[0].line})` : "";
    return bad(`YAML syntax error${where}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  }
  const parsed = Source.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "));
  const errors = crossChecks(parsed.data);
  if (errors.length) return bad(errors.slice(0, 5).join(" "));
  const s = parsed.data;
  return { path: rel, state: "ok", source: s, checked: s.checked, ...(s.checked ? {} : { warnings: [NOT_CHECKED] }) };
}

export function checkResumeSource(): ResumeStatus {
  const p = path.join(config.profileDir, "resume.yaml");
  if (!existsSync(p)) return { path: rel, state: "missing", reason: "File not found.", fix: `cp profile/resume.example.yaml ${rel}`, checked: false };
  return resumeContentStatus(readFileSync(p, "utf8"));
}

/** Throws a readable error if resume.yaml isn't usable. */
export function loadResumeSource(): ResumeSource {
  const s = checkResumeSource();
  if (!s.source) throw new Error(`${rel} is ${s.state}${s.reason ? `: ${s.reason}` : ""}`);
  return s.source;
}

/** 039: tailored resumes are made and attached only once you've checked resume.yaml. */
export const tailoringOn = (): boolean => checkResumeSource().checked;
