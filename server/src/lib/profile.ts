// Reads and validates the user's profile files (profile/). Read fresh on every
// call, with no cache: the files are tiny, and edits should show up without a restart.

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import { config } from "../config.js";
import { COUNTRIES, type Country } from "./country.js";
import type { Currency } from "./salary.js";
import { RULE_IDS } from "../pipeline/prefilter.js";
import { checkEmailSettings } from "./email-settings.js";

export type FileState = "ok" | "missing" | "template" | "invalid";

export type FileStatus = {
  state: FileState;
  path: string; // relative to project root, for display
  reason?: string; // why it isn't ok
  fix?: string; // what to do about it
  warnings?: string[]; // ok, but worth knowing
};

export type ProfileStatus = {
  ready: boolean;
  files: { profile: FileStatus; preferences: FileStatus; resume: FileStatus; email: FileStatus };
};

export type Preferences = {
  roles: string[];
  my_experience_years: number;
  accept_exp_range: [number, number];
  min_score: number; // optional (025); a fitting role scoring below this is filtered out; 0 = off
  locations: string[];
  must_have_any: string[];
  avoid: string[];
  block_authors: string[]; // optional; whole-word phrase match on the author name
  disable_rules: string[]; // optional; pre-filter rule ids to switch off
  max_post_age_days: number | null; // optional (015); drop posts LinkedIn labels this many days old or more; null = off
  send: {
    daily_cap: number;
    gap_seconds: [number, number];
    recontact_after_days: number;
    dry_run: boolean;
    days: string[]; // send window (013): weekdays, e.g. [mon, tue, wed, thu, fri]
    hours: [string, string]; // "HH:MM" start/end, in `timezone`
    timezone: string; // IANA, e.g. Asia/Kolkata
  };
  search: SearchPrefs; // 027: auto search runner (optional block; defaults fill every gap)
  sources: SourcesPrefs; // 032: job boards + Google Jobs fetched by the server (optional block)
  countries: Country[]; // 041: which countries you want jobs from; missing = [india]
  min_salary_lpa: number; // 041: India jobs stating a yearly salary below this are filtered out; 0 = off
  japan: JapanPrefs; // 041: the job filters for Japan jobs (the top-level ones are India's)
};

/** 041: Japan's job filters. Same meaning as the top-level (India) fields. */
export type JapanPrefs = {
  roles: string[]; // empty = your India roles
  locations: string[];
  accept_exp_range: [number, number];
  must_have_any: string[];
  avoid: string[];
  min_score: number;
  min_salary_jpy: number; // yen a year; 0 = off
  drop_residents_only: boolean; // drop jobs that need you to already live in Japan
};
const JAPAN_KEYS = ["roles", "locations", "accept_exp_range", "must_have_any", "avoid", "min_score", "min_salary_jpy", "drop_residents_only"];

/** 041: the filter fields rules.ts uses for a job in this country. */
export type CountryPrefs = Pick<Preferences, "roles" | "my_experience_years" | "accept_exp_range" | "locations" | "must_have_any" | "avoid" | "disable_rules" | "min_score"> & {
  min_salary: { amount: number; currency: Currency } | null;
};

/** Older callers (tests, replay) may pass preferences without the 041 fields: Japan then uses the India filters. */
export type PrefsInput = Pick<Preferences, "roles" | "my_experience_years" | "accept_exp_range" | "locations" | "must_have_any" | "avoid" | "disable_rules" | "min_score"> &
  Partial<Pick<Preferences, "japan" | "min_salary_lpa">>;

export function prefsFor(p: PrefsInput, country: Country): CountryPrefs {
  const shared = { my_experience_years: p.my_experience_years, disable_rules: p.disable_rules };
  if (country === "japan" && p.japan) {
    const j = p.japan;
    return {
      ...shared, roles: j.roles.length ? j.roles : p.roles, locations: j.locations, accept_exp_range: j.accept_exp_range,
      must_have_any: j.must_have_any, avoid: j.avoid, min_score: j.min_score,
      min_salary: j.min_salary_jpy > 0 ? { amount: j.min_salary_jpy, currency: "JPY" } : null,
    };
  }
  return {
    ...shared, roles: p.roles, locations: p.locations, accept_exp_range: p.accept_exp_range, must_have_any: p.must_have_any,
    avoid: p.avoid, min_score: p.min_score, min_salary: (p.min_salary_lpa ?? 0) > 0 ? { amount: (p.min_salary_lpa ?? 0) * 1e5, currency: "INR" } : null,
  };
}

