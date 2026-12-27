// Settings in the browser (018, 039): read / check / save exactly six profile files. No other path is reachable.
// Saves are atomic (temp + rename, mode 600) and keep the previous version in profile/.backups/ (last 10 per file).
// Every save is logged to `events` (file name and size only, never the content).

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import path from "node:path";
import { isMap, isNode, parse as parseYaml, parseDocument, Scalar, type Node, type YAMLSeq } from "yaml";
import { config } from "../config.js";
import { emailContentStatus } from "./email-settings.js";
import { logEvent } from "./events.js";
import { resumeContentStatus } from "../prepare/resume/source.js";
import { resumeJaContentStatus } from "../prepare/resume/ja-source.js";
import { cvContentStatus } from "../prepare/resume/cv-source.js";
import { preferencesContentStatus, profileContentStatus, type FileStatus, type Preferences } from "./profile.js";

export const SETTINGS_FILES = {
  profile: { file: "profile.md", example: "profile.example.md" },
  preferences: { file: "preferences.yaml", example: "preferences.example.yaml" },
  email: { file: "email.yaml", example: "email.example.yaml" },
  resume: { file: "resume.yaml", example: "resume.example.yaml" },
  resume_ja: { file: "resume_ja.yaml", example: "resume_ja.example.yaml" }, // 048
  cv: { file: "cv.yaml", example: "cv.example.yaml" }, // 050
} as const;
export type SettingsName = keyof typeof SETTINGS_FILES;
export const isSettingsName = (n: string): n is SettingsName => Object.hasOwn(SETTINGS_FILES, n);

const MAX_BYTES = 200_000;
const KEEP_BACKUPS = 10;

export class SettingsError extends Error {
  constructor(readonly status: number, message: string, readonly check?: FileStatus) {
    super(message);
  }
}

const filePath = (name: SettingsName) => path.join(config.profileDir, SETTINGS_FILES[name].file);
const examplePath = (name: SettingsName) => path.join(config.profileDir, SETTINGS_FILES[name].example);

/** The file's text, or its example template when the file doesn't exist yet. */
export function readSettings(name: SettingsName): { content: string; exists: boolean; fromExample: boolean } {
  const p = filePath(name);
  if (existsSync(p)) return { content: readFileSync(p, "utf8"), exists: true, fromExample: false };
  const ex = examplePath(name);
  return { content: existsSync(ex) ? readFileSync(ex, "utf8") : "", exists: false, fromExample: existsSync(ex) };
}

/** Same checks as the Setup card, on text that isn't saved yet. */
export function checkSettings(name: SettingsName, content: string): FileStatus {
  const checks = { profile: profileContentStatus, preferences: preferencesContentStatus, email: emailContentStatus, resume: resumeContentStatus, resume_ja: resumeJaContentStatus, cv: cvContentStatus };
  const full: FileStatus = checks[name](content);
  const { state, path: p, reason, fix, warnings } = full;
  return { state, path: p, ...(reason && { reason }), ...(fix && { fix }), ...(warnings && { warnings }) };
}

