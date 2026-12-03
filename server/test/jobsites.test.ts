// 033 jobs the extension reads on Naukri, Indeed, Wellfound and Instahyre: the route's checks, the text it builds,
// storing for every profile, a search snippet upgraded by the full description, and duplicates across sites.
// Fake LLM only; the job data is made up.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

const { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile } = await import("./helpers.ts");
writeProfile({ ...DUMMY_PREFS, roles: ["node", "backend", "full stack"], locations: ["noida", "bangalore", "remote"] });
mkdirSync(path.join(profileDir, "friend"), { recursive: true });
writeFileSync(path.join(profileDir, "friend", "profile.md"), DUMMY_PROFILE.replace("# Test Candidate", "# Friend"));
writeFileSync(path.join(profileDir, "friend", "preferences.yaml"), JSON.stringify({ ...DUMMY_PREFS, roles: ["node"], locations: ["noida"] }));

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { withProfile } = await import("../src/profiles/index.ts");
const { cleanSiteJob } = await import("../src/routes/ingest.ts");
const { startProcessing, runState } = await import("../src/pipeline/process.ts");
const { setProvidersForTest } = await import("../src/llm/gateway.ts");
const { SYSTEM_PROMPT } = await import("../src/pipeline/extract-prompt.ts");
type Provider = import("../src/llm/providers.ts").Provider;