/** 032: server-fetched job sources. */
export type SourcesPrefs = {
  watchlist: string[]; // "greenhouse:acme" | "lever:globex" | "ashby:initech"
  serpapi_queries: string[]; // Google Jobs searches; "query | location" sets a location
  title_keywords: string[]; // keep a job only if its title has one; empty = use `roles`
  fetch_at: string; // "HH:MM" daily fetch in send.timezone; "" = button only
  japandev: boolean; // 040: fetch Japan Dev (japan-dev.com) too
};
export const SOURCES_DEFAULTS: SourcesPrefs = { watchlist: [], serpapi_queries: [], title_keywords: [], fetch_at: "", japandev: false };
export const BOARDS = ["greenhouse", "lever", "ashby"] as const;
export const WATCH_RE = /^(greenhouse|lever|ashby):([A-Za-z0-9][A-Za-z0-9._-]{0,79})$/;

export type SearchPrefs = {
  queries: string[];
  date_posted: "past-24h" | "past-week" | "past-month";
  posts_per_query: number;
  max_minutes_per_query: number;
  max_queries_per_run: number;
  max_runs_per_day: number;
  min_hours_between_runs: number;
  active_hours: [string, string];
  auto_scroll: boolean;
  auto_start: boolean;
};

export const SEARCH_DEFAULTS: SearchPrefs = {
  queries: [],
  date_posted: "past-week",
  posts_per_query: 150,
  max_minutes_per_query: 6,
  max_queries_per_run: 6,
  max_runs_per_day: 2,
  min_hours_between_runs: 3,
  active_hours: ["09:00", "22:00"],
  auto_scroll: true,
  auto_start: false,
};
/** Hard ceilings: a value above these is lowered to them, whatever the file says. */
export const SEARCH_CEILINGS = { posts_per_query: 200, max_minutes_per_query: 10, max_queries_per_run: 10, max_runs_per_day: 3, min_hours_between_runs_floor: 1 };
const DATE_POSTED = ["past-24h", "past-week", "past-month"] as const;

export type Profile = { profileMd: string; preferences: Preferences; resumePath: string };

const MIN_PROFILE_CHARS = 200;
const MAX_RESUME_BYTES = 10 * 1024 * 1024;

// Resolved on every call, in config.profileDir.
const paths = {
  get profile() {
    return path.join(config.profileDir, "profile.md");
  },
  get profileExample() {
    return path.join(config.profileDir, "profile.example.md");
  },
  get preferences() {
    return path.join(config.profileDir, "preferences.yaml");
  },
  get resume() {
    return path.join(config.profileDir, "resume.pdf");
  },
};

const rel = (p: string) => `profile/${path.basename(p)}`;

// ---------- profile.md ----------

// Placeholders look like <Your Full Name>. Markdown autolinks (<https://…>,
// <me@x.com>) are real content, unless they are the template's own sample values.
const TEMPLATE_SAMPLES = ["your-handle", "you@example.com", "your-site.dev", "98xxxxxxxx"];

export function findPlaceholders(md: string): string[] {
  const noComments = md.replace(/<!--[\s\S]*?-->/g, "");
  const found: string[] = [];
  for (const m of noComments.matchAll(/<([^<>\n]{1,120})>/g)) {
    const inner = m[1].trim();
    const isAutolink = /^(https?:\/\/|mailto:)\S+$/i.test(inner) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inner);
    const isSample = TEMPLATE_SAMPLES.some((s) => inner.toLowerCase().includes(s));
    if (!isAutolink || isSample) found.push(m[0]);
  }
  return found;
}