/** Saves after checking. YAML that would break the pipeline is refused; profile.md / a template email.yaml are allowed. */
export function saveSettings(name: SettingsName, content: unknown): FileStatus {
  if (typeof content !== "string") throw new SettingsError(400, "content must be text");
  if (Buffer.byteLength(content) > MAX_BYTES) throw new SettingsError(413, `Too large (max ${MAX_BYTES / 1000} KB)`);
  const text = content.replace(/\r\n/g, "\n");
  const check = checkSettings(name, text);
  if (name !== "profile" && check.state === "invalid") throw new SettingsError(400, `Not saved: ${check.reason ?? "invalid"}`, check);

  mkdirSync(config.profileDir, { recursive: true });
  const p = filePath(name);
  if (existsSync(p)) {
    if (readFileSync(p, "utf8") === text) return check; // unchanged: no backup, no write
    const dir = path.join(config.profileDir, ".backups");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    copyFileSync(p, path.join(dir, `${SETTINGS_FILES[name].file}.${stamp}.bak`));
    const old = readdirSync(dir).filter((f) => f.startsWith(`${SETTINGS_FILES[name].file}.`)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) rmSync(path.join(dir, f), { force: true });
  }
  const tmp = `${p}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, p);
  logEvent(null, "settings_saved", { file: SETTINGS_FILES[name].file, bytes: Buffer.byteLength(text), state: check.state });
  return check;
}

// ---------- preferences form ----------

export type PrefsForm = Omit<Preferences, "send" | "sources"> & { send: Preferences["send"] }; // sources (032) have their own card
const JAPAN_FORM_KEYS = ["roles", "locations", "accept_exp_range", "must_have_any", "avoid", "min_score", "min_salary_jpy", "drop_residents_only"] as const;

const strList = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)) : []);
const numOr = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const pairOr = <T>(v: unknown, d: [T, T]) => (Array.isArray(v) && v.length === 2 ? (v as [T, T]) : d);

/** Current preferences as form values (best effort when the file has errors: defaults fill the gaps). */
export function preferencesForm(): { values: PrefsForm | null; check: FileStatus; fromExample: boolean; error?: string } {
  const { content, fromExample } = readSettings("preferences");
  const check = checkSettings("preferences", content);
  const doc = parseDocument(content);
  if (doc.errors.length) return { values: null, check, fromExample, error: check.reason ?? "YAML syntax error" };
  const o = (doc.toJS() ?? {}) as Record<string, unknown>;
  const s = (o.send && typeof o.send === "object" ? o.send : {}) as Record<string, unknown>;
  const j = (o.japan && typeof o.japan === "object" && !Array.isArray(o.japan) ? o.japan : {}) as Record<string, unknown>;
  const indiaRange = pairOr<number>(o.accept_exp_range, [0, 3]);
  return {
    check,
    fromExample,
    values: {
      roles: strList(o.roles),
      my_experience_years: numOr(o.my_experience_years, 0),
      accept_exp_range: pairOr(o.accept_exp_range, [0, 3]),
      min_score: numOr(o.min_score, 0),
      locations: strList(o.locations),
      must_have_any: strList(o.must_have_any),
      avoid: strList(o.avoid),
      block_authors: strList(o.block_authors),
      disable_rules: strList(o.disable_rules),
      max_post_age_days: typeof o.max_post_age_days === "number" ? o.max_post_age_days : null,
      countries: (Array.isArray(o.countries) ? strList(o.countries).map((c) => c.trim().toLowerCase()) : ["india"]) as PrefsForm["countries"],
      min_salary_lpa: numOr(o.min_salary_lpa, 0),
      japan: {
        roles: strList(j.roles),
        locations: strList(j.locations),
        accept_exp_range: pairOr(j.accept_exp_range, indiaRange),
        must_have_any: strList(j.must_have_any),
        avoid: strList(j.avoid),
        min_score: numOr(j.min_score, 0),
        min_salary_jpy: numOr(j.min_salary_jpy, 0),
        drop_residents_only: j.drop_residents_only !== false,
      },
      send: {
        daily_cap: numOr(s.daily_cap, 25),
        gap_seconds: pairOr(s.gap_seconds, [60, 120]),
        recontact_after_days: numOr(s.recontact_after_days, 30),
        dry_run: s.dry_run === undefined ? true : s.dry_run === true,
        days: s.days ? strList(s.days) : ["mon", "tue", "wed", "thu", "fri"],
        hours: pairOr(s.hours, ["09:30", "18:30"]),
        timezone: typeof s.timezone === "string" ? s.timezone : "Asia/Kolkata",
      },
    },
  };
}

// ---- line patching: change only the lines whose value changed, keeping comments and their column ----

type Block = "send" | "japan"; // 041: japan
type Change = { path: [string] | [Block, string]; value: unknown; quote?: boolean }; // value undefined = remove the key
const BLOCK_COMMENT: Record<Block, string[]> = {
  send: [],
  japan: ["", "# Job filters for Japan jobs (041). Same meaning as the ones at the top, which are for India jobs.", "# Empty roles = your India roles."],
};

const needsQuotes = (x: string) => x === "" || x !== x.trim() || /[,[\]{}#&*!|>'"%@`:]/.test(x) || parseYaml(x) !== x;
const scalar = (x: unknown, quote = false) =>
  typeof x === "string" ? (quote || needsQuotes(x) ? JSON.stringify(x) : x) : String(x);
const render = (v: unknown, quote = false) => (Array.isArray(v) ? `[${v.map((x) => scalar(x, quote)).join(", ")}]` : scalar(v, quote));