let llmCalls = 0;
const fakeLlm: Provider = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }) {
    if (system !== SYSTEM_PROMPT) throw new Error("only extraction");
    llmCalls++;
    const loc = /Location: ([^\n]+)/.exec(prompt)?.[1] ?? null;
    return JSON.stringify({ is_job_post: true, company: "X", roles: [{ title: "Node.js Developer", exp_min: 2, exp_max: 4, location: loc, tech_stack: ["Node.js"], email_refs: [] }] });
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
  setProvidersForTest(null);
  cleanup();
});
async function send(jobs: unknown[]) {
  const res = await fetch(`${base}/api/ingest/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobs }) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const row = (profile: string, urn: string) =>
  withProfile(profile, () => db.prepare("SELECT id, status, parse_quality, text, posted_label, source, url, source_links, decision FROM posts WHERE urn = ?").get(urn)) as
    | { id: number; status: string; parse_quality: string; text: string; posted_label: string | null; source: string; url: string; source_links: string; decision: string | null }
    | undefined;
async function processAll() {
  for (const p of ["default", "friend"]) {
    await withProfile(p, async () => {
      startProcessing(100);
      for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
    });
  }
}

const CARD = {
  site: "naukri", key: "nk:200000000001", title: "Node.js Developer", company: "Acme Labs", location: "Noida",
  experience: "2-4 Yrs", salary: null, skills: ["Node.js", "Express"], postedText: "3+ weeks ago", postedAt: null,
  url: "https://www.naukri.com/job-listings-node-js-developer-acme-labs-noida-200000000001", applyUrl: null,
  description: "Build REST APIs in Node.js...", partial: true,
};
const FULL_JD = "We are hiring a Node.js developer to build REST APIs with Express and PostgreSQL. ".repeat(6);

test("the route checks site, key and that the job link is on that site", async () => {
  assert.equal((await send("x" as unknown as unknown[])).status, 400);
  const r = await send([
    { ...CARD, site: "monster" },
    { ...CARD, key: "nk:abc" },
    { ...CARD, url: "https://evil.example/job" },
    { ...CARD, title: "" },
    { ...CARD, key: "in:0123456789abcdef", site: "indeed" }, // an Indeed key with a Naukri link
  ]);
  assert.equal(r.body.inserted, 0);
  assert.equal(r.body.invalid, 5);
  assert.match(r.body.errors.join(" | "), /unknown site.*bad key for naukri.*must be on naukri.*title and company.*must be on indeed/);
});

test("text is built like the job boards': header lines, blank line, description; posted labels", () => {
  const j = cleanSiteJob(CARD);
  assert.ok(typeof j !== "string");
  assert.equal(
    j.text,
    "Node.js Developer\nCompany: Acme Labs\nLocation: Noida\nExperience: 2-4 Yrs\nSkills: Node.js, Express\nApply: https://www.naukri.com/job-listings-node-js-developer-acme-labs-noida-200000000001\n\nBuild REST APIs in Node.js...",
  );
  assert.equal(j.postedLabel, "21d"); // "3+ weeks ago"
  const fromDate = cleanSiteJob({ ...CARD, postedText: null, postedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
  assert.equal(typeof fromDate !== "string" && fromDate.postedLabel, "2d");
  const today = cleanSiteJob({ ...CARD, postedText: "Today" });
  assert.equal(typeof today !== "string" && today.postedLabel, "now");
});

test("a search card is stored for every profile as a snippet; the job's own page upgrades it", async () => {
  const r = await send([CARD]);
  assert.equal(r.body.inserted, 1);
  assert.deepEqual(Object.keys(r.body.profiles), ["default", "friend"]);
  for (const p of ["default", "friend"]) {
    const x = row(p, CARD.key)!;
    assert.deepEqual([x.source, x.parse_quality, x.status, x.posted_label], ["naukri", "truncated", "new", "21d"]);
  }
  // Processed from the snippet: no hiring-signal check for job sites, so it reaches the LLM and the rules.
  await processAll();
  assert.equal(row("default", CARD.key)!.status, "no_email");

  // You open the job: same key, full description.
  const up = await send([{ ...CARD, partial: false, description: FULL_JD, postedText: null, postedAt: "2026-11-20" }]);
  assert.equal(up.body.updated, 1);
  const x = row("default", CARD.key)!;
  assert.equal(x.parse_quality, "ok");
  assert.match(x.text, /PostgreSQL/);
  assert.equal(x.status, "new", "processed, undecided, no drafts → back to new so Process reads the full JD");
  // The same page sent again changes nothing.
  assert.equal((await send([{ ...CARD, partial: false, description: FULL_JD }])).body.seen, 1);
});

test("a job you already decided on keeps its decision and status when the full text arrives", async () => {
  const k = { ...CARD, key: "nk:200000000002", title: "Backend Developer", url: "https://www.naukri.com/job-listings-backend-developer-acme-labs-noida-200000000002" };
  await send([k]);
  await processAll();
  withProfile("default", () => db.prepare("UPDATE posts SET decision = 'rejected' WHERE urn = ?").run(k.key));
  const before = row("default", k.key)!.status;
  await send([{ ...k, partial: false, description: FULL_JD }]);
  const x = row("default", k.key)!;
  assert.deepEqual([x.status, x.decision, x.parse_quality], [before, "rejected", "ok"]);
  const ev = withProfile("default", () => db.prepare("SELECT data FROM events WHERE type = 'ingest_updated' AND post_id = ?").get(x.id) as { data: string });
  assert.equal(JSON.parse(ev.data).reprocess, undefined);
});

test("Instahyre's card and pop-up share a key; the same job on two sites is stored once", async () => {
  const ih = { site: "instahyre", key: "ih:0a1b2c3d", title: "Node.js Developer", company: "Barq", location: "Bangalore", skills: ["Node"], url: "https://www.instahyre.com/candidate/opportunities/", description: "Fintech.", partial: true };
  assert.equal((await send([ih])).body.inserted, 1);
  assert.equal((await send([{ ...ih, partial: false, description: FULL_JD }])).body.updated, 1);

  // Indeed lists the Acme Labs job from Naukri (same company, title, city): its link is added, not a new row.
  const indeed = { ...CARD, site: "indeed", key: "in:0123456789abcdef", url: "https://in.indeed.com/viewjob?jk=0123456789abcdef", description: "Short.", partial: true };
  const r = await send([indeed]);
  assert.equal(r.body.inserted, 0);
  assert.equal(r.body.duplicates, 1);
  assert.equal(row("default", indeed.key), undefined);
  const links = JSON.parse(row("default", CARD.key)!.source_links).map((l: { source: string }) => l.source);
  assert.deepEqual(links, ["naukri", "indeed"]);
});

// ---------- 034: full JD of approved job-site jobs ----------

const { pendingJd, jdFailed, JD_COOLDOWN_MS } = await import("../src/routes/ingest.ts");
async function call(method: string, url: string, body?: unknown, profile?: string) {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(profile ? { "X-Profile": profile } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test("034 Accept works on Apply-manually jobs (no draft, no LLM call) and To approve lists them", async () => {
  const k = { ...CARD, key: "nk:300000000001", title: "Node Backend Developer", url: "https://www.naukri.com/job-listings-node-backend-developer-acme-labs-noida-300000000001" };
  await send([k]);
  await processAll();
  const id = row("default", k.key)!.id;
  assert.equal(row("default", k.key)!.status, "no_email");
  const view = await call("GET", "/api/posts?status=to_approve");
  assert.ok(view.body.posts.some((p: { urn: string }) => p.urn === k.key), "an undecided Apply-manually job is in To approve");

  const calls = llmCalls;
  const r = await call("POST", `/api/posts/${id}/decision`, { decision: "accepted" });
  assert.equal(r.status, 200);
  assert.equal(r.body.draft, null);
  assert.match(r.body.note, /Apply manually/);
  assert.equal(llmCalls, calls, "nothing to draft: no LLM call");
  assert.equal(row("default", k.key)!.decision, "accepted");
  const tab = await call("GET", "/api/posts?status=no_email");
  assert.ok(tab.body.posts.some((p: { urn: string }) => p.urn === k.key), "it stays in Apply manually until you mark it applied");
  // Bulk accept works on them too (the friend's copy fits them: Noida).
  const fid = row("friend", k.key)!.id;
  const bulk = await call("POST", "/api/posts/decisions", { ids: [fid], decision: "accepted" }, "friend");
  assert.equal(bulk.body.results[0].done, 1);
});

test("034 pending full JD: accepted snippet-only jobs of one site, every profile, once per key; failures back off", async () => {
  const NOW = Date.now();
  const keys = (site: string, now = NOW) => pendingJd(site, 10, now).map((p) => p.key);
  // nk:300000000001 is accepted (snippet) in both profiles → listed once. nk:200000000001 has its full JD already.
  assert.deepEqual(keys("naukri"), ["nk:300000000001"]);
  assert.match(pendingJd("naukri", 10, NOW)[0].url, /^https:\/\/www\.naukri\.com\/job-listings-/);
  assert.deepEqual(keys("instahyre"), [], "Instahyre jobs have no page of their own");
  assert.deepEqual(keys("monster"), []);
  assert.deepEqual((await call("GET", "/api/ingest/jobs/pending-jd?site=naukri")).body.jobs.map((j: { key: string }) => j.key), ["nk:300000000001"]);

  // A failed try: hidden for 30 minutes, then offered again; after 3 tries never again. Logged in each profile.
  assert.equal(jdFailed("nk:300000000001", "timeout", NOW).attempts, 1);
  assert.deepEqual(keys("naukri", NOW + 60_000), []);
  assert.deepEqual(keys("naukri", NOW + JD_COOLDOWN_MS + 1), ["nk:300000000001"]);
  jdFailed("nk:300000000001", "timeout", NOW + JD_COOLDOWN_MS + 2);
  const third = await call("POST", "/api/ingest/jobs/jd-failed", { key: "nk:300000000001", reason: "login or captcha page" });
  assert.equal(third.body.attempts, 3);
  assert.deepEqual(keys("naukri", NOW + 10 * JD_COOLDOWN_MS), [], "gave up after 3 tries");
  assert.equal((await call("POST", "/api/ingest/jobs/jd-failed", { key: "bad key", reason: "x" })).status, 400);
  for (const p of ["default", "friend"]) {
    const n = withProfile(p, () => (db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'jd_fetch_failed'").get() as { n: number }).n);
    assert.equal(n, 3);
  }
});

test("034 the full JD read in a background tab upgrades the accepted job and keeps the decision", async () => {
  const k = { ...CARD, key: "nk:300000000002", title: "MERN Developer", url: "https://www.naukri.com/job-listings-mern-developer-acme-labs-noida-300000000002" };
  await send([k]);
  await processAll();
  const id = row("default", k.key)!.id;
  await call("POST", `/api/posts/${id}/decision`, { decision: "accepted" });
  assert.deepEqual(pendingJd("naukri").map((p) => p.key), ["nk:300000000002"]);
  await send([{ ...k, partial: false, description: FULL_JD, via: "jd_fetch" }]);
  const x = row("default", k.key)!;
  assert.deepEqual([x.parse_quality, x.decision, x.status], ["ok", "accepted", "no_email"]);
  const ev = withProfile("default", () => db.prepare("SELECT data FROM events WHERE type = 'ingest_updated' AND post_id = ?").get(id) as { data: string });
  assert.equal(JSON.parse(ev.data).via, "jd_fetch");
  assert.deepEqual(pendingJd("naukri"), [], "nothing left to read");
});