function checkProfileMd(): FileStatus & { content?: string } {
  if (!existsSync(paths.profile)) {
    return { path: rel(paths.profile), state: "missing", reason: "File not found.", fix: `cp profile/profile.example.md profile/profile.md` };
  }
  return profileContentStatus(readFileSync(paths.profile, "utf8"));
}

/** Validates profile.md text (from disk, or from the Settings editor before saving: 018). */
export function profileContentStatus(content: string): FileStatus & { content?: string } {
  const base = { path: rel(paths.profile) };
  const example = existsSync(paths.profileExample) ? readFileSync(paths.profileExample, "utf8") : null;
  const editFix = `Open profile/profile.md and replace every <…> placeholder with your details.`;

  if (example !== null && content.trim() === example.trim()) {
    return { ...base, state: "template", reason: "Still the unedited template.", fix: editFix };
  }
  const placeholders = findPlaceholders(content);
  if (placeholders.length > 0) {
    const shown = placeholders.slice(0, 3).join(", ");
    const more = placeholders.length > 3 ? ` and ${placeholders.length - 3} more` : "";
    return { ...base, state: "template", reason: `${placeholders.length} placeholder(s) left: ${shown}${more}.`, fix: editFix };
  }
  const visible = content.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (visible.length < MIN_PROFILE_CHARS) {
    return {
      ...base,
      state: "invalid",
      reason: `Too short (${visible.length} characters). Drafts need real detail to work from.`,
      fix: "Add your summary, skills, experience and projects.",
    };
  }
  return { ...base, state: "ok", content };
}

// ---------- preferences.yaml ----------

type Issues = { errors: string[]; warnings: string[] };

function stringList(obj: Record<string, unknown>, key: string, issues: Issues, opts: { required?: boolean } = {}): string[] {
  const v = obj[key];
  if (v === undefined || v === null) {
    if (opts.required) issues.errors.push(`\`${key}\` is required (a list, e.g. [backend, node]).`);
    return [];
  }
  if (!Array.isArray(v)) {
    issues.errors.push(`\`${key}\` must be a list, e.g. [a, b].`);
    return [];
  }
  const out = v.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (opts.required && out.length === 0) issues.errors.push(`\`${key}\` must have at least one entry.`);
  return out;
}

function num(v: unknown, key: string, issues: Issues, opts: { def?: number; min?: number; max?: number; int?: boolean }): number {
  if (v === undefined || v === null) {
    if (opts.def !== undefined) return opts.def;
    issues.errors.push(`\`${key}\` is required (a number).`);
    return NaN;
  }
  if (typeof v !== "number" || !Number.isFinite(v)) {
    issues.errors.push(`\`${key}\` must be a number, got ${JSON.stringify(v)}.`);
    return NaN;
  }
  if (opts.int && !Number.isInteger(v)) issues.errors.push(`\`${key}\` must be a whole number.`);
  if (opts.min !== undefined && v < opts.min) issues.errors.push(`\`${key}\` must be ≥ ${opts.min}.`);
  if (opts.max !== undefined && v > opts.max) issues.errors.push(`\`${key}\` must be ≤ ${opts.max}.`);
  return v;
}

function range(v: unknown, key: string, issues: Issues, opts: { def?: [number, number]; min?: number }): [number, number] {
  if ((v === undefined || v === null) && opts.def) return opts.def;
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === "number" && Number.isFinite(x))) {
    issues.errors.push(`\`${key}\` must be two numbers [min, max].`);
    return [NaN, NaN];
  }
  const [lo, hi] = v as [number, number];
  if (lo > hi) issues.errors.push(`\`${key}\`: min (${lo}) is greater than max (${hi}).`);
  if (opts.min !== undefined && lo < opts.min) issues.errors.push(`\`${key}\`: min must be ≥ ${opts.min}.`);
  return [lo, hi];
}

