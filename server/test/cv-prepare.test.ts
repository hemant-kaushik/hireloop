// 050 step 3: ticks (which documents a job attaches) and the English CV in the Prepare worker.
// Claude and the PDF printer are faked; the example cv.yaml / resume_ja.yaml are the test data (no real person).
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, cleanup, profileDir, writeProfile, useFakeModel } from "./helpers.ts";

const EMAIL_YAML = `
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FULLSTACK123/view
    match: [full stack, react, node]
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  {{intro}}

  {{resume_attached}}

  {{signature}}
`;
const RESUME_YAML = `
checked: true
name: Test Candidate
contact: { phone: "+91 90000 00000", email: test.candidate@example.com }
skills:
  - { id: backend, label: Backend, items: [Node.js, Express.js] }
experience:
  - id: co
    title: Software Engineer
    company: Example Co
    dates: 2024 – Present
    projects:
      - id: shop
        name: Shop
        bullets:
          - { id: built, text: "Built the shop with Node.js, used by 3 teams." }
variants:
  - id: full-stack
    name: Full stack
    summary: "Full stack developer with 2 years of experience in Node.js."
    skills: [backend]
    bullets: { shop: [built] }
`;
const EXAMPLE_CV = readFileSync(path.join(import.meta.dirname, "../../profile/cv.example.yaml"), "utf8");
const EXAMPLE_JA = readFileSync(path.join(import.meta.dirname, "../../profile/resume_ja.example.yaml"), "utf8");
const cvFile = path.join(profileDir, "cv.yaml");
const cvYaml = (on: boolean) => (on ? writeFileSync(cvFile, EXAMPLE_CV.replace("checked: false", "checked: true")) : rmSync(cvFile, { force: true }));

process.env.GMAIL_USER = "test.candidate@example.com";
process.env.GMAIL_APP_PASSWORD = "x";
writeProfile({ ...DUMMY_PREFS, send: { dry_run: false, gap_seconds: [10, 10], days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hours: ["00:00", "23:59"] } });
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);
writeFileSync(path.join(profileDir, "resume.yaml"), RESUME_YAML);
writeFileSync(path.join(profileDir, "resume_ja.yaml"), EXAMPLE_JA.replace("checked: false", "checked: true").replace("photo: photo.jpg", ""));
cvYaml(true);

const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT } = await import("../src/prepare/draft-prompt.ts");
const { approveDraft, attachedLineEn, attachedLineJa, createDraft } = await import("../src/prepare/drafts.ts");
const { acceptCv, drainPrepare, useBaseCv } = await import("../src/prepare/prepare.ts");
const store = await import("../src/prepare/resume/store.ts");
const { enqueueCv, queueRow, readyAttachments, resumeFile, setTicks, tailoredCvRow, tailoredJaRows, tailoredRow, tickedKinds } = store;
const { RESUME_SYSTEM_PROMPT } = await import("../src/prepare/resume/tailor.ts");
const { RESUME_JA_SYSTEM_PROMPT } = await import("../src/prepare/resume/ja-tailor.ts");
const { CV_SYSTEM_PROMPT } = await import("../src/prepare/resume/cv-tailor.ts");
const { setPrinterForTest } = await import("../src/prepare/resume/render.ts");
const { db } = await import("../src/db/index.ts");

const fakePdf = (pages: number) => Buffer.from(`%PDF-1.4\n${"<< /Type /Page >>\n".repeat(pages)}<< /Type /Pages >>\n%%EOF`);
const enGood = { summary: "Full stack developer with 2 years of experience in Node.js.", skills_order: ["backend"], sections: [{ id: "shop", bullets: [{ id: "built", text: null }] }], changes: [], gaps: [] };
const cvGood = {
  summary: "Full-stack engineer building web applications with Node.js and React. {{experience}} of experience.",
  highlights: ["Shop: designed and built an online store from scratch, now used by 3 teams."],
  project_order: ["shop"],
  self_pr: [],
  changes: ["Led with Node.js."],
  gaps: ["Kafka"],
};
const jaGood = {
  company_line: "", motivation: "日本で貢献したいと考えております。", pr: "Node.js と React で開発してきました。", pr_highlights: [],
  summary: "フルスタックエンジニアです。", highlights: [], self_pr: [], en: null, changes: [], gaps: [],
};
let cvReply: object = cvGood;
const cvPrompts: string[] = [];

