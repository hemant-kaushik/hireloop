// 030 profiles: two job seekers in one HireLoop. Separate files, DBs, filter results, drafts and Gmail;
// one capture lands in both; the LLM extraction is paid for once. Fake LLM only: nothing leaves this machine.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.GMAIL_USER = "owner@example.com";
process.env.GMAIL_APP_PASSWORD = "dummy dummy dummy dummy";
delete process.env.GMAIL_USER__FRIEND;
delete process.env.GMAIL_APP_PASSWORD__FRIEND;

const { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, sandbox, writeProfile } = await import("./helpers.ts");
writeProfile({ ...DUMMY_PREFS, search: { queries: ["hiring node developer"] } });

const { createApp } = await import("../src/app.ts");
const { db, connFor } = await import("../src/db/index.ts");
const { config } = await import("../src/config.ts");
const { startProcessing, runState, reprocessOne } = await import("../src/pipeline/process.ts");
const { setProvidersForTest, resetGatewayState, llmUsage } = await import("../src/llm/gateway.ts");
const { SYSTEM_PROMPT } = await import("../src/pipeline/extract-prompt.ts");
const { withProfile, dbPathFor, envName } = await import("../src/profiles/index.ts");
const { runnerPrefs } = await import("../src/routes/search.ts");
type Provider = import("../src/llm/providers.ts").Provider;

let extractCalls = 0;
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ system, prompt }) {
    if (system !== SYSTEM_PROMPT) throw new Error("only extraction is expected here");
    extractCalls++;
    const remote = /globex/i.test(prompt); // 031: the Globex posts are remote jobs, which fit both profiles
    return JSON.stringify({
      is_job_post: true,
      company: remote ? "Globex" : "Acme",
      roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: remote ? "Remote" : "Noida", tech_stack: ["Node.js", "React"], email_refs: [] }],
    });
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

async function call(method: string, url: string, body?: unknown, profile?: string) {
  const res = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json", ...(profile ? { "X-Profile": profile } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const POST = {
  key: "urn:li:activity:7400000000000000001",
  author: "Acme Recruiter",
  text: "We're hiring a Full Stack Developer (Node.js, React) in Noida, 2-4 years. Send your resume to hr@acme.example",
};
const count = (profile: string, sql: string) => withProfile(profile, () => (db.prepare(sql).get() as { n: number }).n);
const statusOf = (profile: string, urn: string) =>
  withProfile(profile, () => (db.prepare("SELECT status FROM posts WHERE urn = ?").get(urn) as { status: string } | undefined)?.status);

async function processIn(profile: string) {
  await withProfile(profile, async () => {
    startProcessing(100);
    for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  });
}

test("create profiles: id rules, duplicates, list with names", async () => {
  assert.equal((await call("POST", "/api/profiles", { id: "Bad Id!" })).status, 400);
  assert.equal((await call("POST", "/api/profiles", { id: "default" })).status, 409);
  const made = await call("POST", "/api/profiles", { id: "friend" });
  assert.equal(made.status, 201);
  assert.equal(made.body.profile.ready, false); // empty folder: the wizard fills it in
  assert.equal((await call("POST", "/api/profiles", { id: "friend" })).status, 409);
  assert.ok(existsSync(path.join(profileDir, "friend")));

  // The friend fills in their files: same person shape, but only Pune jobs.
  writeFileSync(path.join(profileDir, "friend", "profile.md"), DUMMY_PROFILE.replace("# Test Candidate", "# Friend Candidate"));
  writeFileSync(
    path.join(profileDir, "friend", "preferences.yaml"),
    JSON.stringify({ ...DUMMY_PREFS, locations: ["pune", "remote"], search: { queries: ["tokyo node developer", "Hiring Node Developer"] } }),
  );

  const list = await call("GET", "/api/profiles", undefined, "friend");
  assert.equal(list.body.current, "friend");
  assert.deepEqual(
    list.body.profiles.map((p: { id: string; name: string; ready: boolean }) => [p.id, p.name, p.ready]),
    [["default", "Test Candidate", true], ["friend", "Friend Candidate", true]],
  );
});

test("each profile has its own folder, database and health", async () => {
  assert.equal(withProfile("friend", () => config.profileDir), path.join(profileDir, "friend"));
  assert.equal(config.profileDir, profileDir);
  assert.equal(dbPathFor("friend"), path.join(sandbox, "profiles", "friend.db"));
  const h = await call("GET", "/api/health", undefined, "friend");
  assert.equal(h.body.db.profile, "friend");
  assert.equal(h.body.profile.files.preferences.path, "profile/friend/preferences.yaml");
  assert.equal((await call("GET", "/api/health")).body.profile.files.preferences.path, "profile/preferences.yaml");
});

test("unknown profile → 404, nothing stored", async () => {
  const r = await call("POST", "/api/ingest", { posts: [POST] }, "nobody");
  assert.equal(r.status, 404);
  assert.match(r.body.error, /Unknown profile "nobody"/);
  assert.equal(count("default", "SELECT COUNT(*) AS n FROM posts"), 0);
});