const TOP_KEYS = ["roles", "my_experience_years", "accept_exp_range", "min_score", "locations", "must_have_any", "avoid", "block_authors", "disable_rules", "max_post_age_days", "send", "search", "sources", "countries", "min_salary_lpa", "japan"];
const SEND_KEYS = ["daily_cap", "gap_seconds", "recontact_after_days", "dry_run", "days", "hours", "timezone"];
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function sendWindow(send: Record<string, unknown>, issues: Issues): { days: string[]; hours: [string, string]; timezone: string } {
  let days = ["mon", "tue", "wed", "thu", "fri"];
  if (send.days !== undefined && send.days !== null) {
    if (!Array.isArray(send.days) || !send.days.length) issues.errors.push("`send.days` must be a list like [mon, tue, wed, thu, fri].");
    else {
      // "mon" or "monday" both work
      const raw = send.days.map((d) => String(d).trim().toLowerCase());
      const FULL = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
      const bad = raw.filter((d) => !(d.length >= 3 && FULL.some((f) => f.startsWith(d))));
      days = raw.map((d) => d.slice(0, 3));
      if (bad.length) issues.errors.push(`\`send.days\`: unknown day(s) ${bad.join(", ")}. Use mon, tue, wed, thu, fri, sat, sun.`);
    }
  }
  let hours: [string, string] = ["09:30", "18:30"];
  if (send.hours !== undefined && send.hours !== null) {
    const h = send.hours;
    if (!Array.isArray(h) || h.length !== 2 || !h.every((x) => typeof x === "string" && HHMM.test(x.trim()))) {
      issues.errors.push('`send.hours` must be two quoted times like ["09:30", "18:30"].');
    } else {
      hours = [h[0].trim(), h[1].trim()];
      if (hours[0] >= hours[1]) issues.errors.push("`send.hours`: the start must be before the end.");
    }
  }
  let timezone = "Asia/Kolkata";
  if (typeof send.timezone === "string" && send.timezone.trim()) {
    timezone = send.timezone.trim();
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      issues.errors.push(`\`send.timezone\`: unknown time zone "${timezone}" (e.g. Asia/Kolkata).`);
    }
  }
  return { days, hours, timezone };
}

/**
 * The `search:` block (027). Never an error: a bad value falls back to its default with a warning, so a typo
 * here can't stop filtering or sending. Values above the hard ceilings are lowered to them.
 */
export function searchPrefs(raw: unknown, warnings: string[]): SearchPrefs {
  const out: SearchPrefs = { ...SEARCH_DEFAULTS, queries: [], active_hours: [...SEARCH_DEFAULTS.active_hours] };
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    warnings.push("`search` must be a mapping; the auto search runner uses its defaults.");
    return out;
  }
  const o = raw as Record<string, unknown>;
  const KEYS = Object.keys(SEARCH_DEFAULTS);
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) warnings.push(`Unknown key \`search.${k}\` is ignored.`);
  const bad = (k: string, what: string) => warnings.push(`\`search.${k}\` must be ${what}; using ${JSON.stringify((SEARCH_DEFAULTS as Record<string, unknown>)[k])}.`);

  if (o.queries !== undefined && o.queries !== null) {
    if (!Array.isArray(o.queries)) bad("queries", "a list of search strings");
    else {
      const seen = new Set<string>();
      for (const q of o.queries) {
        const t = String(q ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
        if (t && !seen.has(t.toLowerCase())) {
          seen.add(t.toLowerCase());
          out.queries.push(t);
        }
      }
    }
  }
  if (o.date_posted !== undefined && o.date_posted !== null) {
    const d = String(o.date_posted).trim().toLowerCase();
    if ((DATE_POSTED as readonly string[]).includes(d)) out.date_posted = d as SearchPrefs["date_posted"];
    else bad("date_posted", DATE_POSTED.join(" | "));
  }
  const int = (k: "posts_per_query" | "max_minutes_per_query" | "max_queries_per_run" | "max_runs_per_day", min: number, ceil: number) => {
    const v = o[k];
    if (v === undefined || v === null) return;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min) return bad(k, `a whole number ≥ ${min}`);
    if (v > ceil) warnings.push(`\`search.${k}\` is capped at ${ceil}.`);
    out[k] = Math.min(v, ceil);
  };
  int("posts_per_query", 10, SEARCH_CEILINGS.posts_per_query);
  int("max_minutes_per_query", 1, SEARCH_CEILINGS.max_minutes_per_query);
  int("max_queries_per_run", 1, SEARCH_CEILINGS.max_queries_per_run);
  int("max_runs_per_day", 1, SEARCH_CEILINGS.max_runs_per_day);
  if (o.min_hours_between_runs !== undefined && o.min_hours_between_runs !== null) {
    const v = o.min_hours_between_runs;
    if (typeof v !== "number" || !Number.isFinite(v)) bad("min_hours_between_runs", "a number of hours");
    else {
      if (v < SEARCH_CEILINGS.min_hours_between_runs_floor) warnings.push(`\`search.min_hours_between_runs\` can't be under ${SEARCH_CEILINGS.min_hours_between_runs_floor}.`);
      out.min_hours_between_runs = Math.max(v, SEARCH_CEILINGS.min_hours_between_runs_floor);
    }
  }
  if (o.active_hours !== undefined && o.active_hours !== null) {
    const h = o.active_hours;
    if (!Array.isArray(h) || h.length !== 2 || !h.every((x) => typeof x === "string" && HHMM.test(x.trim())) || h[0].trim() >= h[1].trim()) {
      bad("active_hours", 'two quoted times, start before end, like ["09:00", "22:00"]');
    } else out.active_hours = [h[0].trim(), h[1].trim()];
  }
  for (const k of ["auto_scroll", "auto_start"] as const) {
    const v = o[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== "boolean") bad(k, "true or false");
    else out[k] = v;
  }
  return out;
}

