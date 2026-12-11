// 038 + 039: the Claude runner (a fake `claude` program), the Prepare queue and its limits, the claim check, the
// one-page PDF, and emails that attach it. Dummy data only; nothing real is called or sent.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, processAcceptDraft, profileDir, sandbox, writeProfile, useFakeModel } from "./helpers.ts";

const PROFILE = DUMMY_PROFILE.replace("## Summary", "## Contact\n- Email: test.candidate@example.com\n- Phone: +91 90000 00000\n\n## Summary");
const LINK = "https://drive.google.com/file/d/FULLSTACK123/view";
const EMAIL_YAML = `
resumes:
  - name: Full stack
    link: ${LINK}
    match: [full stack, react, node]
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  {{intro}}

  {{highlights}}

  Resume: {{resume_link}}
  {{resume_attached}}

  {{signature}}
followup:
  after_working_days: 1
  body: |
    Hi {{hr_name}}, following up on {{role}}.
    Resume: {{resume_link}}
    {{resume_attached}}
    {{signature}}
`;
const resumeYaml = (checked: boolean) => `
checked: ${checked}
name: Test Candidate
contact: { phone: "+91 90000 00000", email: test.candidate@example.com, linkedin: "https://www.linkedin.com/in/test-candidate" }
skills:
  - { id: backend, label: Backend, items: [Node.js, Express.js, Redis] }
  - { id: frontend, label: Frontend, items: [React.js] }
experience:
  - id: co
    title: Software Engineer
    company: Example Co
    dates: 2024 – Present
    projects:
      - id: shop
        name: Shop
        tech: [Node.js, PostgreSQL]
        bullets:
          - { id: built, text: "Built the shop with Node.js and React.js, used by 3 teams." }
          - { id: cache, text: "Added Redis caching to reports." }
          - { id: extra, text: "Wrote REST APIs." }
variants:
  - id: full-stack
    name: Full stack
    summary: "Full stack developer with 2 years of experience in Node.js and React.js."
    skills: [backend, frontend]
    bullets: { shop: [built, cache] }
`;

// A stand-in for the `claude` command: what it does is set per test; it records what it was given.
const fakeBin = path.join(sandbox, "claude");
const modeFile = path.join(sandbox, "claude.mode");
const seenFile = path.join(sandbox, "claude.seen");
const good = {
  summary: "Full stack developer with 2 years of experience building Node.js services.",
  skills_order: ["frontend", "backend"],
  sections: [{ id: "shop", bullets: [{ id: "cache", text: "Added Redis caching to make reports faster." }, { id: "built", text: null }] }],
  changes: ["Led with caching."],
  gaps: ["Kafka"],
};
writeFileSync(
  fakeBin,
  `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  fs.writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ args: process.argv.slice(2), input, apiKey: process.env.ANTHROPIC_API_KEY ?? null, cc: process.env.CLAUDECODE ?? null }));
  // 045: drafts go to Claude too; they always get a fixed answer (the mode is for resumes).
  const system = process.argv[process.argv.indexOf("--system-prompt") + 1] || "";
  if (system.startsWith("You write two short parts")) {
    console.log(JSON.stringify({ is_error: false, result: JSON.stringify({ intro: "I'm [MY_NAME], a Node.js developer.", highlights: "I build Node.js and React apps." }), modelUsage: { "fake-claude": {} } }));
    return;
  }
  const mode = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8");
  if (mode === "hang") return setTimeout(() => {}, 60000);
  if (mode === "limit") { console.log(JSON.stringify({ is_error: true, result: "Claude AI usage limit reached" })); process.exit(1); }
  const reply = mode === "garbage" ? "sorry, no" : mode;
  console.log(JSON.stringify({ is_error: false, result: reply, modelUsage: { "fake-claude": {} } }));
});
`,
);
chmodSync(fakeBin, 0o755);
const claudeSays = (mode: string | object) => writeFileSync(modeFile, typeof mode === "string" ? mode : JSON.stringify(mode));
process.env.CLAUDE_BIN = fakeBin;
process.env.ANTHROPIC_API_KEY = "sk-must-not-be-passed-on";
process.env.CLAUDECODE = "1";
process.env.GMAIL_USER = "test.candidate@example.com";
process.env.GMAIL_APP_PASSWORD = "x";

