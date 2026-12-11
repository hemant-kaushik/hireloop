// 025: minimum score, Contract tab, Accept / Reject on posts (only accepted posts get an email drafted).
// Dummy posts and a fake LLM only.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile, useFakeModel } from "./helpers.ts";

const PROFILE = DUMMY_PROFILE.replace("## Summary", "## Contact\n- Email: test.candidate@example.com\n- Phone: +91 90000 00000\n\n## Summary");
const EMAIL_YAML = `
title: Software Developer
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FULLSTACK123/view
    match: [full stack, mern, react, node]
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  {{intro}}

  {{highlights}}

  Resume: {{resume_link}}

  {{signature}}
`;

writeProfile({ ...DUMMY_PREFS, min_score: 75 });
writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT } = await import("../src/prepare/draft-prompt.ts");
const { SYSTEM_PROMPT } = await import("../src/process/extract-prompt.ts");
const { applyRules } = await import("../src/process/rules.ts");
const { validatePreferences } = await import("../src/lib/profile.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;
type Role = import("../src/process/extract-prompt.ts").Role;

// ---------- rules ----------

const ROLE: Role = {
  title: "Full Stack Developer", company: "Acme", exp_min: 2, exp_max: 4, location: "Noida", work_mode: null, employment_type: null,
  tech_stack: ["React", "Node.js"], nice_to_have: [], apply_url: null, email_refs: [],
};
const rules = (role: Partial<Role>, text = "We are hiring", prefs: Record<string, unknown> = {}) =>
  applyRules({
    text, prefs: { ...DUMMY_PREFS, ...prefs }, skills: ["React", "Node.js"], emails: ["jobs@acme.example"],
    extraction: { is_job_post: true, is_job_seeker: false, company: null, apply_url: null, summary: null, apply: { instructions: null, subject_format: null, details_requested: [] }, roles: [{ ...ROLE, ...role }] },
  });

test("min_score: a fitting role below it is filtered out with its score; 0 / missing = off", () => {
  // 1/3 of the stack matches → 50/3 + 20 + 20 + 10 = 67
  const low = { tech_stack: ["React", "Kafka", "Go"] };
  assert.equal(rules(low).status, "matched");
  const r = rules(low, "We are hiring", { min_score: 75 });
  assert.equal(r.status, "filtered_out");
  assert.deepEqual(r.filterReasons, ["Score 67: below your minimum score of 75"]);
  assert.equal(rules({}, "We are hiring", { min_score: 75 }).status, "matched"); // 100
  const { min_score: _m, ...noMin } = DUMMY_PREFS;
  assert.equal(validatePreferences(noMin).prefs?.min_score, 0);
  assert.match(validatePreferences({ ...DUMMY_PREFS, min_score: 120 }).errors.join(" "), /min_score/);
});

test("contract: employment type, title or contract words in the post → contract; smart contracts don't count", () => {
  assert.equal(rules({ employment_type: "contract" }).status, "contract");
  assert.equal(rules({ employment_type: "freelance" }).status, "contract");
  assert.equal(rules({ title: "Full Stack Developer (Contract)" }).status, "contract");
  for (const t of ["This is a contract based role", "6 months contract, extendable", "Job type: Contract", "C2H opening", "Contract-to-hire", "on contract basis", "Contractual position", "Freelancers welcome"]) {
    assert.equal(rules({}, `We are hiring. ${t}.`).status, "contract", t);
  }
  for (const t of ["Experience writing smart contracts in Solidity", "Full-time, permanent role", "contact us at jobs@acme.example"]) {
    assert.equal(rules({}, `We are hiring. ${t}.`).status, "matched", t);
  }
  assert.ok(rules({ employment_type: "contract" }).matchReasons.includes("Contract job"));
  assert.equal(rules({ employment_type: "contract" }, "x", { disable_rules: ["contract"] }).status, "matched");
  assert.equal(rules({ employment_type: "contract", exp_min: 0, exp_max: 1 }).status, "filtered_out"); // rules first
});

// ---------- end to end: Process → Accept / Reject → Drafts ----------

const extractReply: Record<string, unknown> = {
  "[T:keep]": { is_job_post: true, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["React", "Node.js"] }] },
  "[T:skip]": { is_job_post: true, roles: [{ title: "Backend Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js"] }] },
  "[T:later]": { is_job_post: true, roles: [{ title: "Node.js Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js"] }] },
  "[T:cont]": { is_job_post: true, roles: [{ title: "MERN Developer", exp_min: 2, exp_max: 4, location: "Noida", employment_type: "contract", tech_stack: ["React", "Node.js"] }] },
  "[T:call]": { is_job_post: true, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["React", "Node.js"] }] },
  "[T:nojob]": { is_job_post: false, roles: [] },
  "[T:low]": { is_job_post: true, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["React", "Kafka", "Go"] }] },
};
let draftCalls = 0;
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ system, prompt }) {
    if (system === DRAFT_SYSTEM_PROMPT) {
      draftCalls++;
      return JSON.stringify({
        intro: "I'm [MY_NAME], a full stack developer building Node.js and React applications with PostgreSQL.",
        highlights: "In my current role, I've built Node.js and React apps used by real customers every day.",
      });
    }
    if (system === SYSTEM_PROMPT) {
      const tag = Object.keys(extractReply).find((t) => prompt.includes(t));
      if (tag) return JSON.stringify(extractReply[tag]);
    }
    throw new Error("unexpected call");
  },
};