test("a capture from the extension lands in every profile; a named profile gets it alone", async () => {
  const r = await call("POST", "/api/ingest", { posts: [POST] }); // the extension sends no X-Profile
  assert.equal(r.body.inserted, 1);
  assert.deepEqual(Object.keys(r.body.profiles), ["default", "friend"]);
  assert.equal(statusOf("default", POST.key), "new");
  assert.equal(statusOf("friend", POST.key), "new");

  const only = { ...POST, key: "urn:li:activity:7400000000000000002", text: `${POST.text} (friend only)` };
  await call("POST", "/api/ingest", { posts: [only] }, "friend");
  assert.equal(statusOf("friend", only.key), "new");
  assert.equal(statusOf("default", only.key), undefined);
  withProfile("friend", () => db.prepare("DELETE FROM posts WHERE urn = ?").run(only.key));
});

test("one LLM extraction serves both profiles; each filters it with its own preferences", async () => {
  resetGatewayState();
  extractCalls = 0;
  await processIn("default");
  await processIn("friend");
  assert.equal(extractCalls, 1, "the friend's run reuses the shared extraction");
  assert.equal(statusOf("default", POST.key), "matched"); // Noida is in the owner's locations
  assert.equal(statusOf("friend", POST.key), "filtered_out"); // the friend only takes Pune
  const ev = withProfile("friend", () => db.prepare("SELECT data FROM events WHERE type = 'llm_extract'").get() as { data: string });
  assert.equal(JSON.parse(ev.data).cached, true);

  // The LLM budget counts calls from every profile (the API keys are shared).
  assert.equal(withProfile("friend", () => llmUsage().usedToday), 1);

  // Re-extract asks the LLM again (a fresh answer), and the budget sees both calls.
  const id = withProfile("friend", () => (db.prepare("SELECT id FROM posts WHERE urn = ?").get(POST.key) as { id: number }).id);
  await withProfile("friend", () => reprocessOne(id));
  assert.equal(extractCalls, 2);
  assert.equal(llmUsage().usedToday, 2);
});

test("decisions, drafts, contacts and send pause stay with their profile", async () => {
  withProfile("default", () => db.exec("UPDATE posts SET decision = 'accepted'"));
  withProfile("default", () => db.exec("INSERT INTO contacts (email, last_contacted_at, times_contacted) VALUES ('hr@acme.example', 1, 1)"));
  assert.equal(count("friend", "SELECT COUNT(*) AS n FROM posts WHERE decision IS NOT NULL"), 0);
  assert.equal(count("friend", "SELECT COUNT(*) AS n FROM contacts"), 0);

  await call("POST", "/api/send/pause", { reason: "owner away" });
  assert.equal((await call("GET", "/api/send/status")).body.paused, true);
  assert.equal((await call("GET", "/api/send/status", undefined, "friend")).body.paused, false);
});

test("Gmail: each profile reads its own env vars and never falls back to another's", async () => {
  assert.equal(config.gmail.user, "owner@example.com");
  assert.equal(withProfile("friend", () => config.gmail.user), "");
  assert.equal(withProfile("friend", () => envName("GMAIL_USER")), "GMAIL_USER__FRIEND");
  const st = await call("GET", "/api/send/status", undefined, "friend");
  assert.equal(st.body.configured, false);
  assert.equal(st.body.gmailUser, null);

  process.env.GMAIL_USER__FRIEND = "friend@example.com";
  process.env.GMAIL_APP_PASSWORD__FRIEND = "other other other other";
  assert.equal(withProfile("friend", () => config.gmail.user), "friend@example.com");
  assert.equal(config.gmail.user, "owner@example.com");
});

test("auto search: one runner (default profile) searching every profile's queries", async () => {
  assert.deepEqual(runnerPrefs().search.queries, ["hiring node developer", "tokyo node developer"]); // case-insensitive dedupe
  const st = await call("GET", "/api/search/status", undefined, "friend");
  assert.equal(st.body.ok, true);
  assert.deepEqual(st.body.settings.queries, ["hiring node developer", "tokyo node developer"]);
  // Run events go to the default profile's DB, whichever profile's page asked.
  await call("POST", "/api/search/start", { trigger: "manual" }, "friend");
  assert.equal(count("friend", "SELECT COUNT(*) AS n FROM events WHERE type LIKE 'search_%'"), 0);
});

test("the default profile keeps its pre-030 files and database (nothing to move)", () => {
  assert.equal(dbPathFor("default"), path.join(sandbox, "test.db")); // DB_PATH here; data/hireloop.db in real use
  assert.equal(connFor("default"), connFor("default")); // one connection per profile
  assert.ok(existsSync(path.join(profileDir, "preferences.yaml")));
});

// ---------- 031: Jobs to approve ----------