writeProfile({ ...DUMMY_PREFS, send: { dry_run: false, gap_seconds: [10, 10], days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hours: ["00:00", "23:59"] } });
writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);
const yamlFile = path.join(profileDir, "resume.yaml");

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT } = await import("../src/prepare/draft-prompt.ts");
const { createDraft } = await import("../src/prepare/drafts.ts");
const { drainPrepare, resetPrepareForTest } = await import("../src/prepare/prepare.ts");
const { enqueue, queueRow, resumeFile, tailoredRow } = await import("../src/prepare/resume/store.ts");
const { RESUME_SYSTEM_PROMPT, applyChoices, baseChoices, checkClaims, ChoicesSchema } = await import("../src/prepare/resume/tailor.ts");
const { loadResumeSource, resumeContentStatus, tailoringOn } = await import("../src/prepare/resume/source.ts");
const { chromePath, pageCount, renderOnePage, setPrinterForTest } = await import("../src/prepare/resume/render.ts");
const { setTransportForTest } = await import("../src/send/mailer.ts");
const { tick, resetSenderForTest } = await import("../src/send/sender.ts");
const { createDueFollowups } = await import("../src/send/followups.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;
type OutMail = import("../src/send/mailer.ts").OutMail;

const fakePdf = (pages: number) => Buffer.from(`%PDF-1.4\n${"<< /Type /Page >>\n".repeat(pages)}<< /Type /Pages >>\n%%EOF`);
const printed: string[] = [];
const onePage = async (html: string) => (printed.push(html), fakePdf(1));

const sent: OutMail[] = [];
setTransportForTest({ async send(m) { sent.push(m); return { messageId: `<r-${sent.length}@x>` }; } });

let geminiResumeCalls = 0;
const fakeLlm: Provider = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }) {
    if (system === DRAFT_SYSTEM_PROMPT) return JSON.stringify({ intro: "I'm [MY_NAME], a Node.js developer.", highlights: "I build Node.js and React apps." });
    if (system === RESUME_SYSTEM_PROMPT) {
      geminiResumeCalls++;
      return JSON.stringify(good);
    }
    const tag = /\[T:(\w+)\]/.exec(prompt)![1];
    return JSON.stringify({ is_job_post: true, company: `Co ${tag}`, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React", "Kafka"], email_refs: [] }] });
  },
};

let base = "";
let close: () => void;
const ids: Record<string, number> = {};
async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const draftOf = (post: number) => db.prepare("SELECT * FROM drafts WHERE post_id = ? AND kind = 'email'").get(post) as Record<string, any>;
const events = (post: number, type: string) => db.prepare("SELECT data FROM events WHERE post_id = ? AND type = ?").all(post, type).map((r: any) => JSON.parse(r.data));

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm, { claude: false });
  setPrinterForTest(onePage);
  claudeSays(good);
  ingestPosts(["old", "a", "b", "c", "d", "n"].map((t, i) => ({
    key: `ck:resume-${t}-0000000000${i}`, author: "Someone",
    text: `[T:${t}] We're hiring a Full Stack Developer, Noida, 2-4 yrs. ${t === "n" ? "Apply at https://jobs.example/1" : `Send CV to hr@${t}.example or call 98765 43210`}`,
  })));
  startProcessing(500);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:(\w+)\]/.exec(r.text)![1]] = r.id;
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  setPrinterForTest(null);
  cleanup();
});

test("until resume.yaml says checked: true, drafts keep linking the resume and nothing is queued", async () => {
  assert.equal(tailoringOn(), false);
  writeFileSync(yamlFile, resumeYaml(false));
  assert.equal(tailoringOn(), false);
  const d = await createDraft(ids.old);
  assert.equal(d.resume_mode, "link");
  assert.match(d.body, new RegExp(LINK));
  assert.ok(!d.body.includes("attached my resume")); // no PDF → no "attached" line
  assert.equal(queueRow(ids.old, 0), undefined);
  assert.equal((await call("POST", `/api/resumes/${ids.old}/0/tailor`)).status, 409);
});