const fake = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }: { system: string; prompt: string }) {
    if (system === DRAFT_SYSTEM_PROMPT) return JSON.stringify({ intro: "I'm [MY_NAME], a Node.js developer.", highlights: "I build Node.js apps." });
    if (system === RESUME_SYSTEM_PROMPT) return JSON.stringify(enGood);
    if (system === RESUME_JA_SYSTEM_PROMPT) return JSON.stringify(jaGood);
    if (system === CV_SYSTEM_PROMPT) return (cvPrompts.push(prompt), JSON.stringify(cvReply));
    const tag = /\[T:(\w+)\]/.exec(prompt)![1];
    return JSON.stringify({ is_job_post: true, company: `Co ${tag}`, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React", "Kafka"], email_refs: [] }] });
  },
};

const ids: Record<string, number> = {};
const runs = (post: number) => db.prepare("SELECT data FROM events WHERE post_id = ? AND type = 'claude_run'").all(post).map((r: any) => JSON.parse(r.data).job);
const draftOf = (post: number) => db.prepare("SELECT * FROM drafts WHERE post_id = ? AND kind = 'email'").get(post) as Record<string, any>;

before(async () => {
  resetGatewayState();
  await useFakeModel(fake as never);
  setPrinterForTest(async (html) => fakePdf(html.includes("<title>CV") ? 3 : 1));
  ingestPosts(["in", "jp", "late", "only", "flag", "base", "line"].map((t, i) => ({
    key: `ck:cv-${t}-000000000${i}`, author: "Someone",
    text: `[T:${t}] We're hiring a Full Stack Developer, Noida, 2-4 yrs. Send CV to hr@${t}.example`,
  })));
  startProcessing(500);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:(\w+)\]/.exec(r.text)![1]] = r.id;
  db.prepare("UPDATE posts SET country = 'india'").run();
  db.prepare("UPDATE posts SET country = 'japan' WHERE id = ?").run(ids.jp);
});
after(() => {
  setPrinterForTest(null);
  cleanup();
});

test("a non-Japan job ticks the English resume and CV by default; both are tailored, the CV in one Claude run", async () => {
  assert.deepEqual(tickedKinds(ids.in, 0), ["resume_en", "cv_en"]);
  await createDraft(ids.in);
  assert.deepEqual([queueRow(ids.in, 0)!.state, queueRow(ids.in, 0)!.cv_state], ["queued", "queued"]);
  assert.deepEqual(JSON.parse((db.prepare("SELECT kinds FROM attach_choice WHERE post_id = ?").get(ids.in) as any).kinds), ["resume_en", "cv_en"]);
  await drainPrepare();
  const cv = tailoredCvRow(ids.in, 0)!;
  assert.deepEqual([cv.status, cv.provider, cv.variant, cv.pages, path.basename(cv.pdf_path)], ["ready", "claude", "cv", 3, "CV_Taro_Yamada.pdf"]);
  assert.ok(existsSync(resumeFile(cv.pdf_path)));
  assert.deepEqual(JSON.parse(cv.gaps), ["Kafka"]);
  assert.deepEqual(runs(ids.in), ["draft", "resume", "cv"]);
  for (const bad of ["Taro Yamada", "you@example.com", "+91-0000000000", "linkedin.com/in/your-handle", "hr@in.example"]) assert.ok(!cvPrompts.at(-1)!.includes(bad), bad);
  assert.deepEqual(readyAttachments(ids.in, 0)!.map((a) => a.filename), ["Test_Candidate_Resume.pdf", "CV_Taro_Yamada.pdf"]);
  approveDraft(draftOf(ids.in).id);
  assert.deepEqual(JSON.parse(draftOf(ids.in).attachments).map((a: any) => a.filename), ["Test_Candidate_Resume.pdf", "CV_Taro_Yamada.pdf"]);
});

