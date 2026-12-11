// 023: good-to-have skills, how-to-apply instructions, requested details (→ Needs details), minimum experience.
// Dummy posts and a fake LLM only.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, processAcceptDraft, profileDir, writeProfile, useFakeModel } from "./helpers.ts";

const PROFILE = DUMMY_PROFILE.replace("## Summary", "## Contact\n- Email: test.candidate@example.com\n- Phone: +91 90000 00000\n\n## Summary");
const EMAIL_YAML = `
title: Software Developer
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FULLSTACK123/view
    match: [full stack, mern, react, node]
  - name: Full stack AI
    link: https://drive.google.com/file/d/AI456/view
    match: [llm, rag, genai, ai]
details:
  Notice period: 30 days
  Current CTC: "9 LPA"
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  {{intro}}

  {{highlights}}

  Resume: {{resume_link}}

  {{signature}}
`;

writeProfile();
writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT, DraftSchema, buildDraftPrompt, fixInventedName, niceInProfile } = await import("../src/prepare/draft-prompt.ts");
const { ExtractionSchema, buildScreenPrompt, SYSTEM_PROMPT } = await import("../src/process/extract-prompt.ts");
const { detailLines, pickCombinedResume, pickResume, withDetailsSlot } = await import("../src/prepare/drafts.ts");
const { applyRules } = await import("../src/process/rules.ts");
const { rowToExtraction } = await import("../src/process/job-row.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;
type Role = import("../src/process/extract-prompt.ts").Role;

// ---------- experience: the minimum must be inside accept_exp_range ----------

test("experience: with [2, 4], '1+' / '0–2' / '1–3' / 'up to 3' are dropped; '2–5' / '3+' / '4' kept; '5+' dropped", () => {
  const prefs = { ...DUMMY_PREFS, accept_exp_range: [2, 4] as [number, number], my_experience_years: 3 };
  const base: Role = {
    title: "Node.js Developer", company: "Acme", exp_min: null, exp_max: null, location: "Noida", work_mode: null, employment_type: null,
    tech_stack: ["Node.js"], nice_to_have: [], apply_url: null, email_refs: [],
  };
  const out = (exp_min: number | null, exp_max: number | null) =>
    applyRules({
      text: "We are hiring", prefs, skills: [], emails: ["jobs@acme.example"],
      extraction: { is_job_post: true, is_job_seeker: false, company: null, apply_url: null, summary: null, apply: { instructions: null, subject_format: null, details_requested: [] }, roles: [{ ...base, exp_min, exp_max }] },
    });
  for (const [lo, hi] of [[1, null], [0, 2], [1, 3], [null, 3]] as const) {
    const r = out(lo, hi);
    assert.equal(r.status, "filtered_out", `${lo}–${hi}`);
    assert.match(r.filterReasons[0], /below your minimum of 2 yrs/);
  }
  for (const [lo, hi] of [[2, 5], [3, null], [4, 4]] as const) assert.equal(out(lo, hi).status, "matched", `${lo}–${hi}`);
  assert.match(out(5, null).filterReasons[0], /Needs 5\+ yrs; you accept 2–4 yrs/);
  assert.equal(out(null, null).status, "matched"); // not stated: kept, as before
  assert.ok(out(2, 5).matchReasons.includes("Experience fits: 2–5 yrs"));
  assert.ok(out(4, 4).matchReasons.includes("Experience in your range: 4 yrs"));
});

// ---------- extraction ----------

test("extraction: nice_to_have per role and the post's apply info; missing / odd values are lenient", () => {
  const e = ExtractionSchema.parse({
    is_job_post: true,
    apply: { instructions: "Send CV to [EMAIL1] with subject as below", subject_format: "MERN Dev - <Name> - <YOE>", details_requested: ["Current CTC", "Current CTC", "Notice period"] },
    roles: [{ title: "Full Stack Developer (MERN)", tech_stack: ["React", "Node.js"], nice_to_have: ["LLM", "RAG"] }],
  });
  assert.deepEqual(e.roles[0].nice_to_have, ["LLM", "RAG"]);
  assert.deepEqual(e.apply, { instructions: "Send CV to [EMAIL1] with subject as below", subject_format: "MERN Dev - <Name> - <YOE>", details_requested: ["Current CTC", "Notice period"] });
  const bare = ExtractionSchema.parse({ is_job_post: true, apply: "none", roles: [{ title: "Dev", nice_to_have: null }] });
  assert.deepEqual(bare.apply, { instructions: null, subject_format: null, details_requested: [] });
  assert.deepEqual(bare.roles[0].nice_to_have, []);
  assert.match(SYSTEM_PROMPT, /"nice_to_have"/); // 045: the fields live in the screen-jobs skill
  assert.match(SYSTEM_PROMPT, /"details_requested"/);
  assert.match(buildScreenPrompt(["We're hiring. Good to have: LangChain. Mail hr@x.example"]), /\[EMAIL1\]/);
  // A v2 row (before 023) still reads: no nice_to_have, no apply info.
  const old = rowToExtraction({ extract_version: 2, is_job_post: 1, is_job_seeker: 0, roles: JSON.stringify([{ title: "Dev", tech_stack: [] }]), other_titles: "[]", tech_stack: "[]" } as never);
  assert.deepEqual([old.roles[0].nice_to_have, old.apply.details_requested], [[], []]);
});

// ---------- drafting helpers ----------

test("resume: required words count double, good-to-have words count once", () => {
  const resumes = [
    { name: "Full stack", link: "https://x/1", match: ["mern", "react"], relevant_experience: null, stack: null },
    { name: "AI", link: "https://x/2", match: ["llm", "rag", "langchain"], relevant_experience: null, stack: null },
  ];
  assert.equal(pickResume(resumes, { title: "MERN Developer", tech_stack: ["React"], nice_to_have: ["LLM"] }).name, "Full stack"); // 4 vs 1
  assert.equal(pickResume(resumes, { title: "Developer", tech_stack: [], nice_to_have: ["LLM", "RAG", "LangChain"] }).name, "AI"); // 0 vs 3
});

test("details: saved answer (by the LLM's label or the same label), profile value, in template, unknown → [FILL IN]", () => {
  const answers = [{ label: "Current CTC", value: "9 LPA" }, { label: "Notice period", value: "30 days" }];
  const d = detailLines(
    ["CTC", "Notice Period", "Total experience", "Expected CTC", "Name"],
    [
      { asked: "CTC", answer: "Current CTC", value: "12 LPA", in_template: false }, // a saved answer wins over an LLM value
      { asked: "Notice Period", answer: null, value: null, in_template: false }, // same label as a saved answer
      { asked: "Total experience", answer: null, value: "2 years", in_template: false },
      { asked: "Expected CTC", answer: null, value: "[FILL IN]", in_template: false },
      { asked: "Name", answer: null, value: null, in_template: true },
    ],
    answers,
  );
  assert.deepEqual(d.lines, ["**CTC:** 9 LPA", "**Notice Period:** 30 days", "**Total experience:** 2 years", "**Expected CTC:** [FILL IN]"]);
  assert.deepEqual(d.missing, ["Expected CTC"]);
  assert.deepEqual(d.llmValues, ["2 years"]);
  // The LLM forgot details entirely: everything without a saved answer is [FILL IN].
  assert.deepEqual(detailLines(["Current CTC", "Location"], [], answers).lines, ["**Current CTC:** 9 LPA", "**Location:** [FILL IN]"]);
});

test("{{details}} goes after {{highlights}} when the template doesn't place it", () => {
  assert.equal(withDetailsSlot("a\n{{highlights}}\nb"), "a\n{{highlights}}\n\n{{details}}\nb");
  assert.equal(withDetailsSlot("x {{details}} y"), "x {{details}} y");
  assert.equal(withDetailsSlot("hi\n{{resume_link}}"), "hi\n{{details}}\n\n{{resume_link}}");
});

test("draft prompt: good to have, instructions, subject format, resumes and only the LABELS of saved answers", () => {
  const p = buildDraftPrompt({
    profile: "p",
    template: "t",
    role: { title: "MERN Developer", company: null, exp_min: 2, exp_max: 4, location: null, work_mode: null, tech_stack: ["React"], nice_to_have: ["LLM"], summary: null },
    apply: { instructions: "Mail jobs@acme.example", subject_format: "MERN - <Name>", details_requested: ["Current CTC"] },
    resumes: [{ name: "Full stack", match: ["mern"] }, { name: "Full stack AI", match: ["llm"] }],
    answerLabels: ["Current CTC"],
  });
  assert.match(p, /Good to have: LLM/);
  assert.match(p, /Instructions: Mail \[EMAIL1?\]/); // masked
  assert.match(p, /Subject format: MERN - <Name>/);
  assert.match(p, /- Full stack AI: llm/);
  assert.match(p, /Saved answers the candidate has \(only the labels; the app fills in the values\): Current CTC/);
  assert.match(p, /"resume": "…", "subject": "…", "details": \[/);
  // A post without instructions or good to have keeps the short prompt.
  const plain = buildDraftPrompt({ profile: "p", template: "t", role: { title: "Dev", company: null, exp_min: null, exp_max: null, location: null, work_mode: null, tech_stack: [], summary: null } });
  assert.ok(!/How the post asks|Good to have|"resume"/.test(plain));
  // Old-style replies (intro + highlights only) still parse.
  assert.deepEqual(DraftSchema.parse({ intro: "x".repeat(30), highlights: "y".repeat(30) }).details, undefined);
  assert.deepEqual(DraftSchema.parse({ intro: "x".repeat(30), highlights: "y".repeat(30), details: [{ asked: "CTC" }, 5], resume: "null" }).details, [
    { asked: "CTC", answer: null, value: null, in_template: false },
  ]);
});

// ---------- end to end: extraction → draft → Needs details → approve ----------

const extractReply: Record<string, unknown> = {
  "[T:mern-ai]": {
    is_job_post: true, company: "Acme",
    apply: { instructions: "Email your CV to [EMAIL1]. Attach the resume as a PDF.", subject_format: "Application - MERN Developer - <Your Name> - <Experience>", details_requested: ["Current CTC", "Expected CTC", "Notice period"] },
    roles: [{ title: "Full Stack Developer (MERN)", exp_min: 2, exp_max: 5, location: "Noida", tech_stack: ["React", "Node.js", "MongoDB"], nice_to_have: ["LLM", "RAG"] }],
  },
  "[T:named]": { is_job_post: true, roles: [{ title: "Backend Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js"] }] },
  "[T:plain]": { is_job_post: true, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["React", "Node.js"] }] },
};
const draftPrompts: string[] = [];
let extractCalls = 0;
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ system, prompt }) {
    if (system === DRAFT_SYSTEM_PROMPT) {
      draftPrompts.push(prompt);
      const asked = prompt.includes("Details to include");
      const invents = prompt.includes("Role: Backend Developer"); // a model that makes up a name instead of [MY_NAME]
      return JSON.stringify({
        intro: invents
          ? "I'm Shaurya Sharma, a backend developer building Node.js and React applications with PostgreSQL."
          : "I'm [MY_NAME], a full stack developer building Node.js and React applications with PostgreSQL.",
        highlights: "In my current role, I've built Node.js and React apps, and I've also added LLM features to them.",
        resume: asked ? "full stack ai" : undefined, // case doesn't matter
        subject: asked ? "Application - MERN Developer - [MY_NAME] - 2 years" : undefined,
        details: asked
          ? [{ asked: "Current CTC", answer: "Current CTC" }, { asked: "Expected CTC", answer: null, value: null }, { asked: "Notice period", answer: "Notice period" }]
          : undefined,
        post_notes: asked ? ["The post asks for the resume as a PDF attachment; the email has a link."] : undefined,
      });
    }
    if (system === SYSTEM_PROMPT) {
      extractCalls++;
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

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestPosts([
    { key: "ck:mern-ai-000000000001", author: "HR One", text: "[T:mern-ai] We're hiring a Full Stack Developer (MERN), Noida, 2-5 yrs. Good to have: LLM, RAG. Email jobs@acme.example with subject Application - MERN Developer - <Your Name> - <Experience>. Share current CTC, expected CTC, notice period." },
    { key: "ck:plain-0000000000002", author: "HR Two", text: "[T:plain] We're hiring a Full Stack Developer, Noida, 2-4 yrs. Mail hr@other.example" },
  ]);
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:([\w-]+)\]/.exec(r.text)![1]] = r.id;
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  await processAcceptDraft({ startProcessing, runState }, db, 100);
});
after(() => {
  close();
  cleanup();
});

