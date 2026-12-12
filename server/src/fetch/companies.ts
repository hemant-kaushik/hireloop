// 047: find-companies. Claude (WebSearch + WebFetch only) suggests companies with a public Greenhouse / Lever / Ashby
// board for your roles and countries. The server checks every board with one public API call before you see it,
// counts the open jobs that fit your roles, and stores it in `company_suggestions`. Nothing reaches the watchlist
// until you press Add. One run at a time, in the background; it runs only when you press Find companies.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { loadPreferences, loadProfile, skillsFromProfile, WATCH_RE, type Preferences } from "../lib/profile.js";
import { loadSkill } from "../skills/load.js";
import { askClaude, ClaudeUnavailableError, claudeBlocker } from "../skills/claude.js";
import { WEB_TOOLS } from "../skills/runner.js";
import { FETCH_BOARD } from "./boards.js";
import { sourcesConfig, titleFits } from "./index.js";
import type { BoardSource } from "./types.js";

export const MAX_COMPANIES = 15;

export const CompaniesSchema = z.object({
  companies: z
    .array(
      z.object({
        company: z.string().trim().min(1).max(120),
        board: z.string().trim().toLowerCase(),
        slug: z.string().trim().max(80),
        country: z.string().trim().toLowerCase().nullish(),
        url: z.string().trim().max(300).nullish(),
        why: z.string().trim().max(400).nullish(),
      }),
    )
    .max(40),
});
type Candidate = z.infer<typeof CompaniesSchema>["companies"][number];

export type Suggestion = {
  id: number; board: BoardSource; slug: string; company: string; country: string | null; why: string | null; url: string | null;
  jobs_total: number; jobs_fit: number; sample_titles: string[]; status: "suggested" | "added" | "dismissed"; created_at: number;
};
export type FindRun = { id: string; at: number; done: boolean; candidates: number; kept: number; dropped: { board: string; slug: string; why: string }[]; error: string | null };

let running: FindRun | null = null;
let last: FindRun | null = null;

const key = (board: string, slug: string) => `${board}:${slug}`.toLowerCase();

/** Boards to skip: the watchlist, and every board ever suggested (added, dismissed or still waiting). */
export function knownBoards(prefs: Preferences | null = null): Set<string> {
  const out = new Set<string>();
  let watch: string[] = [];
  try {
    watch = (prefs ?? loadPreferences()).sources.watchlist;
  } catch {
    /* preferences not ready: nothing to skip from there */
  }
  for (const w of watch) {
    const m = WATCH_RE.exec(w.replace(/\s*:\s*/, ":").toLowerCase());
    if (m) out.add(key(m[1], m[2]));
  }
  for (const r of db.prepare("SELECT board, slug FROM company_suggestions").all() as { board: string; slug: string }[]) out.add(key(r.board, r.slug));
  return out;
}

/** The prompt: what you look for (roles, places, stack) and what to skip. Nothing else from your profile. */
export function buildCompaniesPrompt(prefs: Preferences, skills: string[], skip: string[], keywords: string[]): string {
  const countries = prefs.countries.length ? prefs.countries : ["india"];
  const lines = [`Find up to ${MAX_COMPANIES} companies.`, ""];
  if (countries.includes("india")) {
    lines.push(`India: roles ${prefs.roles.join(", ") || "software engineer"}${prefs.locations.length ? `; places ${prefs.locations.join(", ")}` : ""}.`);
  }
  if (countries.includes("japan")) {
    const roles = prefs.japan.roles.length ? prefs.japan.roles : prefs.roles;
    lines.push(`Japan: roles ${roles.join(", ") || "software engineer"}${prefs.japan.locations.length ? `; places ${prefs.japan.locations.join(", ")}` : ""}.`);
  }
  if (keywords.length) lines.push(`Job titles that fit contain one of: ${keywords.join(", ")}.`);
  if (skills.length) lines.push(`Main stack: ${skills.slice(0, 15).join(", ")}.`);
  lines.push("", `Skip these boards (${skip.length}): ${skip.length ? skip.join(", ") : "none"}.`);
  return lines.join("\n");
}

type Checked = { ok: true; company: string; total: number; fit: number; titles: string[] } | { ok: false; why: string };

/** One public API call: does the board exist, how many jobs, how many fit your roles. */
async function checkBoard(board: BoardSource, slug: string, keywords: string[]): Promise<Checked> {
  try {
    const r = await FETCH_BOARD[board](slug);
    if (!r.jobs.length) return { ok: false, why: "no open jobs on the board" };
    const fit = r.jobs.filter((j) => titleFits(j.title, keywords));
    return { ok: true, company: r.company, total: r.jobs.length, fit: fit.length, titles: fit.slice(0, 3).map((j) => j.title) };
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message.slice(0, 200) : String(err) };
  }
}

const insert = db.prepare(`INSERT OR IGNORE INTO company_suggestions
  (board, slug, company, country, why, url, jobs_total, jobs_fit, sample_titles, status, run_id, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', ?, ?)`);

