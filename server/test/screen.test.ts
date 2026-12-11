// 045: screening in batches (screen-jobs skill on the LLM gateway) and Claude being unavailable.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile } from "./helpers.ts";
import { writeFileSync } from "node:fs";
import path from "node:path";

writeProfile(DUMMY_PREFS);
writeFileSync(path.join(profileDir, "profile.md"), DUMMY_PROFILE);

const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { ProviderError } = await import("../src/llm/providers.ts");
const { screenPosts, batches } = await import("../src/process/screen.ts");
const { SYSTEM_PROMPT } = await import("../src/process/extract-prompt.ts");
const { loadSkill } = await import("../src/skills/load.ts");
const { askClaude, claudeBlocker, ClaudeUnavailableError, resetClaudeForTest } = await import("../src/skills/claude.ts");
const { setClaudeForTest } = await import("../src/skills/runner.ts");
const { DraftSchema } = await import("../src/prepare/draft-prompt.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;

after(cleanup);

/** Real post rows (llm_calls.post_id points at posts). */
function makePosts(texts: string[]): { id: number; text: string }[] {
  const tag = Math.random().toString(36).slice(2, 10);
  ingestPosts(texts.map((text, i) => ({ key: `ck:screen-${tag}-${i}-000000000000`, author: "Someone", text: `${text} ${tag}` })));
  return texts.map((_, i) => {
    const row = db.prepare("SELECT id, text FROM posts WHERE urn = ?").get(`ck:screen-${tag}-${i}-000000000000`) as { id: number; text: string };
    return { id: row.id, text: row.text };
  });
}

const job = (title: string) => ({ is_job_post: true, roles: [{ title, tech_stack: ["Node.js"], email_refs: [] }] });
let replies: (string | Error)[] = [];
const prompts: string[] = [];
const fake: Provider = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }) {
    assert.equal(system, SYSTEM_PROMPT);
    prompts.push(prompt);
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return r ?? "{}";
  },
};
setProvidersForTest([fake]);

test("skill files: frontmatter removed, the same text the gateway sends", () => {
  assert.equal(SYSTEM_PROMPT, loadSkill("screen-jobs"));
  assert.ok(SYSTEM_PROMPT.startsWith("You extract structured data"));
  assert.throws(() => loadSkill("no-such-skill"), /Skill file missing: \.claude\/skills\/no-such-skill\/SKILL\.md/);
});

test("one call for the batch; an answer missing or invalid is asked again alone; ids are matched, not the order", async () => {
  resetGatewayState();
  prompts.length = 0;
  replies = [
    // P3 first (ids matter), P2 invalid (no is_job_post), P4 missing
    JSON.stringify({ posts: [{ id: "P3", ...job("Three") }, { id: "P1", ...job("One") }, { id: "P2", roles: [] }] }),
    JSON.stringify({ posts: [{ id: "P1", ...job("Two, alone") }] }),
    JSON.stringify([{ id: 1, ...job("Four, alone") }]), // a bare array and a numeric id are fine
  ];
  const posts = makePosts([1, 2, 3, 4].map((n) => `post ${n} mail hr${n}@x.example`));
  const out = await screenPosts(posts);
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /P1[\s\S]*P2[\s\S]*P3[\s\S]*P4/);
  assert.match(prompts[1], /=== POST P1 ===\n"""\npost 2 /);
  assert.match(prompts[2], /=== POST P1 ===\n"""\npost 4 /);
  const title = (id: number) => {
    const r = out.get(id)!;
    return r.ok ? r.data.roles[0].title : `error: ${r.error}`;
  };
  assert.deepEqual(posts.map((p) => title(p.id)), ["One", "Two, alone", "Three", "Four, alone"]);
});

test("a post still invalid alone is an error; a failed call fails its whole batch", async () => {
  resetGatewayState();
  replies = ["not json", "still not json"]; // the gateway retries an invalid reply once
  const [x] = makePosts(["x"]);
  const one = await screenPosts([x]);
  assert.equal(one.get(x.id)!.ok, false);

  resetGatewayState();
  replies = [new ProviderError("auth", "fake: bad key")];
  const ab = makePosts(["a", "b"]);
  const all = await screenPosts(ab);
  for (const { id } of ab) {
    const r = all.get(id)!;
    assert.ok(!r.ok && r.unavailable && /bad key/.test(r.error));
  }
});

test("batches of SCREEN_BATCH_SIZE", () => {
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(batches([], 10), []);
});

test("Claude: off → ClaudeUnavailableError before any run; a usage limit pauses every job; runs are logged", async () => {
  resetClaudeForTest();
  let runs = 0;
  setClaudeForTest(async () => {
    runs++;
    return JSON.stringify({ intro: "I'm [MY_NAME], a full stack developer who builds Node.js and React apps.", highlights: "In my current role, I've built Node.js services and React apps used by real customers every day." });
  });
  const ask = () => askClaude({ job: "draft", postId: null, system: "s", prompt: "p", schema: DraftSchema });

  process.env.CLAUDE_ENABLED = "false";
  await assert.rejects(ask, (e: unknown) => e instanceof ClaudeUnavailableError && /turned off/.test(e.message));
  assert.equal(runs, 0);
  delete process.env.CLAUDE_ENABLED;

  assert.equal((await ask()).provider, "claude");
  assert.equal(runs, 1);

  const { ClaudeError } = await import("../src/skills/runner.ts");
  setClaudeForTest(async () => {
    throw new ClaudeError("usage_limit", "Claude AI usage limit reached");
  });
  await assert.rejects(ask, (e: unknown) => e instanceof ClaudeUnavailableError && /paused until \d\d:\d\d/.test(e.message));
  assert.match(claudeBlocker()!.message, /paused until/);
  resetClaudeForTest();
  assert.equal(claudeBlocker(), null);

  process.env.CLAUDE_DAILY_RUNS = "1"; // two runs logged today already
  assert.match(claudeBlocker()!.message, /daily limit of 1/);
  delete process.env.CLAUDE_DAILY_RUNS;
  setClaudeForTest(null);
});