/** The `sources:` block (032). Like `search:`, never an error: bad entries are dropped with a warning. */
export function sourcesPrefs(raw: unknown, warnings: string[]): SourcesPrefs {
  const out: SourcesPrefs = { ...SOURCES_DEFAULTS, watchlist: [], serpapi_queries: [], title_keywords: [] };
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    warnings.push("`sources` must be a mapping; no job sources are fetched.");
    return out;
  }
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!Object.hasOwn(SOURCES_DEFAULTS, k)) warnings.push(`Unknown key \`sources.${k}\` is ignored.`);
  const list = (k: "watchlist" | "serpapi_queries" | "title_keywords", max: number, check?: (t: string) => string | null): string[] => {
    const v = o[k];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      warnings.push(`\`sources.${k}\` must be a list; ignored.`);
      return [];
    }
    const seen = new Set<string>();
    const res: string[] = [];
    for (const x of v) {
      const t = String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      if (!t || seen.has(t.toLowerCase())) continue;
      const why = check?.(t);
      if (why) {
        warnings.push(why);
        continue;
      }
      seen.add(t.toLowerCase());
      res.push(t);
    }
    if (res.length > max) warnings.push(`\`sources.${k}\` is capped at ${max} entries.`);
    return res.slice(0, max);
  };
  out.watchlist = list("watchlist", 100, (t) =>
    WATCH_RE.test(t.replace(/\s*:\s*/, ":").toLowerCase()) ? null : `\`sources.watchlist\`: "${t}" isn't board:slug (board = ${BOARDS.join(", ")}); ignored.`,
  ).map((t) => {
    const [board, slug] = t.replace(/\s*:\s*/, ":").split(":");
    return `${board.toLowerCase()}:${slug}`;
  });
  out.serpapi_queries = list("serpapi_queries", 20);
  out.title_keywords = list("title_keywords", 50);
  if (o.fetch_at !== undefined && o.fetch_at !== null && String(o.fetch_at).trim() !== "") {
    const t = String(o.fetch_at).trim();
    if (HHMM.test(t)) out.fetch_at = t;
    else warnings.push(`\`sources.fetch_at\` must be a quoted time like "08:30" (or empty); the daily fetch is off.`);
  }
  if (o.japandev !== undefined && o.japandev !== null) {
    if (typeof o.japandev === "boolean") out.japandev = o.japandev;
    else warnings.push("`sources.japandev` must be true or false; Japan Dev isn't fetched.");
  }
  return out;
}

