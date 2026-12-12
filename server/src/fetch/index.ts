// 032: fetches every configured job board and Google Jobs query, keeps the jobs whose titles fit your roles, and stores
// them like a capture from the extension. Fetching never calls an LLM: press Process afterwards.
// One fetch at a time. Each board / query is a row in `source_runs` and a `source_fetch_done` event.

import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { hasTerm } from "../lib/match.js";
import { loadPreferences, WATCH_RE, type Preferences } from "../lib/profile.js";
import { ingestJobs } from "../capture/ingest.js";
import { FETCH_BOARD } from "./boards.js";
import { fetchJapanDev } from "./japandev.js";
import { fetchSerpapi, SerpapiError } from "./serpapi.js";
import type { BoardSource, SourceJob } from "./types.js";

export type Target = { source: BoardSource | "serpapi" | "japandev"; target: string };
export type SourcesConfig = { targets: Target[]; keywords: string[]; japanKeywords: string[]; fetchAt: string; timezone: string; problems: string[] };

/** The `sources:` block of preferences.yaml, duplicates dropped. If the file doesn't load, `problems` says why. */
export function sourcesConfig(): SourcesConfig {
  const out: SourcesConfig = { targets: [], keywords: [], japanKeywords: [], fetchAt: "", timezone: "Asia/Kolkata", problems: [] };
  let p: Preferences;
  try {
    p = loadPreferences();
  } catch (err) {
    out.problems.push(err instanceof Error ? err.message : String(err));
    return out;
  }
  out.fetchAt = p.sources.fetch_at;
  out.timezone = p.send.timezone;
  const seen = new Set<string>();
  const add = (t: Target) => {
    const k = `${t.source}:${t.target}`.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.targets.push(t);
    }
  };
  for (const w of p.sources.watchlist) {
    const m = WATCH_RE.exec(w);
    if (m) add({ source: m[1] as BoardSource, target: m[2] });
  }
  for (const q of p.sources.serpapi_queries) add({ source: "serpapi", target: q });
  if (p.sources.japandev) add({ source: "japandev", target: "japan-dev.com" }); // 040
  // Title gate words: title_keywords if set, else your roles.
  const words = p.sources.title_keywords.length ? p.sources.title_keywords : p.roles;
  const clean = (list: string[]) => [...new Set(list.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  out.keywords = clean(words);
  // 041: Japan Dev uses your Japan roles when they're set (title_keywords still wins for every source).
  out.japanKeywords = clean(p.sources.title_keywords.length ? p.sources.title_keywords : p.japan.roles.length ? p.japan.roles : p.roles);
  return out;
}

/** Keep a job only if its title has one of the words (whole words, with aliases). No words = keep all. */
export const titleFits = (title: string, keywords: string[]): boolean => !keywords.length || keywords.some((k) => hasTerm(title, k));

export type TargetResult = Target & { found: number; kept: number; new_jobs: number; calls: number; error: string | null };
type FetchState = { running: boolean; run: string | null; trigger: string | null; startedAt: number | null; finishedAt: number | null; results: TargetResult[] };
const state: FetchState = { running: false, run: null, trigger: null, startedAt: null, finishedAt: null, results: [] };

const monthStart = (now = Date.now()) => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};
/** SerpApi searches made since the 1st of this month (by this HireLoop). */
export const serpapiUsedThisMonth = (now = Date.now()): number =>
  Number((db.prepare("SELECT COALESCE(SUM(calls), 0) AS n FROM source_runs WHERE source = 'serpapi' AND at >= ?").get(monthStart(now)) as { n: number }).n);

const knownKey = db.prepare("SELECT 1 FROM posts WHERE urn = ?");