test("resume.yaml validation: unknown ids and bad fields are refused", () => {
  assert.equal(resumeContentStatus(resumeYaml(true)).state, "ok");
  assert.match(resumeContentStatus(resumeYaml(true).replace("[built, cache]", "[built, nope]")).reason!, /no bullet "nope"/);
  assert.match(resumeContentStatus(resumeYaml(true).replace("https://www.linkedin", "http://www.linkedin")).reason!, /https/);
  assert.equal(resumeContentStatus("a: [").state, "invalid");
});

test("claim check: invented skills, numbers and employers are flagged; honest rewording isn't", () => {
  writeFileSync(yamlFile, resumeYaml(true));
  const s = loadResumeSource();
  const v = s.variants[0];
  const run = (summary: string, text: string | null) => {
    const c = ChoicesSchema.parse({ summary, sections: [{ id: "shop", bullets: [{ id: "built", text }] }] });
    return checkClaims(s, v, applyChoices(s, v, c).doc, { tech_stack: ["Node.js", "Kafka"], nice_to_have: [] }).join(" | ");
  };
  assert.equal(run("Developer with 2 years of Node.js and React experience.", "Developed the shop in React.js and Node.js for 3 teams."), "");
  assert.match(run("Developer with 5 years of experience.", null), /Summary: number\(s\) 5/);
  assert.match(run(v.summary, "Built the shop with Node.js and kafka."), /kafka/);
  assert.match(run(v.summary, "Built the shop at Globex with Node.js."), /Globex/);
  assert.match(run(v.summary, "Built the shop for 40 teams."), /40/);
  assert.match(run(v.summary, "Used by 2 teams."), /2/); // 2 is in the file, but not in this bullet
  const unknown = applyChoices(s, v, ChoicesSchema.parse({ summary: "", sections: [{ id: "shop", bullets: [{ id: "made-up", text: "x" }] }] }));
  assert.match(unknown.warnings.join(), /unknown bullet/);
  assert.deepEqual(unknown.doc.bullets.shop.map((b) => b.id), ["built", "cache"]); // falls back to the variant's
});

test("one page: spacing first, then the lowest-ranked bullets are left out", async () => {
  const s = loadResumeSource();
  const doc = applyChoices(s, s.variants[0], baseChoices(s, s.variants[0])).doc;
  setPrinterForTest(async (html) => fakePdf(html.includes("Redis caching to reports") ? 2 : 1));
  const r = await renderOnePage(s, doc);
  assert.deepEqual([r.pages, r.dropped], [1, ["cache"]]);
  setPrinterForTest(onePage);
});

test("a real Chrome prints a one-page PDF with working links", { skip: !chromePath() }, async () => {
  setPrinterForTest(null);
  const s = loadResumeSource();
  const r = await renderOnePage(s, applyChoices(s, s.variants[0], baseChoices(s, s.variants[0])).doc);
  assert.equal(pageCount(r.pdf), 1);
  assert.match(r.pdf.toString("latin1"), /linkedin\.com\/in\/test-candidate/);
  setPrinterForTest(onePage);
});

