// 010 review API: score sort, roles in responses, "Wrong?" flags, single-post re-extract, and the read-only replay.
// Dummy posts and a fake LLM only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, writeProfile, useFakeModel } from "./helpers.ts";

writeProfile();
const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { buildReport, formatReport } = await import("../src/scripts/replay.ts");
const { skillsFromProfile } = await import("../src/lib/profile.ts");
const { config } = await import("../src/config.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;

const role = (o: Record<string, unknown>) => ({
  title: "Node.js Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React"], email_refs: [], ...o,
});
let reply: Record<string, Record<string, unknown>> = {
  "[T:list]": { is_job_post: true, roles: [role({ title: "Full Stack Developer" }), role({ title: "Data Analyst", tech_stack: ["SQL"] })] },
  "[T:half]": { is_job_post: true, roles: [role({ tech_stack: ["Node.js", "Java"] })] },
  "[T:wrong]": { is_job_post: false, is_job_seeker: true },
};
let calls = 0;
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ prompt }) {
    calls++;
    const tag = Object.keys(reply).find((t) => prompt.includes(t));
    if (!tag) throw new Error("unknown post");
    return JSON.stringify(reply[tag]);
  },
};

let base = "";
let close: () => void;
const ids: Record<string, number> = {};

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestPosts([
    { key: "ck:review-list-0000000001", author: "R1", text: "[T:list] Hiring now:\n1. Full Stack Developer, Noida\n2. Data Analyst, Noida\nhr@a.example" },
    { key: "ck:review-half-0000000002", author: "R2", text: "[T:half] We're hiring a Node.js developer, Noida, 2-4 yrs. jobs@b.example" },
    { key: "ck:review-wrong-000000003", author: "R3", text: "[T:wrong] Looking for a new opportunity? Openings: Node.js Developer, Noida. jobs@c.example" },
  ]);
  startProcessing();
  for (let i = 0; i < 200 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  for (const r of db.prepare("SELECT id, author FROM posts").all() as { id: number; author: string }[]) ids[r.author] = r.id;

  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test("GET /api/posts?status=matched&sort=score → best score first; roles merged with their results", async () => {
  const { body } = await call("GET", "/api/posts?status=matched&sort=score");
  assert.deepEqual(body.posts.map((p: any) => p.author), ["R1", "R2"]);
  const list = body.posts[0].job;
  assert.equal(list.title, "Full Stack Developer");
  assert.deepEqual(list.roles.map((r: any) => [r.title, r.fit]), [["Full Stack Developer", true], ["Data Analyst", false]]);
  assert.match(list.roles[1].filter_reasons.join(), /doesn't match your roles/);
  assert.equal(body.posts[0].flag, null);
});

test("flag a wrong decision, list flagged posts, unflag", async () => {
  const id = ids.R3;
  assert.equal((await call("PUT", `/api/posts/${id}/flag`, { note: "  This is a recruiter list  " })).status, 200);
  const { body } = await call("GET", "/api/posts?flagged=1");
  assert.equal(body.flagged, 1);
  assert.equal(body.posts.length, 1);
  assert.deepEqual(
    { note: body.posts[0].flag.note, status: body.posts[0].flag.status },
    { note: "This is a recruiter list", status: "not_job" },
  );
  const report = buildReport(config.dbPath, { prefs: DUMMY_PREFS, skills: skillsFromProfile(DUMMY_PROFILE) });
  assert.equal(report.flags.length, 1);
  assert.match(formatReport(report), /#\d+ flagged as not_job: "This is a recruiter list"/);

  assert.equal((await call("DELETE", `/api/posts/${id}/flag`)).body.removed, 1);
  assert.equal((await call("GET", "/api/posts?flagged=1")).body.posts.length, 0);
  const events = (await call("GET", `/api/posts/${id}`)).body.events.map((e: any) => e.type);
  assert.ok(events.includes("user_flag") && events.includes("user_unflag"));
});

test("POST /api/posts/:id/reextract re-runs one post (1 LLM call)", async () => {
  reply = { ...reply, "[T:wrong]": { is_job_post: true, roles: [role({})] } };
  const before = calls;
  const { status, body } = await call("POST", `/api/posts/${ids.R3}/reextract`);
  assert.equal(status, 200);
  assert.equal(body.status, "matched");
  assert.equal(calls, before + 1);
  assert.equal((await call("POST", "/api/posts/999999/reextract")).status, 404);
});

test("replay is read-only: the DB files are byte-for-byte unchanged, and the what-if sees preference edits", () => {
  const hash = () =>
    ["", "-wal", "-shm"].map((s) => (existsSync(config.dbPath + s) ? createHash("sha256").update(readFileSync(config.dbPath + s)).digest("hex") : "-")).join();
  const h0 = hash();
  const strict = { ...DUMMY_PREFS, accept_exp_range: [5, 9] as [number, number] };
  const r = buildReport(config.dbPath, { all: true, prefs: strict, skills: [] });
  assert.equal(hash(), h0);
  assert.equal(r.funnel.find((f) => f.status === "matched")!.count, 3);
  assert.equal(r.whatIf.changes.filter((c) => c.to === "filtered_out").length, 3); // 2–4 yrs no longer accepted
  assert.equal(r.decisions!.length, 3);
});
