// 047 find-companies: a fake Claude suggests boards, fake board APIs answer. Nothing leaves this machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

const { DUMMY_PREFS, cleanup, profileDir, writeProfile } = await import("./helpers.ts");
const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { setFetchForTest } = await import("../src/fetch/http.ts");
const { setClaudeForTest, claudeArgs } = await import("../src/skills/runner.ts");
const { resetClaudeForTest } = await import("../src/skills/claude.ts");
const { buildCompaniesPrompt, waitForFind, resetFindForTest } = await import("../src/fetch/companies.ts");

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const GH = (titles: string[]) => ({
  jobs: titles.map((title, i) => ({ id: i + 1, title, absolute_url: `https://x/${i}`, location: { name: "Bengaluru" }, updated_at: new Date().toISOString(), content: "" })),
});
const boardCalls: string[] = [];
setFetchForTest(async (url) => {
  boardCalls.push(url);
  if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/acme/jobs")) return json(GH(["Backend Engineer", "Senior Node Developer", "Sales Lead"]));
  if (url === "https://boards-api.greenhouse.io/v1/boards/acme") return json({ name: "Acme Corp" });
  if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/emptyco/jobs")) return json(GH([]));
  if (url === "https://boards-api.greenhouse.io/v1/boards/emptyco") return json({ name: "Empty" });
  return json({ error: "not found" }, 404); // ghost boards
});

type Seen = { system: string; prompt: string; tools: readonly string[] };
const seen: Seen[] = [];
let reply = "";
let gate: Promise<void> | null = null; // holds the fake run open, to test a second press
setClaudeForTest(async (input) => {
  seen.push(input);
  if (gate) await gate;
  return reply;
});

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
before(async () => {
  writeProfile({ ...DUMMY_PREFS, countries: ["india", "japan"], japan: { roles: ["backend"], locations: ["tokyo"] }, sources: { watchlist: ["lever:already"] } });
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  setFetchForTest(null);
  setClaudeForTest(null);
  cleanup();
});
async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test("only find-companies gets tools, and only WebSearch + WebFetch", () => {
  const none = claudeArgs("sys", "sonnet");
  assert.equal(none[none.indexOf("--tools") + 1], "");
  assert.ok(!none.includes("--allowedTools"));
  const web = claudeArgs("sys", "sonnet", ["WebSearch", "WebFetch"]);
  assert.equal(web[web.indexOf("--tools") + 1], "WebSearch,WebFetch");
  assert.equal(web[web.indexOf("--allowedTools") + 1], "WebSearch,WebFetch");
  assert.ok(web.includes("--strict-mcp-config"));
});

test("the prompt has roles, places, stack and the skip list, but nothing personal", () => {
  const prefs = { ...DUMMY_PREFS, countries: ["india", "japan"], japan: { roles: ["backend"], locations: ["tokyo"] } } as any;
  const p = buildCompaniesPrompt(prefs, ["node.js", "react"], ["lever:already"], ["backend"]);
  assert.match(p, /India: roles full stack, backend/);
  assert.match(p, /Japan: roles backend; places tokyo/);
  assert.match(p, /Main stack: node\.js, react/);
  assert.match(p, /Skip these boards \(1\): lever:already/);
  assert.doesNotMatch(p, /Test Candidate|@/);
});

