// 027 auto search runner: the search: block (defaults, ceilings, warnings not errors), query rotation, and the
// limits that decide whether a run may start (active hours, runs per day, gap, halt lock). Dummy profile only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

const { cleanup, profileDir, writeProfile, DUMMY_PREFS } = await import("./helpers.ts");
const SEARCH = { queries: ["hiring node developer", "backend hiring", "react hiring"], max_queries_per_run: 2, active_hours: ["00:00", "23:59"] };
writeProfile({ ...DUMMY_PREFS, search: SEARCH });
const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { validatePreferences } = await import("../src/lib/profile.ts");
const { pickQueries, searchStatus, startRun, unlock, LOCK_HOURS } = await import("../src/lib/search.ts");
const { loadPreferences } = await import("../src/lib/profile.ts");

let base = "";
let close: () => void;
before(async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});
beforeEach(() => {
  db.exec("DELETE FROM events WHERE type LIKE 'search_%'");
  writeProfile({ ...DUMMY_PREFS, search: SEARCH });
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}/api/search${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const HOUR = 3_600_000;

test("search block: defaults when missing; bad values fall back with a warning; ceilings apply", () => {
  const none = validatePreferences({ ...DUMMY_PREFS });
  assert.ok(none.prefs);
  assert.deepEqual(none.prefs.search.queries, []);
  assert.equal(none.prefs.search.posts_per_query, 150);
  assert.equal(none.prefs.search.auto_start, false);

  const r = validatePreferences({
    ...DUMMY_PREFS,
    search: {
      queries: ["  Node   hiring ", "node hiring", "", "react"],
      posts_per_query: 999,
      max_runs_per_day: 9,
      max_queries_per_run: "six",
      min_hours_between_runs: 0.2,
      active_hours: ["22:00", "09:00"],
      date_posted: "yesterday",
      auto_start: "yes",
      typo: 1,
    },
  });
  assert.ok(r.prefs, "a bad search block never makes preferences invalid");
  const s = r.prefs.search;
  assert.deepEqual(s.queries, ["Node hiring", "react"]); // trimmed, deduped (case-insensitive)
  assert.equal(s.posts_per_query, 200);
  assert.equal(s.max_runs_per_day, 3);
  assert.equal(s.max_queries_per_run, 6);
  assert.equal(s.min_hours_between_runs, 1);
  assert.deepEqual(s.active_hours, ["09:00", "22:00"]);
  assert.equal(s.date_posted, "past-week");
  assert.equal(s.auto_start, false);
  assert.ok(r.warnings.some((w) => w.includes("search.typo")));
  assert.ok(r.warnings.length >= 7);
});

test("pickQueries rotates through the list and wraps", () => {
  const q = ["a", "b", "c", "d", "e"];
  assert.deepEqual(pickQueries(q, 0, 3), { picked: ["a", "b", "c"], next: 3 });
  assert.deepEqual(pickQueries(q, 3, 3), { picked: ["d", "e", "a"], next: 1 });
  assert.deepEqual(pickQueries(q, 12, 9), { picked: ["c", "d", "e", "a", "b"], next: 2 });
  assert.deepEqual(pickQueries([], 4, 3), { picked: [], next: 0 });
});

test("start: runs get rotating queries; the gap and the daily cap are enforced", () => {
  const prefs = loadPreferences();
  const t0 = Date.parse("2026-11-19T04:00:00Z"); // 09:30 in Kolkata
  // logEvent stamps the real clock: move each run to the simulated time
  const stamp = (t: number) => db.exec(`UPDATE events SET at = ${t} WHERE id = (SELECT MAX(id) FROM events WHERE type = 'search_run_started')`);
  const r1 = startRun(prefs, "manual", t0);
  stamp(t0);
  assert.deepEqual([...r1.queries].sort(), ["backend hiring", "hiring node developer"]);
  // within the 3 h gap
  const st = searchStatus(prefs, t0 + HOUR);
  assert.equal(st.canStart, false);
  assert.match(st.reason!, /less than 3 h/);
  assert.throws(() => startRun(prefs, "manual", t0 + HOUR), /less than 3 h/);
  // after the gap: the next queries in the list
  const r2 = startRun(prefs, "auto", t0 + 4 * HOUR);
  stamp(t0 + 4 * HOUR);
  assert.deepEqual([...r2.queries].sort(), ["hiring node developer", "react hiring"]);
  // 2 runs today = the default cap
  const st3 = searchStatus(prefs, t0 + 8 * HOUR);
  assert.equal(st3.runsToday, 2);
  assert.match(st3.reason!, /Already 2 run/);
  assert.ok(st3.nextAllowedAt! > t0 + 8 * HOUR);
});

test("active hours: no run outside them, with the next allowed time", () => {
  writeProfile({ ...DUMMY_PREFS, search: { ...SEARCH, active_hours: ["09:00", "22:00"] } });
  const prefs = loadPreferences();
  const night = Date.parse("2026-11-19T20:00:00Z"); // 01:30 Friday in Kolkata
  const st = searchStatus(prefs, night);
  assert.equal(st.canStart, false);
  assert.match(st.reason!, /Outside active hours/);
  assert.equal(st.nextAllowedLabel, "Fri 09:00");
});

test("no queries: a clear reason", () => {
  writeProfile({ ...DUMMY_PREFS });
  const st = searchStatus(loadPreferences());
  assert.equal(st.canStart, false);
  assert.match(st.reason!, /search → queries/);
});

test("API: start, progress events, halt locks for 24 h, unlock after", async () => {
  const s = await call("POST", "/start", { trigger: "manual" });
  assert.equal(s.status, 200);
  const run = s.body.run as string;
  assert.equal(s.body.queries.length, 2);

  assert.equal((await call("POST", "/event", { run, type: "query_done", query: s.body.queries[0], captured: 151.4, minutes: 5.27, stop: "target" })).status, 200);
  assert.equal((await call("POST", "/event", { run: "nope", type: "query_done" })).status, 404);
  assert.equal((await call("POST", "/event", { run, type: "explode" })).status, 400);

  const st = (await call("GET", "/status")).body;
  assert.equal(st.lastRuns[0].run, run);
  assert.deepEqual(st.lastRuns[0].done[0], { query: s.body.queries[0], captured: 151, minutes: 5.3, stop: "target" });

  assert.equal((await call("POST", "/event", { run, type: "halted", reason: "checkpoint page", url: "https://www.linkedin.com/checkpoint/challenge" })).status, 200);
  const locked = (await call("GET", "/status")).body;
  assert.equal(locked.canStart, false);
  assert.match(locked.reason, /checkpoint page/);
  assert.equal(locked.lastRuns[0].end, "halted: checkpoint page");

  // unlock is refused for 24 h, then works
  assert.equal((await call("POST", "/unlock")).status, 409);
  db.exec(`UPDATE events SET at = at - ${(LOCK_HOURS + 1) * HOUR} WHERE type LIKE 'search_%'`);
  assert.equal((await call("POST", "/unlock")).status, 200);
  const st2 = (await call("GET", "/status")).body;
  assert.equal(st2.locked, null);
  assert.equal(st2.canStart, true);
});

test("settings: the search block is written into preferences.yaml, other keys kept", async () => {
  const r = await call("PUT", "/settings", { search: { queries: ["java hiring", " ", "go hiring"], posts_per_query: 120, active_hours: ["10:00", "20:00"], auto_start: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const text = readFileSync(path.join(profileDir, "preferences.yaml"), "utf8");
  assert.match(text, /roles/);
  const prefs = loadPreferences();
  assert.deepEqual(prefs.search.queries, ["java hiring", "go hiring"]);
  assert.equal(prefs.search.posts_per_query, 120);
  assert.deepEqual(prefs.search.active_hours, ["10:00", "20:00"]);
  assert.equal(prefs.search.auto_start, true);
  assert.deepEqual(prefs.roles, DUMMY_PREFS.roles);
});