test("a Japan job: English resume, 履歴書, 職務経歴書 by default; the CV can't be ticked", async () => {
  assert.deepEqual(tickedKinds(ids.jp, 0), ["rirekisho", "shokumu", "resume_en"]);
  assert.throws(() => setTicks(ids.jp, 0, ["resume_en", "cv_en"]), /A Japan job can't attach cv_en/);
  await createDraft(ids.jp);
  await drainPrepare();
  assert.equal(tailoredCvRow(ids.jp, 0), undefined);
  assert.ok(tailoredJaRows(ids.jp, 0));
  assert.deepEqual(runs(ids.jp), ["draft", "resume", "resume_ja"]);
  assert.deepEqual(readyAttachments(ids.jp, 0)!.map((a) => a.filename), ["履歴書_Taro_Yamada.pdf", "職務経歴書_Taro_Yamada.pdf", "Test_Candidate_Resume.pdf"]);
});

test("cv.yaml not ready when the job is queued: resume only, frozen; ticking the CV later queues just the CV", async () => {
  cvYaml(false);
  await createDraft(ids.late);
  await drainPrepare();
  assert.deepEqual(tickedKinds(ids.late, 0), ["resume_en"]);
  assert.throws(() => setTicks(ids.late, 0, ["resume_en", "cv_en"]), /English CV: the source file isn't ready/);
  cvYaml(true);
  assert.deepEqual(tickedKinds(ids.late, 0), ["resume_en"], "a file finished later doesn't change an old job");
  setTicks(ids.late, 0, ["resume_en", "cv_en"]);
  assert.equal(queueRow(ids.late, 0)!.state, "done", "the resume isn't redone");
  assert.equal(queueRow(ids.late, 0)!.cv_state, "queued");
  await drainPrepare();
  assert.deepEqual(runs(ids.late), ["draft", "resume", "cv"]);
  // Unticking keeps the PDF; ticking again reuses it (no new run).
  setTicks(ids.late, 0, ["resume_en"]);
  assert.deepEqual(readyAttachments(ids.late, 0)!.map((a) => a.filename), ["Test_Candidate_Resume.pdf"]);
  setTicks(ids.late, 0, ["cv_en", "resume_en"]);
  await drainPrepare();
  assert.deepEqual(runs(ids.late), ["draft", "resume", "cv"]);
  assert.equal(readyAttachments(ids.late, 0)!.length, 2);
});

test("an unticked English resume isn't tailored: the CV alone", async () => {
  setTicks(ids.only, 0, ["cv_en"], false);
  await createDraft(ids.only);
  assert.deepEqual([queueRow(ids.only, 0)!.state, queueRow(ids.only, 0)!.cv_state], ["done", "queued"]);
  await drainPrepare();
  assert.equal(tailoredRow(ids.only, 0), undefined);
  assert.deepEqual(runs(ids.only), ["draft", "cv"]);
  assert.deepEqual(readyAttachments(ids.only, 0)!.map((a) => a.filename), ["CV_Taro_Yamada.pdf"]);
});

test("ticks must be a non-empty list of this job's documents", () => {
  assert.throws(() => setTicks(ids.only, 0, []), /at least one/);
  assert.throws(() => setTicks(ids.only, 0, "cv_en"), /must be a list/);
  assert.throws(() => setTicks(ids.only, 0, ["rirekisho"]), /can't attach rirekisho/);
});

test("a flagged CV blocks approval until you accept it; regenerate with a note", async () => {
  cvReply = { ...cvGood, summary: "Engineer with 9 years of Kafka. {{experience}} of experience." };
  await createDraft(ids.flag);
  await drainPrepare();
  const cv = tailoredCvRow(ids.flag, 0)!;
  assert.equal(cv.status, "needs_review");
  assert.match(cv.warnings, /number\(s\) 9/);
  assert.throws(() => approveDraft(draftOf(ids.flag).id), /CV's warnings/);
  cvReply = cvGood;
  enqueueCv(ids.flag, 0, "less buzzwords");
  assert.throws(() => approveDraft(draftOf(ids.flag).id), /English CV is still being prepared/);
  await drainPrepare();
  assert.equal(tailoredCvRow(ids.flag, 0)!.status, "ready");
  assert.equal(tailoredCvRow(ids.flag, 0)!.note, "less buzzwords");
  assert.match(cvPrompts.at(-1)!, /less buzzwords/);
  cvReply = { ...cvGood, highlights: ["Used by 40 teams."] };
  enqueueCv(ids.flag, 0);
  await drainPrepare();
  acceptCv(ids.flag, 0);
  approveDraft(draftOf(ids.flag).id);
  assert.equal(JSON.parse(draftOf(ids.flag).attachments).length, 2);
  cvReply = cvGood;
});

test("Use base prints cv.yaml as it is, with no Claude run", async () => {
  setTicks(ids.base, 0, ["resume_en"], false);
  await useBaseCv(ids.base, 0);
  const cv = tailoredCvRow(ids.base, 0)!;
  assert.deepEqual([cv.status, cv.provider], ["ready", "base"]);
  assert.deepEqual(tickedKinds(ids.base, 0), ["resume_en", "cv_en"], "making it ticks it");
  assert.ok(!runs(ids.base).includes("cv"));
});

test("routes: ticks and the CV of one job", async () => {
  const { createApp } = await import("../src/app.ts");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/resumes`;
  try {
    let r = await fetch(`${base}/${ids.in}/0/ticks`);
    let t = (await r.json()) as any;
    assert.deepEqual(t.kinds, ["resume_en", "cv_en"]);
    assert.deepEqual(t.allowed.map((a: any) => [a.kind, a.ready]), [["resume_en", true], ["cv_en", true]]);
    r = await fetch(`${base}/${ids.in}/0/ticks`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ kinds: ["rirekisho"] }) });
    assert.equal(r.status, 400);
    r = await fetch(`${base}/${ids.in}/0/ticks`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ kinds: ["cv_en"] }) });
    t = await r.json();
    assert.deepEqual(t.kinds, ["cv_en"]);
    r = await fetch(`${base}/${ids.in}/0/cv`);
    const v = (await r.json()) as any;
    assert.deepEqual([v.wanted, v.cv.status, v.cv.file], [true, "ready", "CV_Taro_Yamada.pdf"]);
    assert.match(v.cv.texts.summary, /\d+ years? .*of experience/);
    r = await fetch(`${base}/${ids.in}/0/cv/pdf`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-disposition")!, /CV_Taro_Yamada\.pdf/);
    r = await fetch(`${base}/${ids.jp}/0/cv/tailor`, { method: "POST" });
    assert.equal(r.status, 400);
  } finally {
    server.close();
  }
});

// ---------- step 4: the attachment sentence follows the ticks ----------

test("the attachment sentence names the ticked documents, in English and Japanese", () => {
  assert.equal(attachedLineEn(["resume_en"]), "I've attached my resume.");
  assert.equal(attachedLineEn(["resume_en", "cv_en"]), "I've attached my resume and CV.");
  assert.equal(attachedLineEn(["cv_en"]), "I've attached my CV.");
  assert.equal(attachedLineEn(["rirekisho", "shokumu", "resume_en"]), "I've attached my resume, along with my 履歴書 (rirekisho) and 職務経歴書 (shokumu keirekisho) in Japanese.");
  assert.equal(attachedLineEn(["shokumu"]), "I've attached my 職務経歴書 (shokumu keirekisho) in Japanese.");
  assert.equal(attachedLineEn([]), "");
  assert.equal(attachedLineJa(["rirekisho", "shokumu", "resume_en"]), "履歴書・職務経歴書・英文レジュメを添付いたします。");
  assert.equal(attachedLineJa(["resume_en"]), "英文レジュメを添付いたします。");
  assert.equal(attachedLineJa(["rirekisho", "resume_en"]), "履歴書・英文レジュメを添付いたします。");
});

test("emails say what's attached: resume and CV, or the CV alone", () => {
  assert.match(draftOf(ids.in).body, /I've attached my resume and CV\./);
  assert.match(draftOf(ids.only).body, /I've attached my CV\./);
  assert.match(draftOf(ids.jp).body, /I've attached my resume, along with my 履歴書/);
});

test("changing the ticks rewrites the sentence in a draft in To review; an edited sentence gets a warning instead", async () => {
  await createDraft(ids.line);
  await drainPrepare();
  const id = draftOf(ids.line).id;
  setTicks(ids.line, 0, ["cv_en"]);
  assert.match(draftOf(ids.line).body, /I've attached my CV\./);
  assert.doesNotMatch(draftOf(ids.line).body, /resume and CV/);
  // You rewrote the sentence yourself: it's left alone and you're asked to check it.
  db.prepare("UPDATE drafts SET body = replace(body, 'I''ve attached my CV.', 'My CV is attached.') WHERE id = ?").run(id);
  setTicks(ids.line, 0, ["resume_en", "cv_en"]);
  const d = draftOf(ids.line);
  assert.match(d.body, /My CV is attached\./);
  assert.match(d.warnings, /Check the attachment sentence \(you edited it\): it should now say: \\"I've attached my resume and CV\.\\"/);
  // Back to a sentence the app knows: the warning goes when the ticks change again and it can be replaced.
  db.prepare("UPDATE drafts SET body = replace(body, 'My CV is attached.', 'I''ve attached my resume and CV.') WHERE id = ?").run(id);
  setTicks(ids.line, 0, ["resume_en"]);
  assert.match(draftOf(ids.line).body, /I've attached my resume\./);
  assert.doesNotMatch(draftOf(ids.line).warnings, /attachment sentence/);
  approveDraft(id);
  assert.deepEqual(JSON.parse(draftOf(ids.line).attachments).map((a: any) => a.filename), ["Test_Candidate_Resume.pdf"]);
});