/** 041: `countries:`. Missing = [india] (how it worked before Japan). */
function countriesOf(v: unknown, issues: Issues): Country[] {
  if (v === undefined || v === null) return ["india"];
  if (!Array.isArray(v)) {
    issues.errors.push("`countries` must be a list, e.g. [india, japan].");
    return ["india"];
  }
  const raw = [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  const bad = raw.filter((c) => !(COUNTRIES as readonly string[]).includes(c));
  if (bad.length) issues.errors.push(`\`countries\`: unknown ${bad.join(", ")}. Use ${COUNTRIES.join(", ")}.`);
  const out = raw.filter((c): c is Country => (COUNTRIES as readonly string[]).includes(c));
  if (!out.length && !bad.length) issues.errors.push("`countries` must have at least one of india, japan.");
  return out.length ? out : ["india"];
}

/** 041: the `japan:` block. Missing = no location / skill filters, your India roles and experience range. */
function japanPrefs(raw: unknown, india: { accept_exp_range: [number, number] }, issues: Issues): JapanPrefs {
  const out: JapanPrefs = {
    roles: [], locations: [], accept_exp_range: india.accept_exp_range, must_have_any: [], avoid: [], min_score: 0, min_salary_jpy: 0, drop_residents_only: true,
  };
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    issues.errors.push("`japan` must be a mapping (roles:, locations:, …).");
    return out;
  }
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!JAPAN_KEYS.includes(k)) issues.warnings.push(`Unknown key \`japan.${k}\` is ignored.`);
  const list = (k: string) => stringList({ [`japan.${k}`]: o[k] }, `japan.${k}`, issues);
  out.roles = list("roles");
  out.locations = list("locations");
  out.must_have_any = list("must_have_any");
  out.avoid = list("avoid");
  if (o.accept_exp_range !== undefined && o.accept_exp_range !== null) out.accept_exp_range = range(o.accept_exp_range, "japan.accept_exp_range", issues, { min: 0 });
  out.min_score = num(o.min_score, "japan.min_score", issues, { def: 0, min: 0, max: 100 });
  out.min_salary_jpy = num(o.min_salary_jpy, "japan.min_salary_jpy", issues, { def: 0, min: 0, max: 100_000_000 });
  if (o.drop_residents_only !== undefined && o.drop_residents_only !== null) {
    if (typeof o.drop_residents_only === "boolean") out.drop_residents_only = o.drop_residents_only;
    else issues.errors.push("`japan.drop_residents_only` must be true or false.");
  }
  return out;
}