test("new draft: no link, waits under Needs details; Claude tailors it; nothing private is sent to Claude", async () => {
  const d = await createDraft(ids.a);
  assert.equal(d.resume_mode, "attach");
  assert.ok(!d.body.includes(LINK) && !d.body.includes("Resume:"));
  assert.match(d.body, /I've attached my resume\./); // {{resume_attached}}
  assert.equal(queueRow(ids.a, 0)!.state, "queued");
  let list = (await call("GET", "/api/drafts?status=needs_details")).body;
  assert.ok(list.drafts.some((x: any) => x.id === d.id));
  assert.match((await call("POST", `/api/drafts/${d.id}/approve`)).body.error, /still being prepared/);

  await drainPrepare();
  const r = tailoredRow(ids.a, 0)!;
  assert.deepEqual([r.status, r.provider, r.model], ["ready", "claude", "fake-claude"]);
  assert.ok(existsSync(resumeFile(r.pdf_path)));
  assert.equal(path.basename(r.pdf_path), "Test_Candidate_Resume.pdf");
  assert.equal(events(ids.a, "claude_run")[0].ok, true);
  const html = printed.at(-1)!;
  assert.ok(html.indexOf("make reports faster") < html.indexOf("used by 3 teams")); // the chosen order
  assert.ok(html.indexOf("Frontend:") < html.indexOf("Backend:"));

  const seen = JSON.parse(readFileSync(seenFile, "utf8"));
  assert.deepEqual([seen.apiKey, seen.cc], [null, null]);
  assert.equal(seen.args[seen.args.indexOf("--tools") + 1], ""); // no tools
  for (const bad of ["Test Candidate", "test.candidate@example.com", "90000", "98765", "hr@a.example", "linkedin.com"]) assert.ok(!seen.input.includes(bad), bad);

  list = (await call("GET", "/api/drafts?status=drafted")).body;
  const card = list.drafts.find((x: any) => x.id === d.id);
  assert.deepEqual(card.tailored.resume.gaps, ["Kafka"]);
  assert.equal(list.linking, 1); // "old" still links
});

test("approve freezes the PDF; the sender attaches it; the follow-up repeats it", async () => {
  const d = draftOf(ids.a);
  assert.equal((await call("POST", `/api/drafts/${d.id}/approve`)).status, 200);
  const frozen = JSON.parse(draftOf(ids.a).attachments)[0];
  await call("POST", `/api/resumes/${ids.a}/0/base`); // a newer resume doesn't change the approved email
  assert.notEqual(tailoredRow(ids.a, 0)!.pdf_path, frozen.path);

  resetSenderForTest();
  const now = Date.now() - 5 * 86_400_000;
  assert.equal(await tick(now), "sent");
  assert.deepEqual(sent.at(-1)!.attachments, [{ filename: "Test_Candidate_Resume.pdf", path: resumeFile(frozen.path), contentType: "application/pdf" }]);
  assert.ok(!sent.at(-1)!.text.includes("drive.google.com"));

  assert.equal(createDueFollowups(), 1);
  const f = db.prepare("SELECT * FROM drafts WHERE kind = 'followup'").get() as Record<string, any>;
  assert.equal(f.resume_mode, "attach");
  assert.ok(!f.body.includes("drive.google.com"));
  assert.match(f.body, /I've attached my resume\./);
  assert.equal((await call("POST", `/api/drafts/${f.id}/approve`)).status, 200);
  assert.equal(JSON.parse(draftOf(ids.a).attachments)[0].path, frozen.path);
  db.prepare("UPDATE drafts SET status = 'rejected' WHERE id = ?").run(f.id);
});

test("a missing file means the email fails instead of going out without a resume", async () => {
  const d = await createDraft(ids.b);
  await drainPrepare();
  await call("POST", `/api/drafts/${d.id}/approve`);
  rmSync(resumeFile(JSON.parse(draftOf(ids.b).attachments)[0].path));
  resetSenderForTest();
  const before = sent.length;
  assert.equal(await tick(Date.now()), "failed: attachment");
  assert.equal(sent.length, before);
  assert.match(draftOf(ids.b).error, /Not sent/);
});

test("an older draft in To review switches from the link to the PDF only when you ask", async () => {
  assert.equal(draftOf(ids.old).resume_mode, "link");
  assert.equal((await call("POST", "/api/drafts/attach-all")).body.switched, 1);
  assert.ok(!draftOf(ids.old).body.includes(LINK));
  assert.equal(draftOf(ids.old).body.match(/I've attached my resume\./g)?.length, 1); // the link line becomes the sentence
  await drainPrepare();
  assert.equal(tailoredRow(ids.old, 0)!.status, "ready");
});

test("flagged claims wait for you: Use it anyway, or your own edit", async () => {
  claudeSays({ ...good, summary: "Kafka expert with 9 years." });
  const d = await createDraft(ids.c);
  await drainPrepare();
  assert.equal(tailoredRow(ids.c, 0)!.status, "needs_review");
  assert.match((await call("POST", `/api/drafts/${d.id}/approve`)).body.error, /Check the resume's warnings/);
  assert.equal((await call("POST", `/api/resumes/${ids.c}/0/accept`)).body.resume.status, "ready");
  const edited = await call("PUT", `/api/resumes/${ids.c}/0`, { summary: "My own words.", sections: [{ id: "shop", bullets: [{ id: "extra", text: null }] }] });
  assert.deepEqual([edited.body.resume.status, edited.body.resume.provider], ["ready", "you"]);
  assert.match(printed.at(-1)!, /My own words\./);
  claudeSays(good);
});

test("045: a garbled or slow reply fails the resume (no Gemini fallback); a usage limit pauses Claude and the job waits", async () => {
  resetPrepareForTest();
  const n = geminiResumeCalls;
  claudeSays("garbage");
  enqueue(ids.c, 0, "shorter");
  await drainPrepare();
  assert.equal(queueRow(ids.c, 0)!.state, "failed");
  assert.equal(events(ids.c, "claude_run").at(-1).kind, "bad_reply");

  process.env.CLAUDE_TIMEOUT_MS = "300";
  claudeSays("hang");
  enqueue(ids.c, 0);
  await drainPrepare();
  assert.equal(queueRow(ids.c, 0)!.state, "failed");
  assert.equal(events(ids.c, "claude_run").at(-1).kind, "timeout");
  delete process.env.CLAUDE_TIMEOUT_MS;

  claudeSays("limit");
  enqueue(ids.c, 0);
  await drainPrepare();
  assert.equal(events(ids.c, "claude_run").at(-1).kind, "usage_limit");
  assert.equal(queueRow(ids.c, 0)!.state, "queued", "waits instead of failing");
  assert.match(queueRow(ids.c, 0)!.error ?? "", /paused until/);
  const runs = events(ids.c, "claude_run").length;
  claudeSays(good);
  await drainPrepare();
  assert.equal(events(ids.c, "claude_run").length, runs); // paused: not even tried
  assert.equal(queueRow(ids.c, 0)!.state, "queued");
  assert.equal(geminiResumeCalls, n, "nothing goes to Gemini");

  resetPrepareForTest(); // the pause is over
  await drainPrepare();
  assert.equal(tailoredRow(ids.c, 0)!.provider, "claude");
});

test("045: no claude command, or the daily limit: the resume waits queued; nothing goes to Gemini", async () => {
  resetPrepareForTest();
  process.env.CLAUDE_BIN = path.join(sandbox, "nowhere");
  const n = geminiResumeCalls;
  enqueue(ids.c, 0);
  await drainPrepare();
  assert.equal(queueRow(ids.c, 0)!.state, "queued");
  assert.equal(events(ids.c, "claude_unavailable").length, 1);
  process.env.CLAUDE_BIN = fakeBin;
  resetPrepareForTest();
  process.env.CLAUDE_DAILY_RUNS = "1";
  rmSync(seenFile, { force: true });
  await drainPrepare();
  assert.ok(!existsSync(seenFile), "the daily limit stops it before the command runs");
  assert.equal(queueRow(ids.c, 0)!.state, "queued");
  assert.equal(geminiResumeCalls, n);
  delete process.env.CLAUDE_DAILY_RUNS;
  await drainPrepare();
  assert.equal(queueRow(ids.c, 0)!.state, "done");
});

test("apply-by-hand job: accepting queues the resume; a snippet waits for the full description", async () => {
  db.prepare("UPDATE posts SET source = 'naukri', parse_quality = 'truncated' WHERE id = ?").run(ids.n);
  await call("POST", `/api/posts/${ids.n}/decision`, { decision: "accepted" });
  await drainPrepare();
  assert.equal(queueRow(ids.n, 0)!.state, "waiting_jd");
  assert.equal(tailoredRow(ids.n, 0), undefined);
  db.prepare("UPDATE posts SET parse_quality = 'ok' WHERE id = ?").run(ids.n); // you opened its page
  await drainPrepare();
  assert.equal(queueRow(ids.n, 0)!.state, "done");
  const pdf = await fetch(`${base}/api/resumes/${ids.n}/0/pdf?download=1`);
  assert.match(pdf.headers.get("content-disposition")!, /attachment; filename="Test_Candidate_Resume\.pdf"/);
});

test("rejecting a post drops its queued resume; status and settings answer", async () => {
  await createDraft(ids.d);
  await call("POST", `/api/posts/${ids.d}/decision`, { decision: "rejected" });
  assert.equal(queueRow(ids.d, 0), undefined);
  const s = (await call("GET", "/api/resumes/status")).body;
  assert.deepEqual([s.file.state, s.file.checked, s.claude.version, s.variants[0].id], ["ok", true, "9.9.9 (fake)", "full-stack"]);
  assert.equal((await call("GET", "/api/settings/files/resume")).body.check.state, "ok");
  assert.equal((await call("PUT", "/api/settings/files/resume", { content: "checked: yes please" })).status, 400);
});
