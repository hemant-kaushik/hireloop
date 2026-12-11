// 033 jobs the extension reads on Naukri, Indeed, Wellfound and Instahyre: the route's checks, the text it builds,
// storing, a search snippet upgraded by the full description, and duplicates across sites,
// and deciding on the jobs that have no HR email (Apply manually, To approve).
// Fake LLM only; the job data is made up.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

const { DUMMY_PREFS, cleanup, writeProfile, useFakeModel } = await import("./helpers.ts");
writeProfile({ ...DUMMY_PREFS, roles: ["node", "backend", "full stack"], locations: ["noida", "bangalore", "remote"] });

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { cleanSiteJob } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest } = await import("../src/llm/gateway.ts");
const { SYSTEM_PROMPT } = await import("../src/process/extract-prompt.ts");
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
await useFakeModel(fakeLlm);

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
const row = (urn: string) =>
  db.prepare("SELECT id, status, parse_quality, text, posted_label, source, url, source_links, decision FROM posts WHERE urn = ?").get(urn) as
    | { id: number; status: string; parse_quality: string; text: string; posted_label: string | null; source: string; url: string; source_links: string; decision: string | null }
    | undefined;
async function processAll() {
  startProcessing(100);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
}
async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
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

test("a search card is stored as a snippet; the job's own page upgrades it", async () => {
  const r = await send([CARD]);
  assert.equal(r.body.inserted, 1);
  const first = row(CARD.key)!;
  assert.deepEqual([first.source, first.parse_quality, first.status, first.posted_label], ["naukri", "truncated", "new", "21d"]);
  // Processed from the snippet: no hiring-signal check for job sites, so it reaches the LLM and the rules.
  await processAll();
  assert.equal(row(CARD.key)!.status, "no_email");

  // You open the job: same key, full description.
  const up = await send([{ ...CARD, partial: false, description: FULL_JD, postedText: null, postedAt: "2026-11-20" }]);
  assert.equal(up.body.updated, 1);
  const x = row(CARD.key)!;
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
  db.prepare("UPDATE posts SET decision = 'rejected' WHERE urn = ?").run(k.key);
  const before = row(k.key)!.status;
  await send([{ ...k, partial: false, description: FULL_JD }]);
  const x = row(k.key)!;
  assert.deepEqual([x.status, x.decision, x.parse_quality], [before, "rejected", "ok"]);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'ingest_updated' AND post_id = ?").get(x.id) as { data: string };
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
  assert.equal(row(indeed.key), undefined);
  const links = JSON.parse(row(CARD.key)!.source_links).map((l: { source: string }) => l.source);
  assert.deepEqual(links, ["naukri", "indeed"]);
});

// ---------- jobs without an HR email: Apply manually, To approve (031) ----------

const manual = (n: number, title: string) => ({
  ...CARD, key: `nk:30000000000${n}`, title,
  url: `https://www.naukri.com/job-listings-acme-labs-noida-30000000000${n}`,
});

test("Accept works on Apply-manually jobs (no draft, no LLM call) and To approve lists them", async () => {
  const k = manual(1, "Node Backend Developer");
  await send([k]);
  await processAll();
  const id = row(k.key)!.id;
  assert.equal(row(k.key)!.status, "no_email");
  const view = await call("GET", "/api/posts?status=to_approve");
  assert.ok(view.body.posts.some((p: { urn: string }) => p.urn === k.key), "an undecided Apply-manually job is in To approve");
  const scores = view.body.posts.map((p: { job: { score: number } }) => p.job.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), "best score first");

  const calls = llmCalls;
  const r = await call("POST", `/api/posts/${id}/decision`, { decision: "accepted" });
  assert.equal(r.status, 200);
  assert.equal(r.body.draft, null);
  assert.match(r.body.note, /Apply yourself \/ Call/);
  assert.equal(llmCalls, calls, "nothing to draft: no LLM call");
  assert.equal(row(k.key)!.decision, "accepted");
  const tab = await call("GET", "/api/posts?status=no_email");
  assert.ok(tab.body.posts.some((p: { urn: string }) => p.urn === k.key), "it stays in Apply manually until you mark it applied");

  // Opening the job yourself brings the full description and keeps the decision.
  await send([{ ...k, partial: false, description: FULL_JD }]);
  const x = row(k.key)!;
  assert.deepEqual([x.parse_quality, x.decision, x.status], ["ok", "accepted", "no_email"]);
});