let base = "";
let close: () => void;
const ids: Record<string, number> = {};
async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const tab = async (s: string) => (await call("GET", `/api/posts?status=${s}`)).body;
const inTab = async (s: string, id: number) => (await tab(s)).posts.some((p: any) => p.id === id);

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestPosts(
    ["keep", "skip", "later", "cont", "low"].map((t, i) => ({
      key: `ck:decide-${t}-0000000${i}`, author: `HR ${t}`, text: `[T:${t}] We're hiring a developer, Noida, 2-4 yrs. Mail hr@${t}.example`,
    })).concat([
      { key: "ck:decide-call-000000009", author: "HR call", text: "[T:call] We're hiring a Full Stack Developer, Noida, 2-4 yrs. Call 98765 43210" },
      { key: "ck:decide-nojob-00000010", author: "HR nojob", text: "[T:nojob] We're hiring? No, just sharing our team offsite photos. Great quarter, everyone!" },
      { key: "ck:decide-noise-00000011", author: "Someone", text: "[T:noise] Happy Diwali to all my connections! Wishing you joy and light." },
    ]),
  );
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:(\w+)\]/.exec(r.text)![1]] = r.id;
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  startProcessing(100);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
});
after(() => {
  close();
  cleanup();
});

test("Process drafts nothing by itself; matched, contract and low-score posts land in their tabs", async () => {
  assert.equal(draftCalls, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM drafts").get() as { n: number }).n, 0);
  const m = await tab("matched");
  assert.deepEqual(m.posts.map((p: any) => p.id).sort(), [ids.keep, ids.skip, ids.later].sort());
  assert.deepEqual([m.counts.contract, m.counts.accepted, m.counts.rejected], [1, 0, 0]);
  assert.ok(await inTab("contract", ids.cont));
  assert.ok(await inTab("filtered_out", ids.low));
  assert.match((await call("GET", `/api/posts/${ids.low}`)).body.post.reject_reason, /below your minimum score of 75/);
  assert.equal((await call("GET", "/api/drafts")).body.pending, 0);
});

test("Accept drafts the email right away and moves the post to Accepted", async () => {
  const r = await call("POST", `/api/posts/${ids.keep}/decision`, { decision: "accepted" });
  assert.equal(r.status, 200);
  assert.equal(r.body.draft.status, "drafted");
  assert.equal(draftCalls, 1);
  assert.ok(!(await inTab("matched", ids.keep)));
  const a = await tab("accepted");
  assert.deepEqual([a.posts.map((p: any) => p.id), a.counts.accepted], [[ids.keep], 1]);
  assert.equal(a.posts[0].decision, "accepted");
  const drafts = (await call("GET", "/api/drafts?status=drafted")).body.drafts;
  assert.deepEqual(drafts.map((d: any) => d.post_id), [ids.keep]);
  // The draft card gets the full post text (025: "Show full post").
  assert.match(drafts[0].post.text, /^\[T:keep\] We're hiring/);
  const events = (await call("GET", `/api/posts/${ids.keep}`)).body.events.map((e: any) => e.type);
  assert.ok(events.includes("post_accepted") && events.includes("draft_created"));
});

test("a contract post can be accepted and emailed; an Apply-manually or filtered post can't be accepted", async () => {
  const r = await call("POST", `/api/posts/${ids.cont}/decision`, { decision: "accepted" });
  assert.equal(r.body.draft.status, "drafted");
  assert.ok(await inTab("accepted", ids.cont));
  assert.ok(!(await inTab("contract", ids.cont)));
  const bad = await call("POST", `/api/posts/${ids.low}/decision`, { decision: "accepted" });
  assert.equal(bad.status, 400);
  assert.equal((await call("POST", `/api/posts/${ids.low}/decision`, { decision: "maybe" })).status, 400);
});

test("Reject moves the post to Rejected with no LLM call; Undo puts it back in Matched", async () => {
  const calls = draftCalls;
  const r = await call("POST", `/api/posts/${ids.skip}/decision`, { decision: "rejected" });
  assert.equal(r.status, 200);
  assert.equal(draftCalls, calls);
  assert.ok(!(await inTab("matched", ids.skip)));
  assert.ok(await inTab("rejected", ids.skip));
  await call("POST", `/api/posts/${ids.skip}/decision`, { decision: null });
  assert.ok(await inTab("matched", ids.skip));
  await call("POST", `/api/posts/${ids.skip}/decision`, { decision: "rejected" });
});

test("rejecting an accepted post rejects its unsent email; rejecting the email on Drafts rejects the post; Reopen accepts it", async () => {
  const draft = (id: number) => db.prepare("SELECT id, status FROM drafts WHERE post_id = ? AND kind = 'email'").get(id) as { id: number; status: string };

  // Reject on Posts → its draft leaves To review.
  await call("POST", `/api/posts/${ids.cont}/decision`, { decision: "rejected" });
  assert.equal(draft(ids.cont).status, "rejected");
  assert.ok(await inTab("rejected", ids.cont));

  // Reject the email on Drafts → the post moves to Rejected.
  await call("POST", `/api/drafts/${draft(ids.keep).id}/reject`);
  assert.ok(await inTab("rejected", ids.keep));
  assert.ok(!(await inTab("accepted", ids.keep)));
  await call("POST", `/api/drafts/${draft(ids.keep).id}/reopen`);
  assert.ok(await inTab("accepted", ids.keep));

  // 046: Undo in History, then Approve again in the Inbox → the same email is back in To review (no new LLM call).
  const calls = draftCalls;
  await call("POST", `/api/posts/${ids.cont}/decision`, { decision: null });
  assert.ok(await inTab("to_approve", ids.cont));
  const again = await call("POST", `/api/posts/${ids.cont}/decision`, { decision: "accepted" });
  assert.equal(again.body.draft?.status, "drafted");
  assert.equal(draft(ids.cont).status, "drafted");
  assert.equal(draftCalls, calls);

  // Every post sits in exactly one tab: the tab counts add up to All.
  const c = (await tab("all")).counts;
  const all = (db.prepare("SELECT COUNT(*) AS n FROM posts WHERE status != 'duplicate'").get() as { n: number }).n;
  const sum = Object.entries(c).filter(([k]) => k !== "duplicate").reduce((n, [, v]) => n + (v as number), 0);
  assert.equal(sum, all);
});

test("Draft N accepted posts: only accepted posts are drafted", async () => {
  db.prepare("UPDATE posts SET decision = 'accepted' WHERE id = ?").run(ids.later); // accepted while drafting couldn't run
  const d = await call("GET", "/api/drafts");
  assert.equal(d.body.pending, 1);
  await call("POST", "/api/drafts/run");
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(draft2(ids.later), "drafted");
  assert.equal(draft2(ids.skip), undefined); // rejected: never drafted
});
const draft2 = (id: number) => (db.prepare("SELECT status FROM drafts WHERE post_id = ? AND kind = 'email'").get(id) as { status: string } | undefined)?.status;

test("026: accepting a phone-only post moves it to 📱 Mobile, not Accepted (no draft, no LLM call)", async () => {
  assert.ok(await inTab("phone", ids.call));
  const calls = draftCalls;
  const r = await call("POST", `/api/posts/${ids.call}/decision`, { decision: "accepted" });
  assert.equal(r.body.draft, null);
  assert.match(r.body.note, /Ready → To review under Apply yourself \/ Call/);
  assert.equal(draftCalls, calls);
  assert.ok(await inTab("mobile", ids.call));
  assert.ok(!(await inTab("accepted", ids.call)));
  assert.ok(!(await inTab("phone", ids.call)));
  // 046: Ready lists it under Apply yourself / Call until you mark it done, then under Sent.
  assert.ok(await inTab("ready_manual", ids.call));
  assert.ok(!(await inTab("done_manual", ids.call)));
  assert.equal((await call("POST", `/api/posts/${ids.call}/applied`, { applied: true })).status, 200);
  assert.ok(!(await inTab("ready_manual", ids.call)));
  assert.ok(await inTab("done_manual", ids.call));
  await call("POST", `/api/posts/${ids.call}/applied`, { applied: false });
  assert.ok(await inTab("ready_manual", ids.call));
});

test("026: Filtered out lists every dropped post with its reason; the tab counts still add up to All", async () => {
  const f = await tab("filtered_out");
  const got = new Map(f.posts.map((p: any) => [p.id, p]));
  for (const t of ["low", "nojob", "noise"]) assert.ok(got.has(ids[t]), t);
  assert.deepEqual(["low", "nojob", "noise"].map((t) => (got.get(ids[t]) as any).status), ["filtered_out", "not_job", "rejected_prefilter"]);
  for (const t of ["low", "nojob", "noise"]) assert.ok((got.get(ids[t]) as any).reject_reason, t);
  assert.equal(f.counts.filtered_out, f.total);
  assert.equal(f.counts.not_job, undefined);
  assert.equal(f.counts.rejected_prefilter, undefined);
  const all = (db.prepare("SELECT COUNT(*) AS n FROM posts WHERE status != 'duplicate'").get() as { n: number }).n;
  const sum = Object.entries(f.counts).filter(([k]) => k !== "duplicate").reduce((n, [, v]) => n + (v as number), 0);
  assert.equal(sum, all);
});

test("046: Inbox → New lists the jobs to approve newest first; Matched (default) best score first", async () => {
  const saved = db.prepare("SELECT id, decision, decided_at FROM posts").all() as { id: number; decision: string | null; decided_at: number | null }[];
  db.prepare("UPDATE posts SET decision = NULL, decided_at = NULL").run();
  db.prepare("UPDATE posts SET seen_at = seen_at + id * 1000").run(); // distinct capture times
  const recent = (await call("GET", "/api/posts?status=to_approve&sort=recent")).body.posts as { seen_at: number; id: number }[];
  const best = (await call("GET", "/api/posts?status=to_approve")).body.posts as { id: number; job: { score: number | null } | null }[];
  assert.ok(recent.length > 1);
  assert.deepEqual(recent.map((p) => p.id).sort(), best.map((p) => p.id).sort()); // same jobs, two orders
  for (let i = 1; i < recent.length; i++) assert.ok(recent[i - 1].seen_at >= recent[i].seen_at);
  const scores = best.map((p) => p.job?.score ?? -1);
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1] >= scores[i]);
  db.prepare("UPDATE posts SET seen_at = seen_at - id * 1000").run();
  const put = db.prepare("UPDATE posts SET decision = ?, decided_at = ? WHERE id = ?");
  for (const r of saved) put.run(r.decision, r.decided_at, r.id);
});

test("046: Matched filter chips: has=email|phone|apply narrow the list, has_counts match", async () => {
  const all = (await call("GET", "/api/posts?status=all&limit=500")).body;
  for (const [has, keep] of Object.entries({
    email: (p: any) => p.emails.length > 0 && p.status !== "no_email",
    phone: (p: any) => p.phones.length > 0,
    apply: (p: any) => p.status === "no_email",
  })) {
    const r = (await call("GET", `/api/posts?status=all&limit=500&has=${has}`)).body;
    const want = all.posts.filter(keep).map((p: any) => p.id).sort();
    assert.deepEqual(r.posts.map((p: any) => p.id).sort(), want, has);
    assert.equal(r.has_counts[has], want.length, `${has} count`);
  }
  assert.ok(all.has_counts.email > 0 && all.has_counts.phone > 0);
});
