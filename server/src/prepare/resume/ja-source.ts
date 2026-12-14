// profile/resume_ja.yaml (048): the source of the Japanese 履歴書 and 職務経歴書. Gitignored; resume_ja.example.yaml is
// the template. Read fresh on every call. Unfinished fields (【…】, 要記入, 要確認, 作成メモ) are listed, highlighted in
// the preview, and keep the file "not ready" so a draft note never goes out.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { z } from "zod";
import { config } from "../../config.js";
import type { FileStatus } from "../../lib/profile.js";

const text = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().min(1));
const texts = z.array(text).default([]);
const ym = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().regex(/^\d{4}-(0?[1-9]|1[0-2])$/, "use YYYY-MM"));
const date = z.union([z.string(), z.date()]).transform((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v.trim())).pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD"));
const Row = z.strictObject({ year: z.number().int().min(1950).max(2100).optional(), month: z.number().int().min(1).max(12).optional(), text });
const Project = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "ids use letters, numbers, - and _"),
  name: text, period: text.optional(), team: text.optional(), role: text.optional(),
  duties: texts, results: texts, tech: texts,
});

const Source = z.strictObject({
  checked: z.boolean().default(false),
  name: text,
  name_latin: text.optional(),
  furigana: text,
  birth_date: date,
  address: text,
  phone: text,
  email: text,
  linkedin: text.optional(),
  photo: z.string().regex(/^[\w.-]+\.(jpe?g|png)$/i, "a .jpg or .png file name in profile/").optional(),
  career_start: ym,
  education: z.array(Row).min(1),
  work: z.array(Row).default([]),
  licenses: z.array(Row).default([]),
  languages: text.optional(),
  motivation: text,
  pr: text,
  pr_highlights: texts,
  pr_closing: text.optional(),
  requests: texts,
  cv: z.strictObject({
    summary: text,
    highlights: texts,
    companies: z.array(z.strictObject({ period: text, name: text, role: text })).min(1),
    company_note: text.optional(),
    projects: z.array(Project).min(1),
    personal_projects: z.array(Project).default([]),
    skills: z.array(z.strictObject({ label: text, items: z.array(text).min(1) })).min(1),
    activities: texts,
    self_pr: z.array(z.strictObject({ title: text, text })).default([]),
  }),
});

export type JaSource = z.infer<typeof Source>;
export type JaProject = z.infer<typeof Project>;
export type JaStatus = FileStatus & { source?: JaSource; checked: boolean; unfinished: string[]; photo: "found" | "missing" | "none" };

const rel = "profile/resume_ja.yaml";

/** Text a draft left for you to fill in. */
export const UNFINISHED = /【[^】]*】|要記入|要確認|作成メモ/;

/** Paths of every unfinished field, like `cv.projects[2].tech`. */
export function unfinishedFields(s: JaSource): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (typeof v === "string") {
      if (UNFINISHED.test(v)) out.push(at);
    } else if (Array.isArray(v)) {
      const before = out.length;
      v.forEach((x, i) => walk(x, `${at}[${i}]`));
      // A list of plain strings with several hits reads better as one entry.
      if (out.length - before > 1 && v.every((x) => typeof x === "string")) out.splice(before, out.length - before, at);
    } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  walk(s, "");
  return [...new Set(out.map((p) => readable(s, p)))];
}

/** `cv.projects[1].results[0]` → `Beacon › results`, so you can find it in the file. */
function readable(s: JaSource, p: string): string {
  const m = /^cv\.(projects|personal_projects)\[(\d+)\](?:\.(\w+))?/.exec(p);
  if (!m) return p.replace(/^cv\./, "").replace(/\[\d+\]$/, "");
  const name = s.cv[m[1] as "projects" | "personal_projects"][Number(m[2])]?.name.split(/[｜|]/)[0].trim() ?? p;
  return m[3] ? `${name} › ${m[3]}` : name;
}

export const photoPath = (s: JaSource): string | null => (s.photo ? path.join(config.profileDir, s.photo) : null);

function crossChecks(s: JaSource): string[] {
  const ids = [...s.cv.projects, ...s.cv.personal_projects].map((p) => p.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  return dup.length ? [`cv project ids are repeated: ${[...new Set(dup)].join(", ")}.`] : [];
}

export function resumeJaContentStatus(content: string): JaStatus {
  const bad = (reason: string): JaStatus => ({ path: rel, state: "invalid", reason, fix: `Fix ${rel} (see resume_ja.example.yaml).`, checked: false, unfinished: [], photo: "none" });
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
  const unfinished = unfinishedFields(s);
  const p = photoPath(s);
  const photo = !p ? "none" : existsSync(p) ? "found" : "missing";
  const warnings = [
    ...(unfinished.length ? [`${unfinished.length} unfinished field(s) (【…】, 要記入, 要確認 or 作成メモ): fill them in or delete them.`] : []),
    ...(photo === "missing" ? [`The photo profile/${s.photo} isn't there.`] : []),
    ...(s.checked ? [] : ["Not checked yet: open both previews, fix what's wrong, then set `checked: true`."]),
  ];
  return { path: rel, state: "ok", source: s, checked: s.checked, unfinished, photo, ...(warnings.length ? { warnings } : {}) };
}

export function checkResumeJa(): JaStatus {
  const p = path.join(config.profileDir, "resume_ja.yaml");
  if (!existsSync(p)) return { path: rel, state: "missing", reason: "File not found.", fix: `cp profile/resume_ja.example.yaml ${rel}`, checked: false, unfinished: [], photo: "none" };
  return resumeJaContentStatus(readFileSync(p, "utf8"));
}

export function loadResumeJa(): JaSource {
  const s = checkResumeJa();
  if (!s.source) throw new Error(`${rel} is ${s.state}${s.reason ? `: ${s.reason}` : ""}`);
  return s.source;
}

/** 049 uses the Japanese documents only when the file is checked, finished and has its photo (if one is named). */
export function resumeJaReady(st: JaStatus = checkResumeJa()): boolean {
  return st.state === "ok" && st.checked && st.unfinished.length === 0 && st.photo !== "missing";
}

// ---------- values computed at print time ----------

/** 2026年12月14日 */
export const jaDate = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;

/** Full years on `today` (満年齢). */
export function ageOn(birth: string, today: Date): number {
  const [y, m, d] = birth.split("-").map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

/** 約2年5か月 from YYYY-MM to today's month. */
export function experienceText(start: string, today: Date): string {
  const [y, m] = start.split("-").map(Number);
  const months = Math.max(0, (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m));
  const yy = Math.floor(months / 12);
  const mm = months % 12;
  return `約${yy ? `${yy}年` : ""}${mm ? `${mm}か月` : yy ? "" : "1か月"}`;
}

export const birthText = (birth: string, today: Date) => {
  const [y, m, d] = birth.split("-").map(Number);
  return `${y}年${m}月${d}日（満${ageOn(birth, today)}歳）`;
};