test("a post with good-to-have AI, a subject format and requested details → AI resume, its subject, details, Needs details tab", async () => {
  assert.equal(draftPrompts.length, 2);
  const prompt = draftPrompts.find((p) => p.includes("Details to include"))!;
  assert.match(prompt, /Good to have: LLM, RAG/);
  assert.ok(!prompt.includes("9 LPA") && !prompt.includes("jobs@acme.example")); // saved values and emails never reach the LLM

  const needs = (await call("GET", "/api/drafts?status=needs_details")).body;
  assert.deepEqual([needs.counts.needs_details, needs.counts.drafted], [1, 1]);
  const d = needs.drafts[0];
  assert.equal(d.post_id, ids["mern-ai"]);
  assert.equal(d.resume, "Full stack AI");
  assert.match(d.body, /AI456/);
  assert.equal(d.subject, "Application - MERN Developer - Test Candidate - 2 years");
  assert.match(d.body, /LLM features to them\.\n\n\*\*Current CTC:\*\* 9 LPA\n\*\*Expected CTC:\*\* \[FILL IN\]\n\*\*Notice period:\*\* 30 days\n\nResume:/);
  assert.match(d.warnings[0], /The post asks for Expected CTC: replace each \[FILL IN\]/);
  assert.ok(d.warnings.some((w: string) => /^The post says: .*PDF attachment/.test(w)));
  assert.deepEqual(d.job.nice_to_have, ["LLM", "RAG"]);
  assert.equal(d.apply.instructions, "Email your CV to jobs@acme.example. Attach the resume as a PDF."); // unmasked for you
  assert.deepEqual(d.apply.details_requested, ["Current CTC", "Expected CTC", "Notice period"]);

  // To review has only the other one; it has no details block and the template subject.
  const review = (await call("GET", "/api/drafts?status=drafted")).body.drafts;
  assert.deepEqual(review.map((x: any) => x.post_id), [ids.plain]);
  assert.equal(review[0].subject, "Application for Full Stack Developer | Test Candidate");
  assert.equal(review[0].apply, null);
  assert.ok(!review[0].body.includes("**"));

  // Can't approve with a [FILL IN]; after filling it in, it moves to To review and can be approved.
  const blocked = await call("POST", `/api/drafts/${d.id}/approve`);
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /Replace every \[FILL IN\]/);
  await call("PUT", `/api/drafts/${d.id}`, { body: d.body.replace("[FILL IN]", "12 LPA") });
  const after = (await call("GET", "/api/drafts?status=drafted")).body;
  assert.deepEqual([after.counts.needs_details, after.counts.drafted], [0, 2]);
  assert.equal((await call("POST", `/api/drafts/${d.id}/approve`)).body.draft.status, "approved");
});

