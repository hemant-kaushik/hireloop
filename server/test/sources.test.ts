// 032 server job sources: Greenhouse / Lever / Ashby / SerpApi parsers, the title gate, storing for every profile,
// refetch and cross-source dedupe, the SerpApi monthly cap, the job-board pre-filter, the daily fetch time, the API.
// A fake fetch and a fake LLM only: nothing leaves this machine.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.SERPAPI_KEY = "test-serp-key";
process.env.SERPAPI_MONTHLY_CAP = "3";

const { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile } = await import("./helpers.ts");
// The fetch tests use the real clock (the board readers date jobs from now); FIXED is a known 11:30 IST for the
// daily-fetch-time checks.
const NOW = Date.now();
const FIXED = Date.parse("2026-11-27T06:00:00Z");
const DAY = 86_400_000;

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { withProfile } = await import("../src/profiles/index.ts");
const { parseGreenhouse, parseLever, parseAshby, ageLabel } = await import("../src/sources/boards.ts");
const { parseSerpapi, googleAge, splitQuery, stripTracking } = await import("../src/sources/serpapi.ts");
const { htmlToText } = await import("../src/sources/html.ts");
const { setFetchForTest } = await import("../src/sources/http.ts");
const { fetchAll, titleFits, dailyDue, serpapiUsedThisMonth } = await import("../src/sources/index.ts");
const { prefilter } = await import("../src/pipeline/prefilter.ts");
const { validatePreferences } = await import("../src/lib/profile.ts");
const { startProcessing, runState } = await import("../src/pipeline/process.ts");
const { setProvidersForTest } = await import("../src/llm/gateway.ts");
const { SYSTEM_PROMPT } = await import("../src/pipeline/extract-prompt.ts");
type Provider = import("../src/llm/providers.ts").Provider;

// ---------- recorded-style API answers (shapes from each API's docs) ----------

const GH_JOBS = {
  jobs: [
    {
      id: 4011, title: "Senior Backend Engineer (Node.js)", updated_at: new Date(NOW - 3 * DAY).toISOString(), location: { name: "Bengaluru, India" },
      absolute_url: "https://boards.greenhouse.io/acme/jobs/4011",
      content: "&lt;p&gt;Build APIs in &lt;strong&gt;Node.js&lt;/strong&gt; &amp;amp; PostgreSQL.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;3+ years&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;Acme participates in E-Verify. US work authorization notice.&lt;/p&gt;",
      departments: [{ name: "Engineering" }],
    },
    { id: 4012, title: "Enterprise Sales Manager", updated_at: new Date(NOW - DAY).toISOString(), location: { name: "Mumbai" }, absolute_url: "https://boards.greenhouse.io/acme/jobs/4012", content: "Sell." },
  ],
  meta: { total: 2 },
};
const LEVER = [
  {
    id: "lv-1", text: "Full Stack Developer", categories: { location: "Remote - India", team: "Product", commitment: "Full-time" },
    hostedUrl: "https://jobs.lever.co/globex/lv-1", applyUrl: "https://jobs.lever.co/globex/lv-1/apply", workplaceType: "remote",
    descriptionPlain: "React and Node.js.", lists: [{ text: "What you need", content: "<li>2-4 years</li>" }], additionalPlain: "",
  },
];
const ASHBY = {
  apiVersion: "1",
  jobs: [
    { title: "Backend Engineer", location: "Pune", isListed: true, isRemote: false, employmentType: "FullTime", descriptionPlain: "Go and Node.", publishedAt: new Date(NOW - 10 * DAY).toISOString(), jobUrl: "https://jobs.ashbyhq.com/initech/abc", applyUrl: "https://jobs.ashbyhq.com/initech/abc/application" },
    { title: "Backend Engineer (hidden)", location: "Pune", isListed: false, jobUrl: "https://jobs.ashbyhq.com/initech/hidden" },
  ],
};
const SERP = {
  jobs_results: [
    { // the same job as Greenhouse 4011, found through Google: stored once
      title: "Senior Backend Engineer (Node.js)", company_name: "Acme", location: "Bengaluru, Karnataka, India", via: "LinkedIn",
      description: "Build APIs.", detected_extensions: { posted_at: "3 days ago", schedule_type: "Full-time" },
      apply_options: [{ title: "Acme Careers", link: "https://acme.example/jobs/4011?utm_source=google&ref=x" }], job_id: "eyJ0",
    },
    {
      title: "Node.js Developer", company_name: "Hooli", location: "Hyderabad, Telangana, India", via: "via Naukri",
      description: "Node.js APIs.", detected_extensions: { posted_at: "5 hours ago" }, job_highlights: [{ title: "Qualifications", items: ["2+ years Node.js"] }],
      apply_options: [{ title: "Naukri", link: "https://www.naukri.com/job/123" }, { title: "Hooli", link: "https://hooli.example/apply" }],
    },
  ],
};

