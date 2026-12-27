// profile/cv.yaml (050): the source of the English CV, a full multi-page career document for non-Japan jobs.
// Gitignored; cv.example.yaml is the template. Read fresh on every call. Unfinished fields ([To fill], [To confirm],
// TODO, TBD) are listed, highlighted in the preview, and keep the file "not ready".

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { z } from "zod";
import { config } from "../../config.js";
import type { FileStatus } from "../../lib/profile.js";

const text = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1));
const texts = z.array(text).default([]);
const ym = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().regex(/^\d{4}-(0?[1-9]|1[0-2])$/, "use YYYY-MM"));
const Project = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "ids use letters, numbers, - and _"),
  name: text, period: text.optional(), team: text.optional(), role: text.optional(),
  duties: texts, results: texts, tech: texts,
});

const Source = z.strictObject({
  checked: z.boolean().default(false),
  name: text,
  contact: z.strictObject({
    email: text, phone: text.optional(), linkedin: text.optional(), github: text.optional(), portfolio: text.optional(), location: text.optional(),
  }),
  career_start: ym,
  summary: text,
  highlights: texts,
  companies: z.array(z.strictObject({ period: text, name: text, role: text })).min(1),
  company_note: text.optional(),
  projects: z.array(Project).min(1),
  personal_projects: z.array(Project).default([]),
  skills: z.array(z.strictObject({ label: text, items: z.array(text).min(1) })).min(1),
  education: z.array(z.strictObject({ period: text, text })).min(1),
  activities: texts,
  self_pr: z.array(z.strictObject({ title: text, text })).default([]),
});

export type CvSource = z.infer<typeof Source>;
export type CvProject = z.infer<typeof Project>;
export type CvStatus = FileStatus & { source?: CvSource; checked: boolean; unfinished: string[] };

const rel = "profile/cv.yaml";

/** Text a draft left for you to fill in. */
export const CV_UNFINISHED = /\[(?:To fill|To confirm|TODO|TBD)[^\]]*\]|\bTODO\b|\bTBD\b/i;

/** Paths of every unfinished field, like `Beacon › results`. */
export function cvUnfinishedFields(s: CvSource): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (typeof v === "string") {
      if (CV_UNFINISHED.test(v)) out.push(at);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  walk(s, "");
  return [...new Set(out.map((p) => readable(s, p)))];
}

function readable(s: CvSource, p: string): string {
  const m = /^(projects|personal_projects)\[(\d+)\](?:\.(\w+))?/.exec(p);
  if (!m) return p.replace(/\[\d+\]$/, "");
  const name = s[m[1] as "projects" | "personal_projects"][Number(m[2])]?.name.split(/[|｜–]/)[0].trim() ?? p;
  return m[3] ? `${name} › ${m[3]}` : name;
}

function crossChecks(s: CvSource): string[] {
  const ids = [...s.projects, ...s.personal_projects].map((p) => p.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  return dup.length ? [`project ids are repeated: ${[...new Set(dup)].join(", ")}.`] : [];
}

export function cvContentStatus(content: string): CvStatus {
  const bad = (reason: string): CvStatus => ({ path: rel, state: "invalid", reason, fix: `Fix ${rel} (see cv.example.yaml).`, checked: false, unfinished: [] });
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
  if (errors.length) return bad(errors.join(" "));
  const s = parsed.data;
  const unfinished = cvUnfinishedFields(s);
  const warnings = [
    ...(unfinished.length ? [`${unfinished.length} unfinished field(s) ([To fill], [To confirm], TODO or TBD): fill them in or delete them.`] : []),
    ...(s.checked ? [] : ["Not checked yet: open the preview, fix what's wrong, then set `checked: true`."]),
  ];
  return { path: rel, state: "ok", source: s, checked: s.checked, unfinished, ...(warnings.length ? { warnings } : {}) };
}

export function checkCv(): CvStatus {
  const p = path.join(config.profileDir, "cv.yaml");
  if (!existsSync(p)) return { path: rel, state: "missing", reason: "File not found.", fix: `cp profile/cv.example.yaml ${rel}`, checked: false, unfinished: [] };
  return cvContentStatus(readFileSync(p, "utf8"));
}

export function loadCv(): CvSource {
  const s = checkCv();
  if (!s.source) throw new Error(`${rel} is ${s.state}${s.reason ? `: ${s.reason}` : ""}`);
  return s.source;
}

/** 050: the English CV is used only when the file is checked and finished. */
export function cvReady(st: CvStatus = checkCv()): boolean {
  return st.state === "ok" && st.checked && st.unfinished.length === 0;
}

/** "2 years 5 months" from YYYY-MM to today's month. */
export function experienceTextEn(start: string, today: Date): string {
  const [y, m] = start.split("-").map(Number);
  const months = Math.max(1, (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m));
  const yy = Math.floor(months / 12);
  const mm = months % 12;
  const part = (n: number, w: string) => (n ? `${n} ${w}${n === 1 ? "" : "s"}` : "");
  return [part(yy, "year"), part(mm, "month")].filter(Boolean).join(" ");
}