const REMOTE = (n: number) => ({
  key: `urn:li:activity:74000000000000001${n}`,
  author: `Globex Recruiter ${n}`,
  text: `Globex is hiring a Full Stack Developer (Node.js, React), Remote, 2-4 years, opening ${n}. Send your resume to jobs${n}@globex.example`,
});
const idOf = (profile: string, urn: string) => withProfile(profile, () => (db.prepare("SELECT id FROM posts WHERE urn = ?").get(urn) as { id: number }).id);
const decisionOf = (profile: string, urn: string) =>
  withProfile(profile, () => (db.prepare("SELECT decision FROM posts WHERE urn = ?").get(urn) as { decision: string | null }).decision);

test("031 To approve: undecided fitting jobs, best score first, with how they fit the other profile", async () => {
  await call("POST", "/api/ingest", { posts: [REMOTE(1), REMOTE(2), REMOTE(3)] });
  await processIn("default");
  await processIn("friend");
  for (const n of [1, 2, 3]) {
    assert.equal(statusOf("default", REMOTE(n).key), "matched");
    assert.equal(statusOf("friend", REMOTE(n).key), "matched"); // remote is in both people's locations
  }
  const list = await call("GET", "/api/posts?status=to_approve");
  assert.equal(list.body.views.to_approve, 3); // the Noida post was accepted earlier, so it's not "to approve"
  const scores = list.body.posts.map((p: { job: { score: number } }) => p.job.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  const other = list.body.posts[0].others;
  assert.deepEqual(other.map((o: { profile: string; name: string; status: string; fits: boolean }) => [o.profile, o.name, o.status, o.fits]), [
    ["friend", "Friend Candidate", "matched", true],
  ]);
  // From the friend's side, the Noida post shows it fits the owner (and that the owner already accepted it).
  const theirs = await call("GET", "/api/posts?status=filtered_out", undefined, "friend");
  const noida = theirs.body.posts.find((p: { urn: string }) => p.urn === POST.key);
  assert.deepEqual([noida.others[0].profile, noida.others[0].fits, noida.others[0].decision], ["default", true, "accepted"]);
});

test("031 bulk decisions: checked like single ones, other profiles only where it fits and they haven't decided", async () => {
  const [a, b, c] = [1, 2, 3].map((n) => idOf("default", REMOTE(n).key));
  const noida = idOf("default", POST.key);

  assert.equal((await call("POST", "/api/posts/decisions", { ids: [], decision: "accepted" })).status, 400);
  assert.equal((await call("POST", "/api/posts/decisions", { ids: [a], decision: "maybe" })).status, 400);
  assert.equal((await call("POST", "/api/posts/decisions", { ids: [a], decision: "accepted", also_for: ["nobody"] })).status, 404);
  assert.equal((await call("POST", "/api/posts/decisions", { ids: [a], decision: null, also_for: ["friend"] })).status, 400);

  // The friend already rejected job 2 themselves: "for both" must not override it.
  withProfile("friend", () => db.prepare("UPDATE posts SET decision = 'rejected' WHERE urn = ?").run(REMOTE(2).key));
  const filteredForFriend = idOf("friend", POST.key);

  const r = await call("POST", "/api/posts/decisions", { ids: [a, b, c, 999999], decision: "accepted", also_for: ["friend"] });
  assert.equal(r.status, 200);
  const [mine, theirs] = r.body.results;
  assert.equal(mine.profile, "default");
  assert.equal(mine.done, 3);
  assert.deepEqual(mine.skipped, [{ id: 999999, reason: "Post not found" }]);
  assert.match(mine.note, /email\.yaml/); // no email.yaml in this sandbox: accepted, drafts wait
  assert.equal(theirs.profile, "friend");
  assert.equal(theirs.done, 2);
  assert.deepEqual(theirs.skipped.map((s: { reason: string }) => s.reason), ["already rejected there"]);
  assert.equal(decisionOf("friend", REMOTE(1).key), "accepted");
  assert.equal(decisionOf("friend", REMOTE(2).key), "rejected");
  assert.equal(decisionOf("friend", REMOTE(3).key), "accepted");
  assert.equal(count("default", "SELECT COUNT(*) AS n FROM events WHERE type = 'post_accepted'") >= 3, true);

  // A post that doesn't fit is skipped with the same reason a single Accept gives.
  const bad = await call("POST", "/api/posts/decisions", { ids: [filteredForFriend], decision: "accepted" }, "friend");
  assert.match(bad.body.results[0].skipped[0].reason, /Only matched, phone, contract or Apply-manually posts can be accepted/);

  // Bulk reject and bulk undo work on this profile alone.
  const rej = await call("POST", "/api/posts/decisions", { ids: [a, noida], decision: "rejected" });
  assert.equal(rej.body.results[0].done, 2);
  assert.equal(decisionOf("friend", REMOTE(1).key), "accepted"); // untouched without also_for
  await call("POST", "/api/posts/decisions", { ids: [a], decision: null });
  assert.equal(decisionOf("default", REMOTE(1).key), null);
  assert.equal((await call("GET", "/api/posts?status=to_approve")).body.views.to_approve, 1);
});