export function validatePreferences(raw: unknown): { prefs?: Preferences } & Issues {
  const issues: Issues = { errors: [], warnings: [] };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    issues.errors.push("The file must be a YAML mapping (key: value lines).");
    return issues;
  }
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) if (!TOP_KEYS.includes(k)) issues.warnings.push(`Unknown key \`${k}\` is ignored.`);

  const sendRaw = obj.send ?? {};
  if (typeof sendRaw !== "object" || Array.isArray(sendRaw)) issues.errors.push("`send` must be a mapping.");
  const send = (typeof sendRaw === "object" && !Array.isArray(sendRaw) ? sendRaw : {}) as Record<string, unknown>;
  for (const k of Object.keys(send)) if (!SEND_KEYS.includes(k)) issues.warnings.push(`Unknown key \`send.${k}\` is ignored.`);

  let dryRun = true; // safe default: never email HR unless explicitly turned off
  if (send.dry_run !== undefined && send.dry_run !== null) {
    if (typeof send.dry_run !== "boolean") issues.errors.push("`send.dry_run` must be true or false.");
    else dryRun = send.dry_run;
  }

  const prefs: Preferences = {
    roles: stringList(obj, "roles", issues, { required: true }),
    my_experience_years: num(obj.my_experience_years, "my_experience_years", issues, { min: 0, max: 60 }),
    accept_exp_range: range(obj.accept_exp_range, "accept_exp_range", issues, { min: 0 }),
    min_score: num(obj.min_score, "min_score", issues, { def: 0, min: 0, max: 100 }),
    locations: stringList(obj, "locations", issues),
    must_have_any: stringList(obj, "must_have_any", issues),
    avoid: stringList(obj, "avoid", issues),
    block_authors: stringList(obj, "block_authors", issues),
    disable_rules: stringList(obj, "disable_rules", issues),
    max_post_age_days:
      obj.max_post_age_days === undefined || obj.max_post_age_days === null
        ? null
        : num(obj.max_post_age_days, "max_post_age_days", issues, { min: 1, max: 365, int: true }),
    send: {
      daily_cap: num(send.daily_cap, "send.daily_cap", issues, { def: 25, min: 1, max: 100, int: true }),
      gap_seconds: range(send.gap_seconds, "send.gap_seconds", issues, { def: [60, 120], min: 10 }),
      recontact_after_days: num(send.recontact_after_days, "send.recontact_after_days", issues, { def: 30, min: 0, int: true }),
      dry_run: dryRun,
      ...sendWindow(send, issues),
    },
    search: searchPrefs(obj.search, issues.warnings),
    sources: sourcesPrefs(obj.sources, issues.warnings),
    countries: countriesOf(obj.countries, issues),
    min_salary_lpa: num(obj.min_salary_lpa, "min_salary_lpa", issues, { def: 0, min: 0, max: 1000 }),
    japan: { roles: [], locations: [], accept_exp_range: [0, 0], must_have_any: [], avoid: [], min_score: 0, min_salary_jpy: 0, drop_residents_only: true },
  };
  prefs.japan = japanPrefs(obj.japan, prefs, issues);
  if (prefs.sources.japandev && !prefs.countries.includes("japan")) {
    issues.warnings.push("Japan Dev is on but `countries` has no japan, so its jobs are dropped as Outside your countries.");
  }
  if (prefs.countries.includes("japan") && obj.japan && prefs.japan.locations.length === 0) {
    issues.warnings.push("`japan.locations` is empty, so Japan jobs won't be filtered by location.");
  }
  const badRules = prefs.disable_rules.filter((r) => !(RULE_IDS as readonly string[]).includes(r));
  if (badRules.length) issues.errors.push(`\`disable_rules\`: unknown rule(s) ${badRules.join(", ")}. Valid: ${RULE_IDS.join(", ")}.`);
  if (prefs.locations.length === 0) issues.warnings.push("`locations` is empty, so posts won't be filtered by location.");
  return issues.errors.length ? issues : { ...issues, prefs };
}

function checkPreferences(): FileStatus & { prefs?: Preferences } {
  if (!existsSync(paths.preferences)) {
    return { path: rel(paths.preferences), state: "missing", reason: "File not found.", fix: `cp profile/preferences.example.yaml profile/preferences.yaml` };
  }
  return preferencesContentStatus(readFileSync(paths.preferences, "utf8"));
}

/** Validates preferences.yaml text (from disk, or from the Settings form/editor before saving: 018). */
export function preferencesContentStatus(text: string): FileStatus & { prefs?: Preferences } {
  const base = { path: rel(paths.preferences) };
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    const where = err instanceof YAMLParseError && err.linePos ? ` (line ${err.linePos[0].line})` : "";
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ...base, state: "invalid", reason: `YAML syntax error${where}: ${msg}`, fix: `Fix the syntax in profile/preferences.yaml.` };
  }
  const { prefs, errors, warnings } = validatePreferences(raw);
  const w = warnings.length ? { warnings } : {};
  if (!prefs) {
    return { ...base, ...w, state: "invalid", reason: errors.join(" "), fix: `Edit profile/preferences.yaml (see profile/preferences.example.yaml).` };
  }
  if (!prefs.send.dry_run) (w.warnings ??= []).push("dry_run is off: approved emails go to real HR addresses.");
  return { ...base, ...w, state: "ok", prefs };
}

// ---------- resume.pdf ----------

function checkResume(): FileStatus {
  const base = { path: rel(paths.resume) };
  const fix = `Copy your resume to profile/resume.pdf`;
  if (!existsSync(paths.resume)) return { ...base, state: "ok", reason: "Not added (optional: emails link your Drive resumes from email.yaml)." };
  const size = statSync(paths.resume).size;
  if (size === 0) return { ...base, state: "invalid", reason: "File is empty.", fix };
  if (size > MAX_RESUME_BYTES) {
    return { ...base, state: "invalid", reason: `Too large (${(size / 1048576).toFixed(1)} MB, max 10 MB).`, fix: "Export a smaller PDF." };
  }
  const head = readFileSync(paths.resume).subarray(0, 5).toString("latin1");
  if (head !== "%PDF-") return { ...base, state: "invalid", reason: "Not a PDF (the file doesn't start with %PDF-).", fix };
  const warnings = size > 2 * 1048576 ? [`Large file (${(size / 1048576).toFixed(1)} MB); under 2 MB is kinder to inboxes.`] : undefined;
  return { ...base, state: "ok", ...(warnings && { warnings }) };
}

