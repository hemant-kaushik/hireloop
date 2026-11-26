// Auto search runner (027): limits, query rotation and the run log. All state lives in the `events` table
// (search_run_started / search_query_done / search_run_done / search_paused / search_halted / search_unlocked),
// so there is no extra table and every decision is in the log. The extension does the scrolling; the server
// decides whether a run may start and which queries it gets.

import { randomUUID } from "node:crypto";
import { db } from "../db/index.js";
import { isOpen, label, nextOpen, startOfDay, type SendWindow } from "../send/window.js";
import { logEvent } from "./events.js";
import type { Preferences, SearchPrefs } from "./profile.js";

export const LOCK_HOURS = 24;
const HOUR = 3_600_000;
const ALL_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export type SearchStatus = {
  settings: SearchPrefs;
  timezone: string;
  runsToday: number;
  lastRunAt: number | null;
  activeNow: boolean;
  locked: { at: number; reason: string; unlockableAt: number } | null;
  canStart: boolean;
  reason: string | null; // why a run can't start now
  nextAllowedAt: number | null;
  nextAllowedLabel: string | null;
  lastRuns: { run: string; at: number; trigger: string; queries: string[]; done: { query: string; captured: number; minutes: number; stop: string }[]; end: string | null }[];
};

type Row = { id: number; at: number; type: string; data: string | null };
const parse = (r: Row) => ({ ...r, data: (r.data ? JSON.parse(r.data) : {}) as Record<string, any> });

const lastOf = (type: string) => {
  const r = db.prepare("SELECT id, at, type, data FROM events WHERE type = ? ORDER BY id DESC LIMIT 1").get(type) as Row | undefined;
  return r ? parse(r) : null;
};

const activeWindow = (prefs: Preferences): SendWindow => ({ days: ALL_DAYS, hours: prefs.search.active_hours, timezone: prefs.send.timezone });

/** The last halt, if it hasn't been unlocked since. */
function currentLock() {
  const halt = lastOf("search_halted");
  if (!halt) return null;
  const unlock = lastOf("search_unlocked");
  if (unlock && unlock.id > halt.id) return null;
  return { at: halt.at, reason: String(halt.data.reason ?? "LinkedIn showed a warning"), unlockableAt: halt.at + LOCK_HOURS * HOUR };
}

/** The next `count` queries after `cursor`, wrapping round; with the new cursor. Pure, for tests. */
export function pickQueries(queries: string[], cursor: number, count: number): { picked: string[]; next: number } {
  if (!queries.length) return { picked: [], next: 0 };
  const n = Math.min(count, queries.length);
  const start = ((cursor % queries.length) + queries.length) % queries.length;
  const picked = Array.from({ length: n }, (_, i) => queries[(start + i) % queries.length]);
  return { picked, next: (start + n) % queries.length };
}