async function fetchTarget(t: Target, keywords: string[]): Promise<{ jobs: SourceJob[]; calls: number; found?: number; note?: string }> {
  if (t.source === "japandev") {
    // 040: only new jobs whose link fits your keywords are downloaded, one at a time with a pause.
    const { maxJobs, delayMs } = config.japandev;
    const r = await fetchJapanDev({
      isKnown: (key) => !!knownKey.get(key),
      fits: (title) => titleFits(title, keywords),
      maxJobs,
      delayMs: () => (delayMs > 0 ? Math.max(0, delayMs - 1000 + Math.random() * 2000) : 0),
    });
    const notes = [
      r.skipped ? `${r.skipped} more new job(s) next fetch (JAPANDEV_MAX_JOBS = ${maxJobs})` : "",
      r.failed.length ? `${r.failed.length} page(s) failed: ${r.failed[0]}` : "",
    ].filter(Boolean);
    return { jobs: r.jobs, calls: 0, found: r.found, note: notes.join("; ") || undefined };
  }
  if (t.source !== "serpapi") return { jobs: (await FETCH_BOARD[t.source](t.target)).jobs, calls: 0 };
  if (!config.sources.serpapiKey) throw new Error("SERPAPI_KEY isn't set in server/.env, so Google Jobs searches are skipped");
  return fetchSerpapi(t.target, config.sources.serpapiKey, config.sources.serpapiTimeoutMs);
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** Runs one fetch (waits for it). Returns the result per board / query. Throws 409 if a fetch is already running. */
export async function fetchAll(trigger: "manual" | "daily" = "manual", now = Date.now()): Promise<FetchState> {
  if (state.running) throw Object.assign(new Error("A fetch is already running"), { status: 409 });
  const cfg = sourcesConfig();
  Object.assign(state, { running: true, run: randomUUID().slice(0, 8), trigger, startedAt: now, finishedAt: null, results: [] });
  try {
    let serpBudget = Math.max(0, config.sources.serpapiMonthlyCap - serpapiUsedThisMonth(now));
    // Boards first, then Google Jobs: a job found in both is stored with the company's own posting as its link.
    const boards = cfg.targets.filter((t) => t.source !== "serpapi");
    const searches = cfg.targets.filter((t) => t.source === "serpapi");
    const one = async (t: Target) => {
      const r: TargetResult = { ...t, found: 0, kept: 0, new_jobs: 0, calls: 0, error: null };
      try {
        if (t.source === "serpapi") {
          if (serpBudget <= 0) throw new Error(`SerpApi monthly cap reached (${config.sources.serpapiMonthlyCap} searches, SERPAPI_MONTHLY_CAP); next month it starts again`);
          serpBudget--;
        }
        const keywords = t.source === "japandev" ? cfg.japanKeywords : cfg.keywords;
        const { jobs, calls, found, note } = await fetchTarget(t, keywords);
        r.calls = calls;
        r.found = found ?? jobs.length;
        if (note) r.error = note.slice(0, 500); // 040: shown in the last-fetch table; the jobs that came in are kept
        const kept = jobs.filter((j) => titleFits(j.title, keywords));
        r.kept = kept.length;
        const res = ingestJobs(kept);
        r.new_jobs = res.inserted;
        logEvent(null, "source_fetch_done", { run: state.run, trigger, source: t.source, target: t.target, found: r.found, kept: r.kept, new: res.inserted, also_seen: res.duplicates, ...(note ? { note } : {}) });
      } catch (err) {
        if (t.source === "serpapi" && !/monthly cap|isn't set/.test(String(err))) r.calls = err instanceof SerpapiError ? err.calls : 1; // a failed search may still count
        r.error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        logEvent(null, "source_fetch_done", { run: state.run, trigger, source: t.source, target: t.target, error: r.error });
      }
      db
        .prepare("INSERT INTO source_runs (run, at, trigger, source, target, found, kept, new_jobs, calls, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(state.run, now, trigger, r.source, r.target, r.found, r.kept, r.new_jobs, r.calls, r.error);
      state.results.push(r);
    };
    await pool(boards, 4, one);
    await pool(searches, 2, one);
    const total = state.results.reduce((n, r) => n + r.new_jobs, 0);
    console.log(`[sources] ${trigger} fetch: ${cfg.targets.length} source(s), ${total} new job(s)${state.results.some((r) => r.error) ? `, ${state.results.filter((r) => r.error).length} error(s)` : ""}`);
    return { ...state, results: [...state.results] };
  } finally {
    state.running = false;
    state.finishedAt = Date.now();
  }
}

/** Starts a fetch in the background (the button). */
export function startFetch(trigger: "manual" | "daily" = "manual"): void {
  void fetchAll(trigger).catch((err) => console.error("[sources] fetch failed", err));
}

type RunRow = { run: string; at: number; trigger: string; source: string; target: string; found: number; kept: number; new_jobs: number; calls: number; error: string | null };

export function sourcesStatus(now = Date.now()) {
  const cfg = sourcesConfig();
  const last = db.prepare("SELECT run FROM source_runs ORDER BY id DESC LIMIT 1").get() as { run: string } | undefined;
  const lastRows = last ? (db.prepare("SELECT * FROM source_runs WHERE run = ? ORDER BY id").all(last.run) as RunRow[]) : [];
  return {
    running: state.running,
    startedAt: state.startedAt,
    lastRun: lastRows.length ? { run: lastRows[0].run, at: lastRows[0].at, trigger: lastRows[0].trigger, results: lastRows } : null,
    targets: cfg.targets,
    keywords: cfg.keywords,
    fetchAt: cfg.fetchAt,
    timezone: cfg.timezone,
    problems: cfg.problems,
    serpapi: { configured: !!config.sources.serpapiKey, usedThisMonth: serpapiUsedThisMonth(now), cap: config.sources.serpapiMonthlyCap },
  };
}

// ---------- daily fetch ----------

/** "YYYY-MM-DD" and "HH:MM" of `at` in a time zone. */
function localParts(at: number, timezone: string): { date: string; time: string } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** True if the daily fetch should run now: fetch_at has passed today and no daily fetch ran today. Pure, for tests. */
export function dailyDue(fetchAt: string, timezone: string, lastDailyAt: number | null, now = Date.now()): boolean {
  if (!fetchAt) return false;
  const today = localParts(now, timezone);
  if (today.time < fetchAt) return false;
  return !lastDailyAt || localParts(lastDailyAt, timezone).date !== today.date;
}

let timer: NodeJS.Timeout | null = null;
/** Called once from index.ts: checks every minute. */
export function startDailyFetch(): void {
  if (timer) return;
  const check = () => {
    try {
      const cfg = sourcesConfig();
      if (!cfg.fetchAt || !cfg.targets.length || state.running) return;
      const last = db.prepare("SELECT MAX(at) AS at FROM source_runs WHERE trigger = 'daily'").get() as { at: number | null };
      if (dailyDue(cfg.fetchAt, cfg.timezone, last.at)) startFetch("daily");
    } catch (err) {
      console.error("[sources] daily check", err);
    }
  };
  timer = setInterval(check, 60_000);
  timer.unref();
}