// ---------- public API ----------

export function checkProfile(): ProfileStatus {
  const strip = <T extends FileStatus>({ state, path, reason, fix, warnings }: T): FileStatus => ({
    state,
    path,
    ...(reason && { reason }),
    ...(fix && { fix }),
    ...(warnings && { warnings }),
  });
  const safe = (fn: () => FileStatus, p: string): FileStatus => {
    try {
      return strip(fn());
    } catch (err) {
      return { state: "invalid", path: rel(p), reason: `Could not read: ${err instanceof Error ? err.message : String(err)}` };
    }
  };
  const files = {
    profile: safe(checkProfileMd, paths.profile),
    preferences: safe(checkPreferences, paths.preferences),
    resume: safe(checkResume, paths.resume),
    email: safe(checkEmailSettings, path.join(config.profileDir, "email.yaml")),
  };
  // email.yaml is only needed for drafts (012), so it doesn't block "ready" (capture + filtering).
  // email.yaml is only needed for drafts (012). resume.pdf is optional since 012: emails link Drive resumes (018).
  return { ready: files.profile.state === "ok" && files.preferences.state === "ok", files };
}

/** Just preferences.yaml (027: the search runner doesn't need profile.md). Throws with a readable message. */
export function loadPreferences(): Preferences {
  const p = checkPreferences();
  if (p.state !== "ok") throw new Error(`${p.path} is ${p.state}${p.reason ? ` (${p.reason})` : ""}`);
  return p.prefs!;
}

/** For pipeline stages (Phases 2–3). Throws with a readable message if anything isn't ok. */
export function loadProfile(): Profile {
  const p = checkProfileMd();
  const prefs = checkPreferences();
  const bad = [p, prefs].filter((f) => f.state !== "ok"); // resume.pdf is optional (018)
  if (bad.length) throw new Error(`Profile not ready: ${bad.map((f) => `${f.path} is ${f.state}${f.reason ? ` (${f.reason})` : ""}`).join("; ")}`);
  return { profileMd: p.content!, preferences: prefs.prefs!, resumePath: paths.resume };
}

/** Words from the "## Skills" section of profile.md, split on commas/slashes. Used locally for scoring; never sent anywhere. */
export function skillsFromProfile(md: string): string[] {
  const m = md.match(/^##\s*(?:technical\s+)?skills\b[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im);
  if (!m) return [];
  const out = new Set<string>();
  for (const line of m[1].split("\n")) {
    const body = line.replace(/^\s*[-*]\s*/, "").replace(/^[^:]{1,40}:\s*/, ""); // drop "- Backend:" labels
    for (const part of body.split(/[,/;]|\band\b/)) {
      const t = part.replace(/\(.*?\)/g, "").trim().toLowerCase();
      if (t && t.length <= 40) out.add(t);
    }
  }
  return [...out];
}

export type Contact = { name: string | null; email: string | null; phone: string | null; linkedin: string | null; github: string | null };

/** Name (the "# " heading) and the "## Contact" lines of profile.md. Used locally for the signature; never sent to an LLM. */
export function contactFromProfile(md: string): Contact {
  const name = md.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() ?? null;
  const section = md.match(/^##\s*contact\b[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im)?.[1] ?? "";
  const field = (label: string) => {
    const m = section.match(new RegExp(`^\\s*[-*]\\s*(?:${label})\\s*:\\s*(.+?)\\s*$`, "im"));
    const v = m?.[1].replace(/^<|>$/g, "").trim();
    return v ? v : null;
  };
  return { name, email: field("e-?mail"), phone: field("phone|mobile"), linkedin: field("linkedin"), github: field("github") };
}
