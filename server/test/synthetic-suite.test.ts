// The synthetic replay suite (010): ~34 dummy posts through ingest → Process with a fake LLM.
// One table of mismatches is printed if anything is off, so a rule change shows exactly what moved.
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { cleanup, writeProfile, useFakeModel } from "./helpers.ts";
import { SYNTHETIC } from "./fixtures/synthetic-posts.ts";

writeProfile();
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { ProviderError } = await import("../src/llm/providers.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;

after(cleanup);

const byId = new Map(SYNTHETIC.map((s) => [s.id, s]));
const reached = new Set<string>();
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ prompt }) {
    const id = prompt.match(/\[S:(\d+)\]/)?.[1];
    const s = id ? byId.get(id) : undefined;
    if (!s) throw new Error(`fake LLM: unknown post in prompt`);
    reached.add(s.id);
    if (s.llm === "fail") throw new ProviderError("server", "fake: HTTP 503");
    return JSON.stringify(s.llm);
  },
};

type Row = { urn: string; status: string; reject_reason: string | null; match_reasons: string | null };
const rows = new Map<string, Row>();

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestPosts(SYNTHETIC.map((s) => ({ key: `ck:synthetic${s.id.padStart(12, "0")}`, author: s.author, text: s.text })));
  startProcessing();
  for (let i = 0; i < 500 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  for (const r of db
    .prepare("SELECT p.urn, p.status, p.reject_reason, j.match_reasons FROM posts p LEFT JOIN jobs j ON j.post_id = p.id")
    .all() as Row[]) {
    rows.set(r.urn.replace("ck:synthetic", "").replace(/^0+(?=\d{2})/, ""), r);
  }
});

test(`all ${SYNTHETIC.length} synthetic posts end in the expected status, with the expected reason`, () => {
  const bad: string[] = [];
  for (const s of SYNTHETIC) {
    const r = rows.get(s.id);
    const why = [r?.reject_reason ?? "", ...(r?.match_reasons ? (JSON.parse(r.match_reasons) as string[]) : [])].join(" | ");
    if (!r) bad.push(`S${s.id}: not stored`);
    else if (r.status !== s.expect.status) bad.push(`S${s.id}: expected ${s.expect.status}, got ${r.status} (${why})`);
    else if (s.expect.reason && !s.expect.reason.test(why)) bad.push(`S${s.id}: reason ${s.expect.reason} not in "${why}"`);
  }
  assert.deepEqual(bad, [], `\n${bad.join("\n")}`);
});

test("only posts that pass the free pre-filter reach the LLM", () => {
  const expected = SYNTHETIC.filter((s) => s.llm !== null).map((s) => s.id).sort();
  assert.deepEqual([...reached].sort(), expected);
});

test("every dropped post has a reason", () => {
  for (const [id, r] of rows) {
    if (["blocked", "rejected_prefilter", "not_job", "filtered_out", "error"].includes(r.status)) assert.ok(r.reject_reason, `S${id} has no reason`);
  }
});

test("job list with per-role emails: the best role is an emailable fit, and each role keeps its own email", () => {
  const j = db
    .prepare("SELECT j.* FROM jobs j JOIN posts p ON p.id = j.post_id WHERE p.urn = ?")
    .get("ck:synthetic000000000030") as Record<string, string | number>;
  const results = JSON.parse(j.role_results as string) as { fit: boolean; emails: string[] }[];
  assert.deepEqual(results.map((r) => [r.fit, r.emails]), [
    [true, ["fs@alpha.example"]],
    [true, ["node@beta.example"]],
    [false, ["qa@gamma.example"]],
  ]);
  assert.equal(j.title, "Full Stack Developer"); // flat columns = best role
  assert.deepEqual(JSON.parse(j.other_titles as string), ["Node.js Developer", "QA Engineer"]);
});