function shuffle<T>(a: T[]): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function recentRuns(limit = 5): SearchStatus["lastRuns"] {
  const starts = (db.prepare("SELECT id, at, type, data FROM events WHERE type = 'search_run_started' ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map(parse);
  if (!starts.length) return [];
  const rest = (
    db
      .prepare("SELECT id, at, type, data FROM events WHERE id >= ? AND type IN ('search_query_done', 'search_run_done', 'search_halted') ORDER BY id")
      .all(starts[starts.length - 1].id) as Row[]
  ).map(parse);
  return starts.map((s) => {
    const mine = rest.filter((e) => e.data.run === s.data.run);
    const end = mine.find((e) => e.type !== "search_query_done");
    return {
      run: String(s.data.run),
      at: s.at,
      trigger: String(s.data.trigger ?? "manual"),
      queries: (s.data.queries as string[]) ?? [],
      done: mine
        .filter((e) => e.type === "search_query_done")
        .map((e) => ({ query: String(e.data.query), captured: Number(e.data.captured) || 0, minutes: Number(e.data.minutes) || 0, stop: String(e.data.stop ?? "") })),
      end: end ? (end.type === "search_halted" ? `halted: ${end.data.reason}` : String(end.data.reason ?? "done")) : null,
    };
  });
}

export function searchStatus(prefs: Preferences, now = Date.now()): SearchStatus {
  const s = prefs.search;
  const win = activeWindow(prefs);
  const dayStart = startOfDay(win, now);
  const runsToday = (db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'search_run_started' AND at >= ?").get(dayStart) as { n: number }).n;
  const last = lastOf("search_run_started");
  const lastRunAt = last?.at ?? null;
  const activeNow = isOpen(win, now);
  const locked = currentLock();

  let reason: string | null = null;
  let nextAllowedAt: number | null = null;
  const gapUntil = lastRunAt === null ? 0 : lastRunAt + s.min_hours_between_runs * HOUR;
  if (!s.queries.length) reason = "Add your search strings under search → queries in preferences.yaml.";
  else if (locked) {
    reason = `Stopped after LinkedIn showed: ${locked.reason}. Check your LinkedIn account by hand, then unlock${now < locked.unlockableAt ? ` (possible from ${label(win, locked.unlockableAt)})` : ""}.`;
    nextAllowedAt = null;
  } else if (runsToday >= s.max_runs_per_day) {
    const tomorrow = startOfDay(win, dayStart + 36 * HOUR);
    nextAllowedAt = nextOpen(win, Math.max(tomorrow, gapUntil));
    reason = `Already ${runsToday} run(s) today (max ${s.max_runs_per_day}).`;
  } else if (now < gapUntil) {
    nextAllowedAt = nextOpen(win, gapUntil);
    reason = `Last run was less than ${s.min_hours_between_runs} h ago.`;
  } else if (!activeNow) {
    nextAllowedAt = nextOpen(win, now);
    reason = `Outside active hours (${s.active_hours[0]}–${s.active_hours[1]}).`;
  }
  return {
    settings: s,
    timezone: prefs.send.timezone,
    runsToday,
    lastRunAt,
    activeNow,
    locked,
    canStart: reason === null,
    reason,
    nextAllowedAt,
    nextAllowedLabel: nextAllowedAt ? label(win, nextAllowedAt) : null,
    lastRuns: recentRuns(),
  };
}

export class SearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Starts a run if the limits allow it: logs it and returns its (shuffled) queries. */
export function startRun(prefs: Preferences, trigger: "manual" | "auto", now = Date.now()) {
  const st = searchStatus(prefs, now);
  if (!st.canStart) throw new SearchError(409, st.reason ?? "Can't start now.");
  const last = lastOf("search_run_started");
  const s = prefs.search;
  const { picked, next } = pickQueries(s.queries, Number(last?.data.cursor_next) || 0, s.max_queries_per_run);
  const run = randomUUID().slice(0, 8);
  const queries = shuffle(picked);
  logEvent(null, "search_run_started", { run, trigger, queries, cursor_next: next, auto_scroll: s.auto_scroll });
  return { run, queries, settings: s };
}

const EVENT_TYPES: Record<string, string> = {
  query_done: "search_query_done",
  run_done: "search_run_done",
  paused: "search_paused",
  halted: "search_halted",
};

const clip = (v: unknown, n = 200) => String(v ?? "").slice(0, n);

/** A progress report from the extension. Unknown runs and types are refused; fields are clipped. */
export function recordRunEvent(body: Record<string, unknown>): void {
  const run = clip(body.run, 20);
  const type = EVENT_TYPES[String(body.type)];
  if (!type) throw new SearchError(400, `type must be one of ${Object.keys(EVENT_TYPES).join(", ")}`);
  const known = db.prepare("SELECT 1 FROM events WHERE type = 'search_run_started' AND json_extract(data, '$.run') = ? LIMIT 1").get(run);
  if (!known) throw new SearchError(404, "Unknown run");
  const data: Record<string, unknown> = { run };
  if (type === "search_query_done") {
    data.query = clip(body.query, 120);
    data.captured = Math.max(0, Math.round(Number(body.captured) || 0));
    data.minutes = Math.round((Number(body.minutes) || 0) * 10) / 10;
    data.stop = clip(body.stop, 60);
  } else {
    data.reason = clip(body.reason) || (type === "search_halted" ? "unknown warning page" : "done");
    if (body.url) data.url = clip(body.url, 300);
  }
  logEvent(null, type, data);
}

export function unlock(now = Date.now()): void {
  const lock = currentLock();
  if (!lock) return;
  if (now < lock.unlockableAt) throw new SearchError(409, `Locked until ${new Date(lock.unlockableAt).toLocaleString()} (${LOCK_HOURS} h after the warning).`);
  logEvent(null, "search_unlocked", { halted_at: lock.at });
}