/** Checks Claude's candidates and stores the good ones. Exported for tests. */
export async function keepCandidates(run: FindRun, list: Candidate[], skip: Set<string>, keywords: string[]): Promise<void> {
  const seen = new Set<string>();
  for (const c of list.slice(0, MAX_COMPANIES * 2)) {
    const slug = c.slug.toLowerCase();
    const k = key(c.board, slug);
    const m = WATCH_RE.exec(k);
    if (!m) {
      run.dropped.push({ board: c.board, slug: c.slug, why: "not a Greenhouse / Lever / Ashby slug" });
      continue;
    }
    if (skip.has(k) || seen.has(k)) continue; // already in the watchlist or suggested before: silently skipped
    seen.add(k);
    if (run.kept >= MAX_COMPANIES) break;
    const board = m[1] as BoardSource;
    const checked = await checkBoard(board, slug, keywords);
    if (!checked.ok) {
      run.dropped.push({ board, slug, why: checked.why });
      continue;
    }
    const country = c.country === "india" || c.country === "japan" ? c.country : null;
    const url = c.url && /^https:\/\//.test(c.url) ? c.url : null;
    const company = checked.company && checked.company.toLowerCase() !== slug ? checked.company : c.company;
    const r = insert.run(board, slug, company, country, c.why ?? null, url, checked.total, checked.fit, JSON.stringify(checked.titles), run.id, Date.now());
    if (r.changes) run.kept++;
  }
}

async function run(r: FindRun): Promise<void> {
  try {
    const prefs = loadPreferences();
    let skills: string[] = [];
    try {
      skills = skillsFromProfile(loadProfile().profileMd);
    } catch {
      /* profile not ready: search by roles only */
    }
    const skip = knownBoards(prefs);
    const keywords = [...new Set([...sourcesConfig().keywords, ...sourcesConfig().japanKeywords])];
    const prompt = buildCompaniesPrompt(prefs, skills, [...skip].sort(), keywords);
    const { data } = await askClaude({
      job: "companies",
      postId: null,
      system: loadSkill("find-companies"),
      prompt,
      schema: CompaniesSchema,
      tools: WEB_TOOLS,
      timeoutMs: config.claude.findTimeoutMs,
    });
    r.candidates = data.companies.length;
    await keepCandidates(r, data.companies, skip, keywords);
  } catch (err) {
    r.error = err instanceof Error ? err.message : String(err);
  } finally {
    r.done = true;
    logEvent(null, "companies_found", { run: r.id, candidates: r.candidates, kept: r.kept, dropped: r.dropped.length, error: r.error });
    last = r;
    running = null;
  }
}

/** Starts a run in the background. Throws ClaudeUnavailableError when Claude can't run, Error when one is running. */
export function startFindCompanies(): FindRun {
  if (running) throw new Error("Already searching for companies");
  const blocked = claudeBlocker();
  if (blocked) throw blocked;
  loadPreferences(); // throws a readable message when preferences.yaml isn't ready
  const r: FindRun = { id: randomUUID(), at: Date.now(), done: false, candidates: 0, kept: 0, dropped: [], error: null };
  running = r;
  void run(r);
  return r;
}

/** Waits for the current run (tests). */
export async function waitForFind(): Promise<void> {
  for (let i = 0; i < 500 && running; i++) await new Promise((res) => setTimeout(res, 10));
}

export function suggestions(status: "suggested" | "added" | "dismissed" = "suggested"): Suggestion[] {
  const rows = db.prepare("SELECT * FROM company_suggestions WHERE status = ? ORDER BY jobs_fit DESC, jobs_total DESC, id").all(status) as (Omit<Suggestion, "sample_titles"> & { sample_titles: string })[];
  return rows.map((r) => ({ ...r, sample_titles: JSON.parse(r.sample_titles) as string[] }));
}

export function findState() {
  const counts = Object.fromEntries(
    (db.prepare("SELECT status, COUNT(*) AS n FROM company_suggestions GROUP BY status").all() as { status: string; n: number }[]).map((r) => [r.status, r.n]),
  );
  return { running: running ? { at: running.at } : null, last, counts, blocker: claudeBlocker()?.message ?? null };
}

export function getSuggestion(id: number): Suggestion | null {
  const r = db.prepare("SELECT * FROM company_suggestions WHERE id = ?").get(id) as (Omit<Suggestion, "sample_titles"> & { sample_titles: string }) | undefined;
  return r ? { ...r, sample_titles: JSON.parse(r.sample_titles) as string[] } : null;
}

export function setSuggestionStatus(id: number, status: "added" | "dismissed" | "suggested"): void {
  db.prepare("UPDATE company_suggestions SET status = ?, decided_at = ? WHERE id = ?").run(status, status === "suggested" ? null : Date.now(), id);
  logEvent(null, "company_suggestion", { id, status });
}

/** For tests. */
export const resetFindForTest = () => {
  running = null;
  last = null;
};

export { ClaudeUnavailableError };