test("parsers: each board's answer becomes the same SourceJob shape", () => {
  const gh = parseGreenhouse("acme", "Acme", GH_JOBS, NOW);
  assert.equal(gh.length, 2);
  assert.deepEqual([gh[0].key, gh[0].source, gh[0].company, gh[0].location, gh[0].postedLabel], ["gh:acme:4011", "greenhouse", "Acme", "Bengaluru, India", "3d"]);
  assert.match(gh[0].text, /^Senior Backend Engineer \(Node\.js\)\nCompany: Acme\nLocation: Bengaluru, India\nTeam: Engineering\nApply: https:\/\/boards\.greenhouse\.io\/acme\/jobs\/4011\n\nBuild APIs in Node\.js & PostgreSQL\.\n+- 3\+ years/);
  assert.doesNotMatch(gh[0].text, /&lt;|<p>/);

  const lv = parseLever("globex", "Globex", LEVER, NOW);
  assert.deepEqual([lv[0].key, lv[0].location, lv[0].applyUrl, lv[0].postedLabel], ["lv:globex:lv-1", "Remote - India", "https://jobs.lever.co/globex/lv-1/apply", null]);
  assert.match(lv[0].text, /Type: Full-time\nWorkplace: remote/);
  assert.match(lv[0].text, /What you need\n- 2-4 years/);

  const ab = parseAshby("initech", "Initech", ASHBY, NOW);
  assert.equal(ab.length, 1, "unlisted jobs are skipped");
  assert.match(ab[0].key, /^ab:initech:[0-9a-f]{16}$/);
  assert.equal(ab[0].postedLabel, "10d");

  const sa = parseSerpapi("node developer | India", SERP);
  assert.equal(sa[0].applyUrl, "https://acme.example/jobs/4011?ref=x");
  assert.deepEqual([sa[1].postedLabel, sa[1].url], ["now", "https://www.naukri.com/job/123"]);
  assert.match(sa[1].text, /Listed via Naukri\n.*\n?Also on: Hooli/);
  assert.match(sa[1].text, /Qualifications\n- 2\+ years Node\.js/);
  assert.equal(parseSerpapi("q", SERP)[0].key, sa[0].key, "keys are stable between searches");
});

test("helpers: dates, Google ages, queries with a location, tracking links, HTML", () => {
  assert.equal(ageLabel(NOW - 2 * DAY - 1000, NOW), "2d");
  assert.equal(ageLabel(null, NOW), null);
  assert.deepEqual([googleAge("30+ days ago"), googleAge("2 weeks ago"), googleAge("just posted"), googleAge("Yesterday"), googleAge("soon")], ["30d", "14d", "now", "1d", null]); // 033: Indeed / Naukri wording too
  assert.deepEqual(splitQuery("backend engineer | Tokyo, Japan"), { q: "backend engineer", location: "Tokyo, Japan" });
  assert.deepEqual(splitQuery("backend engineer"), { q: "backend engineer", location: null });
  assert.equal(stripTracking("https://x.example/a?utm_medium=y&id=2"), "https://x.example/a?id=2");
  assert.equal(htmlToText("<p>A&nbsp;&amp; B</p><p>C<br>D</p>"), "A & B\nC\nD");
});