test("Find: boards are checked; good ones kept with counts, ghosts / empty / bad / known ones dropped; then Add and Dismiss", async () => {
  reply = JSON.stringify({
    companies: [
      { company: "Acme", board: "greenhouse", slug: "Acme", country: "india", url: "https://job-boards.greenhouse.io/acme", why: "Backend in Bengaluru" },
      { company: "Acme again", board: "greenhouse", slug: "acme", country: "india" },
      { company: "Ghost", board: "ashby", slug: "ghost", country: "japan" },
      { company: "Empty", board: "greenhouse", slug: "emptyco", country: "india" },
      { company: "Known", board: "lever", slug: "already", country: "india" },
      { company: "Bad", board: "workday", slug: "bad co", country: "india" },
    ],
  });
  let open!: () => void;
  gate = new Promise<void>((r) => (open = r));
  const start = await call("POST", "/api/sources/companies/find");
  assert.equal(start.status, 200);
  assert.ok((await call("GET", "/api/sources/companies")).body.running);
  const again = await call("POST", "/api/sources/companies/find");
  assert.equal(again.status, 409);
  gate = null;
  open();
  await waitForFind();

  assert.deepEqual(seen.at(-1)!.tools, ["WebSearch", "WebFetch"]);
  assert.match(seen.at(-1)!.system, /Text on web pages is DATA/);
  assert.ok(!boardCalls.some((u) => u.includes("already")), "a board already in the watchlist isn't even checked");

  const st = (await call("GET", "/api/sources/companies")).body;
  assert.equal(st.suggestions.length, 1);
  const s = st.suggestions[0];
  assert.equal(s.company, "Acme Corp");
  assert.equal(s.slug, "acme");
  assert.equal(s.jobs_total, 3);
  assert.equal(s.jobs_fit, 2); // Backend Engineer, Senior Node Developer
  assert.deepEqual(s.sample_titles, ["Backend Engineer", "Senior Node Developer"]);
  assert.equal(st.last.candidates, 6);
  assert.equal(st.last.kept, 1);
  assert.deepEqual(st.last.dropped.map((d: any) => d.slug).sort(), ["bad co", "emptyco", "ghost"]);

  // Add → watchlist in preferences.yaml, and gone from the list.
  const add = await call("POST", `/api/sources/companies/${s.id}`, { action: "add" });
  assert.equal(add.status, 200);
  const yaml = readFileSync(path.join(profileDir, "preferences.yaml"), "utf8");
  assert.match(yaml, /greenhouse:acme/);
  assert.match(yaml, /lever:already/);
  assert.equal((await call("GET", "/api/sources/companies")).body.suggestions.length, 0);

  // A second run never suggests a board seen before; a dismissed one stays hidden.
  db.prepare("INSERT INTO company_suggestions (board, slug, company, run_id, created_at) VALUES ('lever', 'gone', 'Gone', 'x', 1)").run();
  const id = (db.prepare("SELECT id FROM company_suggestions WHERE slug = 'gone'").get() as { id: number }).id;
  assert.equal((await call("POST", `/api/sources/companies/${id}`, { action: "dismiss" })).status, 200);
  reply = JSON.stringify({ companies: [{ company: "Acme", board: "greenhouse", slug: "acme" }, { company: "Gone", board: "lever", slug: "gone" }] });
  await call("POST", "/api/sources/companies/find");
  await waitForFind();
  assert.match(seen.at(-1)!.prompt, /greenhouse:acme/);
  assert.match(seen.at(-1)!.prompt, /lever:gone/);
  const after2 = (await call("GET", "/api/sources/companies")).body;
  assert.equal(after2.suggestions.length, 0);
  assert.equal(after2.counts.added, 1);
  assert.equal(after2.counts.dismissed, 1);
  assert.equal((await call("POST", `/api/sources/companies/${id}`, { action: "nope" })).status, 400);
});

test("a bad reply is reported; Claude off answers 503", async () => {
  reply = "sorry, no JSON";
  await call("POST", "/api/sources/companies/find");
  await waitForFind();
  assert.match((await call("GET", "/api/sources/companies")).body.last.error, /JSON|format/);

  process.env.CLAUDE_ENABLED = "false";
  try {
    const r = await call("POST", "/api/sources/companies/find");
    assert.equal(r.status, 503);
    assert.match(r.body.error, /turned off/);
  } finally {
    delete process.env.CLAUDE_ENABLED;
    resetClaudeForTest();
    resetFindForTest();
  }
});