/** Index of the key's line (or -1), and for send.* / japan.* the block's end, in a file of one-line `key: value` entries. */
function locate(lines: string[], p: Change["path"]): { at: number; insertAt: number; parent?: number } {
  const keyRe = (k: string, indent: string) => new RegExp(`^${indent}${k}:(\\s|$)`);
  const topEnd = () => {
    let e = lines.length;
    while (e > 0 && lines[e - 1].trim() === "") e--;
    return e;
  };
  /** New top-level keys (and a new japan: block) go above send:'s comment block. */
  const aboveSend = () => {
    let insertAt = lines.findIndex((l) => /^send:\s*(#.*)?$/.test(l));
    if (insertAt < 0) return topEnd();
    while (insertAt > 0 && /^\s*(#.*)?$/.test(lines[insertAt - 1])) insertAt--;
    return insertAt;
  };
  if (p.length === 1) return { at: lines.findIndex((l) => keyRe(p[0], "").test(l)), insertAt: aboveSend() };
  const parent = lines.findIndex((l) => new RegExp(`^${p[0]}:\\s*(#.*)?$`).test(l));
  if (parent < 0) return { at: -1, insertAt: p[0] === "send" ? topEnd() : aboveSend(), parent };
  let end = parent + 1;
  while (end < lines.length && !/^\S/.test(lines[end])) end++;
  const at = lines.slice(parent + 1, end).findIndex((l) => keyRe(p[1], "\\s+").test(l));
  let insertAt = end;
  while (insertAt > parent + 1 && lines[insertAt - 1].trim() === "") insertAt--;
  return { at: at < 0 ? -1 : parent + 1 + at, insertAt, parent };
}

/** Applies the changes line by line; null if the file's layout isn't simple enough (then the Document API is used). */
export function patchPreferences(text: string, changes: Change[]): string | null {
  const lines = text.split("\n");
  for (const c of changes) {
    const { at, insertAt, parent } = locate(lines, c.path);
    const key = c.path[c.path.length - 1];
    if (at < 0) {
      if (c.value === undefined) continue;
      if (c.path.length === 2 && parent !== undefined && parent < 0) {
        lines.splice(insertAt, 0, ...BLOCK_COMMENT[c.path[0]], `${c.path[0]}:`, `  ${key}: ${render(c.value, c.quote)}`);
      }
      else lines.splice(insertAt, 0, `${c.path.length === 2 ? "  " : ""}${key}: ${render(c.value, c.quote)}`);
      continue;
    }
    const m = lines[at].match(/^(\s*)([\w]+):[ \t]*(.*)$/);
    if (!m) return null;
    const [, indent, , rest] = m;
    const cm = rest.match(/^(.*?)(\s+#.*)?$/)!;
    const valueText = cm[1].trim();
    if (!valueText || (valueText.startsWith("[") && !valueText.endsWith("]"))) return null; // multi-line value
    if (c.value === undefined) {
      let from = at;
      while (from > 0 && /^\s*#/.test(lines[from - 1])) from--; // its comment block goes too
      lines.splice(from, at - from + 1);
      continue;
    }
    let line = `${indent}${key}: ${render(c.value, c.quote)}`;
    if (cm[2]) {
      const hashCol = lines[at].length - cm[2].trimStart().length;
      line = line.length + 1 <= hashCol ? line.padEnd(hashCol) + cm[2].trimStart() : `${line} ${cm[2].trimStart()}`;
    }
    lines[at] = line;
  }
  return lines.join("\n");
}

/** Writes form values into the YAML document (comments and key order kept, lists as [a, b]), checks, saves. */
export function savePreferencesForm(values: unknown): FileStatus {
  if (!values || typeof values !== "object") throw new SettingsError(400, "values must be an object");
  const v = values as Record<string, unknown>;
  const { content } = readSettings("preferences");
  const doc = parseDocument(content);
  if (doc.errors.length) throw new SettingsError(400, "preferences.yaml has a syntax error: fix it with 'Edit as text' first.");

  // First choice: patch only the changed lines, so the file keeps its exact look.
  const cur = (doc.toJS() ?? {}) as Record<string, unknown>;
  const curSend = (cur.send && typeof cur.send === "object" ? cur.send : {}) as Record<string, unknown>;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changes: Change[] = [];
  const TOP = ["roles", "my_experience_years", "accept_exp_range", "min_score", "locations", "must_have_any", "avoid", "block_authors", "disable_rules", "max_post_age_days", "countries", "min_salary_lpa"];
  for (const k of TOP) {
    if (!(k in v)) continue;
    let val = v[k];
    if (Array.isArray(val) && k !== "accept_exp_range") val = strList(val).map((x) => x.trim()).filter(Boolean);
    if (k === "countries" && !(k in cur) && same(val, ["india"])) continue; // 041: the default, no need to add it
    if (k === "min_salary_lpa" && (val === null || val === "" || val === 0) && !(k in cur)) continue;
    if (k === "min_salary_lpa" && (val === null || val === "")) val = 0;
    if (k === "max_post_age_days" && (val === null || val === "")) val = undefined;
    if (k === "min_score" && (val === null || val === "" || val === 0) && !(k in cur)) continue; // 025: 0 = off, no need to add it
    if (Array.isArray(val) && !val.length && !(k in cur)) continue; // don't add empty optional keys
    if (!same(val, cur[k])) changes.push({ path: [k], value: val });
  }
  if (v.send && typeof v.send === "object") {
    const sv = v.send as Record<string, unknown>;
    for (const k of ["daily_cap", "gap_seconds", "recontact_after_days", "dry_run", "days", "hours", "timezone"]) {
      if (k in sv && !same(sv[k], curSend[k])) changes.push({ path: ["send", k], value: sv[k], quote: k === "hours" });
    }
  }
  // 041: the japan: block. A key that isn't there yet is added only when it differs from its default.
  const curJapan = (cur.japan && typeof cur.japan === "object" && !Array.isArray(cur.japan) ? cur.japan : {}) as Record<string, unknown>;
  const japanValues: Record<string, unknown> = {};
  if (v.japan && typeof v.japan === "object") {
    const jv = v.japan as Record<string, unknown>;
    const indiaRange = "accept_exp_range" in v ? v.accept_exp_range : cur.accept_exp_range;
    const defaults: Record<string, unknown> = { min_score: 0, min_salary_jpy: 0, drop_residents_only: true, accept_exp_range: indiaRange };
    for (const k of JAPAN_FORM_KEYS) {
      if (!(k in jv)) continue;
      let val = jv[k];
      if (Array.isArray(val) && k !== "accept_exp_range") val = strList(val).map((x) => x.trim()).filter(Boolean);
      if ((k === "min_score" || k === "min_salary_jpy") && (val === null || val === "")) val = 0;
      const isDefault = Array.isArray(val) && k !== "accept_exp_range" ? !val.length : same(val, defaults[k]);
      if (!(k in curJapan) && isDefault) continue;
      japanValues[k] = val;
      if (!same(val, curJapan[k])) changes.push({ path: ["japan", k], value: val });
    }
  }
  if (!changes.length) return checkSettings("preferences", content);
  const patched = patchPreferences(content, changes);
  if (patched !== null) return saveSettings("preferences", patched);

  // Fallback (unusual layout, e.g. multi-line lists): the YAML Document API (keeps comments, may re-indent).

  const flow = (arr: unknown[], quote = false) => {
    const node = doc.createNode(arr) as YAMLSeq;
    node.flow = true;
    if (quote) for (const it of node.items) if (it instanceof Scalar) it.type = Scalar.QUOTE_DOUBLE;
    return node;
  };
  /** Replace a list but keep the comments that were attached to the old one ("roles: [a] # what I do"). */
  const setList = (p: string[], node: YAMLSeq) => {
    const old = doc.getIn(p, true);
    if (isNode(old)) {
      const o = old as Node;
      Object.assign(node, { comment: o.comment, commentBefore: o.commentBefore, spaceBefore: o.spaceBefore });
    }
    doc.setIn(p, node);
  };
  const LISTS = ["roles", "locations", "must_have_any", "avoid", "block_authors", "disable_rules"] as const;
  for (const k of LISTS) {
    if (!(k in v)) continue;
    const list = strList(v[k]).map((x) => x.trim()).filter(Boolean);
    if (!list.length && !doc.has(k)) continue; // don't add empty optional keys
    setList([k], flow(list));
  }
  if ("my_experience_years" in v) doc.setIn(["my_experience_years"], v.my_experience_years);
  if ("accept_exp_range" in v) setList(["accept_exp_range"], flow(v.accept_exp_range as unknown[]));
  if ("min_score" in v && (doc.has("min_score") || Number(v.min_score) > 0)) doc.setIn(["min_score"], Number(v.min_score) || 0);
  if ("max_post_age_days" in v) {
    if (v.max_post_age_days === null || v.max_post_age_days === "") doc.deleteIn(["max_post_age_days"]);
    else doc.setIn(["max_post_age_days"], v.max_post_age_days);
  }
  if ("countries" in v && (doc.has("countries") || !same(strList(v.countries), ["india"]))) setList(["countries"], flow(strList(v.countries)));
  if ("min_salary_lpa" in v && (doc.has("min_salary_lpa") || Number(v.min_salary_lpa) > 0)) doc.setIn(["min_salary_lpa"], Number(v.min_salary_lpa) || 0);
  if (Object.keys(japanValues).length) {
    if (!isMap(doc.get("japan"))) doc.set("japan", doc.createNode({}));
    for (const [k, val] of Object.entries(japanValues)) {
      if (Array.isArray(val)) setList(["japan", k], flow(val));
      else doc.setIn(["japan", k], val);
    }
  }
  if (v.send && typeof v.send === "object") {
    if (!isMap(doc.get("send"))) doc.set("send", doc.createNode({}));
    const s = v.send as Record<string, unknown>;
    for (const k of ["daily_cap", "recontact_after_days", "dry_run", "timezone"]) if (k in s) doc.setIn(["send", k], s[k]);
    if ("gap_seconds" in s) setList(["send", "gap_seconds"], flow(s.gap_seconds as unknown[]));
    if ("days" in s) setList(["send", "days"], flow(strList(s.days)));
    if ("hours" in s) setList(["send", "hours"], flow(strList(s.hours), true));
  }
  return saveSettings("preferences", doc.toString({ flowCollectionPadding: false, lineWidth: 0 })); // [a, b], no wrapping
}
