// 018 settings in the browser: only the 3 profile files, example fallback, live check, refuse broken YAML, atomic
// save with mode 600 + backups, the preferences form keeping comments, secrets status never leaking a value, and the
// free key / Gmail login tests. Dummy files + fakes only.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.GMAIL_USER = "me@example.com"; // set before load: server/.env never overrides these
process.env.GMAIL_APP_PASSWORD = "dummy-secret-123";
process.env.GEMINI_API_KEY = "gem-secret-xyz";

const { cleanup, profileDir, writeProfile } = await import("./helpers.ts");
writeProfile();
writeFileSync(path.join(profileDir, "email.example.yaml"), "# example\nresumes: []\n");
const { createApp } = await import("../src/app.ts");
const { setProvidersForTest } = await import("../src/llm/gateway.ts");
const { setInboxForTest } = await import("../src/send/replies/inbox.ts");
const { db } = await import("../src/db/index.ts");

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

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}/api/settings${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const file = (n: string) => path.join(profileDir, n);

test("read: the file, or its example when missing; unknown names are 404", async () => {
  const p = (await call("GET", "/files/profile")).body;
  assert.equal(p.exists, true);
  assert.match(p.content, /^# Test Candidate/);
  assert.equal(p.check.state, "ok");
  const e = (await call("GET", "/files/email")).body;
  assert.deepEqual([e.exists, e.fromExample, e.content], [false, true, "# example\nresumes: []\n"]);
  assert.equal((await call("GET", "/files/resume-pdf")).status, 404);
  assert.equal((await call("GET", "/files/..%2F..%2Fserver%2F.env")).status, 404);
});

test("check without saving; broken YAML is refused and the file is unchanged", async () => {
  const before = readFileSync(file("preferences.yaml"), "utf8");
  const bad = await call("POST", "/files/preferences/check", { content: "roles: [node\nmy_experience_years: 2" });
  assert.equal(bad.body.check.state, "invalid");
  assert.match(bad.body.check.reason, /YAML syntax error/);
  const r = await call("PUT", "/files/preferences", { content: "roles: []\nmy_experience_years: 2\naccept_exp_range: [1, 3]\n" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /roles/);
  assert.equal(readFileSync(file("preferences.yaml"), "utf8"), before);
});

test("save: atomic, mode 600, previous version backed up (last 10 kept), logged without content", async () => {
  const draft = "# Test Candidate\n\n## Summary\n<Your summary>\n";
  const r = await call("PUT", "/files/profile", { content: draft });
  assert.equal(r.status, 200);
  assert.equal(r.body.check.state, "template"); // work in progress is allowed for profile.md
  assert.equal(readFileSync(file("profile.md"), "utf8"), draft);
  assert.equal(statSync(file("profile.md")).mode & 0o777, 0o600);
  for (let i = 0; i < 12; i++) await call("PUT", "/files/profile", { content: `${draft}\nversion ${i}\n` });
  const backups = readdirSync(file(".backups")).filter((f) => f.startsWith("profile.md."));
  assert.equal(backups.length, 10);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'settings_saved' ORDER BY id DESC LIMIT 1").get() as { data: string };
  assert.deepEqual(Object.keys(JSON.parse(ev.data)).sort(), ["bytes", "file", "state"]);
  assert.ok(!ev.data.includes("Test Candidate"));
  assert.ok(!readdirSync(profileDir).some((f) => f.includes(".tmp-")));
});

test("preferences form: values in, YAML out with comments and [a, b] lists kept", async () => {
  const yaml = `# My filters
roles: [node, backend]   # what I do
my_experience_years: 2
accept_exp_range: [1, 4]
locations: [noida, remote]
must_have_any: [node]
avoid: [sales]

# freshness
max_post_age_days: 7

send:
  daily_cap: 20   # careful with Gmail
  gap_seconds: [60, 120]
  recontact_after_days: 30
  dry_run: true
`;
  assert.equal((await call("PUT", "/files/preferences", { content: yaml })).status, 200);
  const got = (await call("GET", "/preferences")).body;
  assert.deepEqual(got.values.roles, ["node", "backend"]);
  assert.equal(got.values.max_post_age_days, 7);
  assert.deepEqual(got.values.send.hours, ["09:30", "18:30"]); // default when the key is missing

  const values = { ...got.values, roles: ["node", "backend", "full stack"], max_post_age_days: null, send: { ...got.values.send, daily_cap: 15, hours: ["10:00", "18:00"] } };
  const r = await call("PUT", "/preferences", { values });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = readFileSync(file("preferences.yaml"), "utf8");
  assert.match(out, /^# My filters/);
  assert.match(out, /roles: \[node, backend, full stack\]\s+# what I do/);
  assert.match(out, /daily_cap: 15\s+# careful with Gmail/);
  assert.match(out, /hours: \["10:00", "18:00"\]/);
  assert.ok(!out.includes("block_authors")); // empty optional keys aren't added
  assert.ok(!out.includes("max_post_age_days"));
  assert.equal((await call("GET", "/preferences")).body.check.state, "ok");

  const bad = await call("PUT", "/preferences", { values: { ...values, accept_exp_range: [5, 1] } });
  assert.equal(bad.status, 400);
  assert.equal(readFileSync(file("preferences.yaml"), "utf8"), out);
});

test("secrets: status only, no key value ever in the response", async () => {
  const { body } = await call("GET", "/secrets");
  const text = JSON.stringify(body);
  for (const secret of ["dummy-secret-123", "gem-secret-xyz"]) assert.ok(!text.includes(secret), secret);
  assert.equal(body.gmail.passwordSet, true);
  assert.equal(body.gmail.user, "me@example.com");
  assert.equal(body.llm.find((p: any) => p.name === "gemini").configured, true);
});

test("free tests: LLM keys (list models, no prompt) and Gmail login", async () => {
  setProvidersForTest([
    { name: "fake", model: "fake-1", rpm: 60, configured: () => true, listModels: async () => ["fake-1", "x"], call: async () => { throw new Error("must not be called"); } },
    { name: "broken", model: "b", rpm: 60, configured: () => true, listModels: async () => { throw new Error("HTTP 401 bad key"); }, call: async () => "" },
  ]);
  const llm = (await call("POST", "/test/llm")).body.results;
  assert.deepEqual(llm[0], { name: "fake", ok: true, model: "fake-1", modelAvailable: true, models: 2 });
  assert.deepEqual([llm[1].ok, llm[1].error], [false, "HTTP 401 bad key"]);

  let closed = 0;
  setInboxForTest(async () => ({ threadOf: async () => null, thread: async () => [], from: async () => [], close: async () => void closed++ }));
  assert.deepEqual((await call("POST", "/test/gmail")).body, { ok: true, user: "me@example.com" });
  assert.equal(closed, 1);
  setInboxForTest(async () => {
    throw new Error("Invalid credentials (Failure)");
  });
  const bad = await call("POST", "/test/gmail");
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Invalid credentials/);
  assert.ok(!existsSync(file("email.yaml"))); // nothing here wrote files it wasn't asked to
});

test("preferences form: an unusual layout (multi-line list) falls back to the YAML Document API, still valid", async () => {
  const yaml = "roles:\n  - node\n  - backend\nmy_experience_years: 2\naccept_exp_range: [1, 4]\nlocations: [noida]\n";
  assert.equal((await call("PUT", "/files/preferences", { content: yaml })).status, 200);
  const got = (await call("GET", "/preferences")).body;
  const r = await call("PUT", "/preferences", { values: { ...got.values, roles: ["node", "backend", "sde"] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await call("GET", "/preferences")).body.values.roles, ["node", "backend", "sde"]);
  assert.equal((await call("GET", "/preferences")).body.check.state, "ok");
});

test("resume.pdf is optional now (emails link Drive resumes): setup is ready without it", async () => {
  const { rmSync } = await import("node:fs");
  rmSync(file("resume.pdf"), { force: true });
  writeProfile(); // valid profile + preferences again (earlier tests changed them)
  rmSync(file("resume.pdf"), { force: true });
  const h = (await (await fetch(`${base}/api/health`)).json()) as Record<string, any>;
  assert.equal(h.profile.ready, true);
  assert.equal(h.profile.files.resume.state, "ok");
  assert.match(h.profile.files.resume.reason, /optional/);
});