test("regenerate keeps a resume you picked by hand, else takes the LLM's pick", async () => {
  const plain = (await call("GET", "/api/drafts?status=drafted")).body.drafts.find((x: any) => x.post_id === ids.plain);
  assert.equal(plain.resume, "Full stack");
  await call("PUT", `/api/drafts/${plain.id}`, { resume: "Full stack AI" }); // by hand
  const r = (await call("POST", `/api/drafts/${plain.id}/regenerate`, {})).body.draft;
  assert.equal(r.resume, "Full stack AI");
});

test("an invented name in the LLM text is replaced with yours, with a warning", async () => {
  // Pure helper: names after "I'm" / "I am" / "My name is" that aren't yours; roles and your own name are left alone.
  const f = (t: string) => fixInventedName(t, "Test Candidate");
  assert.deepEqual(f("I'm Shaurya Sharma, a Full Stack Software Engineer"), { text: "I'm [MY_NAME], a Full Stack Software Engineer", replaced: ["Shaurya Sharma"] });
  assert.deepEqual(f("I am Priya Verma and I code. Priya Verma ships."), { text: "I am [MY_NAME] and I code. [MY_NAME] ships.", replaced: ["Priya Verma"] });
  for (const ok of ["I'm [MY_NAME], a dev", "I'm Test Candidate, a dev", "I'm Test, a dev", "I'm Full Stack Developer, building apps", "I'm a Backend Engineer", "I'm excited to apply"]) {
    assert.deepEqual(f(ok).replaced, [], ok);
  }

  // End to end: the fake model writes "I'm Shaurya Sharma" for this post.
  ingestPosts([{ key: "ck:named-000000000003", author: "HR Three", text: "[T:named] We're hiring a Backend Developer, Noida, 2-4 yrs. Mail hr@named.example" }]);
  await processAcceptDraft({ startProcessing, runState }, db, 100);
  const d = (await call("GET", "/api/drafts?status=drafted")).body.drafts.find((x: any) => x.role_title === "Backend Developer");
  assert.match(d.body, /^Hi,\n\nI'm Test Candidate, a backend developer/);
  assert.ok(!d.body.includes("Shaurya"));
  assert.match(d.warnings[0], /The LLM wrote the name "Shaurya Sharma" instead of yours; it was replaced with Test Candidate/);
});

test("a post extracted before 023: Regenerate re-reads it first, so the draft follows its instructions", async () => {
  // Make the MERN + AI post look like it was extracted by the old code (no good to have, no instructions).
  const id = ids["mern-ai"];
  const d = (await call("GET", "/api/drafts?status=all")).body.drafts.find((x: any) => x.post_id === id);
  await call("POST", `/api/drafts/${d.id}/reopen`);
  db.prepare("UPDATE jobs SET extract_version = 2, apply_info = NULL, roles = json_remove(roles, '$[0].nice_to_have') WHERE post_id = ?").run(id);
  db.prepare("UPDATE drafts SET resume = 'Full stack', parts = '{}' WHERE id = ?").run(d.id);
  const stale = (await call("GET", `/api/drafts/${d.id}`)).body.draft;
  assert.deepEqual([stale.job.stale, stale.apply, stale.job.nice_to_have], [true, null, []]);

  const before = extractCalls;
  const r = await call("POST", `/api/drafts/${d.id}/regenerate`, {});
  assert.equal(r.status, 200);
  assert.equal(extractCalls, before + 1); // re-read once
  const g = r.body.draft;
  assert.equal(g.job.stale, false);
  assert.deepEqual(g.job.nice_to_have, ["LLM", "RAG"]);
  assert.equal(g.resume, "Full stack AI");
  assert.equal(g.subject, "Application - MERN Developer - Test Candidate - 2 years");
  assert.match(g.body, /\*\*Expected CTC:\*\* \[FILL IN\]/);
  const events = (await call("GET", `/api/posts/${id}`)).body.events.map((e: any) => e.type);
  assert.ok(events.includes("reextract_for_draft"));

  // Fresh now: the next Regenerate doesn't re-read it.
  await call("POST", `/api/drafts/${d.id}/regenerate`, {});
  assert.equal(extractCalls, before + 1);
});

test("good to have → the resume whose name covers the role and the good-to-have skills (same every time)", () => {
  const R = (name: string, match: string[]) => ({ name, link: "https://x", match, relevant_experience: null, stack: null });
  // Shaped like a real email.yaml: the AI resume's words are all AI terms; its NAME says it's full stack too.
  const resumes = [
    R("Full stack AI", ["ai engineer", "ai", "genai", "llm", "rag", "langchain"]),
    R("Full stack", ["full stack", "mern", "react", "javascript", "mongodb"]),
    R("Backend + AI", ["backend", "node", "express", "api", "python"]),
  ];
  const mern = { title: "Full Stack Developer (MERN)", tech_stack: ["MongoDB", "Express.js", "React.js", "Node.js"] };
  assert.equal(pickCombinedResume(resumes, { ...mern, nice_to_have: ["AI", "LLM", "Microservices", "AWS"] })?.name, "Full stack AI");
  assert.equal(pickCombinedResume(resumes, { ...mern, nice_to_have: [] }), undefined); // no good to have → LLM / match words decide
  assert.equal(pickCombinedResume(resumes, { ...mern, nice_to_have: ["Docker"] }), undefined); // no resume covers it
  assert.equal(pickCombinedResume(resumes, { title: "Backend Developer", tech_stack: ["Node.js"], nice_to_have: ["LLM"] })?.name, "Backend + AI");
});

test("good-to-have skills the profile has must get a sentence in the email", () => {
  const md = "## Skills\n- Node.js, React, TypeScript\n## Projects\n- RAG assistant over company docs";
  assert.deepEqual(niceInProfile(["AI/LLM", "Microservices", "TypeScript", "Kafka"], md), ["AI/LLM", "TypeScript"]);
  const role = { title: "MERN Developer", company: null, exp_min: 2, exp_max: 4, location: null, work_mode: null, tech_stack: ["React"], nice_to_have: ["AI/LLM"], summary: null };
  assert.match(buildDraftPrompt({ profile: "p", template: "t", role, niceInProfile: ["AI/LLM"] }), /you MUST add one sentence .*\(AI\/LLM\)/);
  assert.ok(!/MUST add one sentence/.test(buildDraftPrompt({ profile: "p", template: "t", role, niceInProfile: [] })));
});

test("024: emailed posts leave Matched / Phone for ✉ Emailed; applied ones leave Apply manually for ✓ Applied", async () => {
  const tab = async (s: string) => (await call("GET", `/api/posts?status=${s}`)).body;
  const plain = ids.plain;
  const draft = db.prepare("SELECT id FROM drafts WHERE post_id = ? AND kind = 'email'").get(plain) as { id: number };
  assert.ok((await tab("accepted")).posts.some((p: any) => p.id === plain)); // 025: accepted, email in Drafts

  // Sent → Emailed (a test send or a failed draft would leave it in Accepted).
  db.prepare("UPDATE drafts SET status = 'test_sent' WHERE id = ?").run(draft.id);
  assert.ok((await tab("accepted")).posts.some((p: any) => p.id === plain));
  db.prepare("UPDATE drafts SET status = 'sent', sent_at = ? WHERE id = ?").run(Date.now(), draft.id);
  const m = await tab("accepted");
  assert.ok(!m.posts.some((p: any) => p.id === plain));
  const e = await tab("emailed");
  assert.ok(e.posts.some((p: any) => p.id === plain));
  assert.equal(m.counts.emailed, e.total);
  assert.equal(m.counts.accepted, m.total);

  // Applied note → Applied.
  db.prepare("UPDATE posts SET status = 'no_email' WHERE id = ?").run(plain);
  db.prepare("DELETE FROM drafts WHERE post_id = ?").run(plain);
  db.prepare("INSERT INTO notes (post_id, body, created_at, updated_at, applied_at) VALUES (?, 'n', 1, 1, NULL)").run(plain);
  assert.ok((await tab("no_email")).posts.some((p: any) => p.id === plain));
  db.prepare("UPDATE notes SET applied_at = ? WHERE post_id = ?").run(Date.now(), plain);
  assert.ok(!(await tab("no_email")).posts.some((p: any) => p.id === plain));
  const a = await tab("applied");
  assert.deepEqual([a.posts.map((p: any) => p.id), a.counts.applied], [[plain], 1]);
});