test("preferences: the sources block is optional and never an error", () => {
  const base = { roles: ["node"], my_experience_years: 2, accept_exp_range: [1, 3] };
  const ok = validatePreferences({ ...base, sources: { watchlist: ["Greenhouse : acme", "lever:globex", "monster:x", "ashby:"], fetch_at: "8:30" } });
  assert.ok(ok.prefs);
  assert.deepEqual(ok.prefs!.sources.watchlist, ["greenhouse:acme", "lever:globex"]);
  assert.equal(ok.prefs!.sources.fetch_at, "");
  assert.match(ok.warnings.join(" "), /"monster:x" isn't board:slug/);
  assert.match(ok.warnings.join(" "), /fetch_at/);
  assert.deepEqual(validatePreferences(base).prefs!.sources, { watchlist: [], serpapi_queries: [], title_keywords: [], fetch_at: "" });
});

test("title gate: whole words with aliases; no words keeps everything", () => {
  assert.ok(titleFits("Senior Backend Engineer (Node.js)", ["node"]));
  assert.ok(!titleFits("Enterprise Sales Manager", ["node", "backend"]));
  assert.ok(titleFits("Anything", []));
});

test("pre-filter for job-board posts: no hiring-signal check; location rules read the header only", () => {
  const prefs = { block_authors: [], disable_rules: [] };
  const india = parseGreenhouse("acme", "Acme", GH_JOBS, NOW)[0];
  assert.deepEqual(prefilter({ author: "Acme", text: india.text, source: "greenhouse" }, prefs), { pass: true }, "E-Verify boilerplate in the description doesn't make it non-India");
  const sf = prefilter({ author: "Acme", text: "Backend Engineer\nCompany: Acme\nLocation: San Francisco, CA\n\nGreat team.", source: "greenhouse" }, prefs);
  assert.equal(sf.pass ? null : sf.rule, "non_india");
  const intern = prefilter({ author: "Acme", text: "Software Engineering Intern\nCompany: Acme\nLocation: Bengaluru\n\nSummer internship, stipend.", source: "lever" }, prefs);
  assert.equal(intern.pass ? null : intern.rule, "internship");
  // The same text from LinkedIn still needs a hiring signal.
  assert.equal(prefilter({ author: "A", text: "Backend Engineer\nCompany: Acme\n\nGreat team.", source: "feed" }, prefs).pass, false);
});

test("daily fetch: after fetch_at, once per local day", () => {
  const tz = "Asia/Kolkata"; // FIXED = 11:30 IST
  assert.equal(dailyDue("08:30", tz, null, FIXED), true);
  assert.equal(dailyDue("12:00", tz, null, FIXED), false);
  assert.equal(dailyDue("08:30", tz, FIXED - 2 * 3_600_000, FIXED), false, "already ran today");
  assert.equal(dailyDue("08:30", tz, FIXED - DAY, FIXED), true);
  assert.equal(dailyDue("", tz, null, FIXED), false);
});

// ---------- fetching for real (fake network) ----------

const calls: string[] = [];
let ashbyFails = true;
setFetchForTest(async (url) => {
  calls.push(url);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/acme/jobs")) return json(GH_JOBS);
  if (url === "https://boards-api.greenhouse.io/v1/boards/acme") return json({ name: "Acme" });
  if (url.startsWith("https://api.lever.co/v0/postings/globex")) return json({ ok: false, error: "Document not found" }, 404);
  if (url.startsWith("https://api.eu.lever.co/v0/postings/globex")) return json(LEVER);
  if (url.startsWith("https://api.ashbyhq.com/posting-api/job-board/initech")) return ashbyFails ? new Response("oops", { status: 500 }) : json(ASHBY);
  if (url.startsWith("https://serpapi.com/search.json")) return json(SERP);
  return json({ error: "unexpected" }, 404);
});

const fakeLlm: Provider = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }) {
    if (system !== SYSTEM_PROMPT) throw new Error("only extraction");
    const loc = /Location: ([^\n]+)/.exec(prompt)?.[1] ?? null;
    const title = prompt.split("\n").find((l) => /engineer|developer/i.test(l))?.trim() ?? "Engineer";
    return JSON.stringify({ is_job_post: true, company: "X", roles: [{ title, exp_min: 2, exp_max: 4, location: loc, tech_stack: ["Node.js"], email_refs: [] }] });
  },
};
setProvidersForTest([fakeLlm]);

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  setFetchForTest(null);
  setProvidersForTest(null);
  cleanup();
});
async function call(method: string, url: string, body?: unknown, profile?: string) {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(profile ? { "X-Profile": profile } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const posts = (profile: string) =>
  withProfile(profile, () => db.prepare("SELECT urn, source, author, url, job_url, posted_label, source_links, status FROM posts ORDER BY id").all()) as {
    urn: string; source: string; author: string; url: string; job_url: string; posted_label: string; source_links: string; status: string;
  }[];

test("API: no sources yet → Fetch explains; settings write this profile's sources block", async () => {
  writeProfile({ ...DUMMY_PREFS, roles: ["backend", "full stack", "node"], locations: ["bangalore", "remote", "pune", "hyderabad"] });
  const none = await call("POST", "/api/sources/fetch");
  assert.equal(none.status, 400);
  assert.match(none.body.error, /No job sources yet/);

  const r = await call("PUT", "/api/sources/settings", { sources: { watchlist: ["greenhouse:acme", "lever:globex"], serpapi_queries: [], fetch_at: "08:30" } });
  assert.equal(r.body.ok, true);
  const yaml = readFileSync(path.join(profileDir, "preferences.yaml"), "utf8");
  assert.match(yaml, /sources:/);
  assert.match(yaml, /"greenhouse:acme"/);
  const st = await call("GET", "/api/sources/status");
  assert.deepEqual(st.body.mine.watchlist, ["greenhouse:acme", "lever:globex"]);
  assert.equal(st.body.fetchAt, "08:30");
});

test("fetch: every board, title gate, every profile, errors don't stop the others; refetch adds nothing", async () => {
  // A second profile adds its own board and a Google Jobs search.
  mkdirSync(path.join(profileDir, "friend"), { recursive: true });
  writeFileSync(path.join(profileDir, "friend", "profile.md"), DUMMY_PROFILE.replace("# Test Candidate", "# Friend"));
  writeFileSync(
    path.join(profileDir, "friend", "preferences.yaml"),
    JSON.stringify({ ...DUMMY_PREFS, roles: ["backend"], sources: { watchlist: ["ashby:initech"], serpapi_queries: ["node developer | India"] } }),
  );

  const run = await fetchAll("manual", NOW);
  const by = Object.fromEntries(run.results.map((r) => [`${r.source}:${r.target}`, r]));
  assert.deepEqual([by["greenhouse:acme"].found, by["greenhouse:acme"].kept, by["greenhouse:acme"].new_jobs], [2, 1, 1], "the sales job is skipped by the title gate");
  assert.equal(by["lever:globex"].new_jobs, 1, "EU Lever host tried after a 404");
  assert.match(by["ashby:initech"].error!, /HTTP 500/);
  assert.equal(by["serpapi:node developer | India"].new_jobs, 1, "the Acme job from Google is the Greenhouse one: link added, not a new row");
  assert.equal(by["serpapi:node developer | India"].calls, 1);
  assert.ok(calls.some((u) => u.includes("serpapi.com") && u.includes("location=India") && u.includes("api_key=test-serp-key")));

  const mine = posts("default");
  assert.deepEqual(mine.map((p) => p.source).sort(), ["greenhouse", "lever", "serpapi"]);
  const acme = mine.find((p) => p.urn === "gh:acme:4011")!;
  assert.deepEqual([acme.author, acme.url, acme.posted_label], ["Acme", "https://boards.greenhouse.io/acme/jobs/4011", "3d"]);
  assert.deepEqual(JSON.parse(acme.source_links).map((l: { source: string }) => l.source), ["greenhouse", "serpapi"]);
  assert.deepEqual(posts("friend").map((p) => p.urn), mine.map((p) => p.urn), "stored for every profile");
  assert.equal(withProfile("friend", () => (db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'source_fetch_done'").get() as { n: number }).n), 4);

  ashbyFails = false;
  const again = await fetchAll("manual", NOW + 60_000);
  assert.deepEqual(again.results.filter((r) => r.source !== "ashby").map((r) => r.new_jobs), [0, 0, 0], "refetch: nothing new");
  assert.equal(again.results.find((r) => r.source === "ashby")!.new_jobs, 1);
  assert.equal(serpapiUsedThisMonth(NOW + 60_000), 2);
});

test("SerpApi: the monthly cap stops searches before the free quota runs out", async () => {
  const before = calls.filter((u) => u.includes("serpapi.com")).length;
  await fetchAll("manual", NOW + 120_000); // 3rd search: the cap is 3
  const r = await fetchAll("manual", NOW + 180_000);
  const sa = r.results.find((x) => x.source === "serpapi")!;
  assert.match(sa.error!, /monthly cap reached/);
  assert.equal(sa.calls, 0);
  assert.equal(calls.filter((u) => u.includes("serpapi.com")).length - before, 1, "no call once the cap is reached");
});

test("fetched jobs go through the normal pipeline: pre-filter, LLM extract, rules", async () => {
  startProcessing(100);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  const st = Object.fromEntries(posts("default").map((p) => [p.urn, p.status]));
  assert.equal(st["gh:acme:4011"], "no_email"); // fits; no HR email in a board posting → Apply manually with the link
  assert.equal(st["lv:globex:lv-1"], "no_email");
  const list = await call("GET", "/api/posts?status=no_email");
  assert.equal(list.body.posts.find((p: { urn: string }) => p.urn === "gh:acme:4011").job_url, "https://boards.greenhouse.io/acme/jobs/4011");
});
