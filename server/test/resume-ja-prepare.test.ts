// 049: the Prepare worker makes the Japanese 履歴書 + 職務経歴書 for Japan jobs (one Claude run, two PDFs, two rows).
// Claude and the PDF printer are faked; the example resume_ja.yaml is the test data (no real person).
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

  {{highlights}}

  {{resume_attached}}

  {{signature}}
subject_ja: "{{role}}への応募（{{my_name_ja}} / {{my_name}}）"
body_ja: |
  採用ご担当者様

  {{my_name_ja}}と申します。

  {{intro_ja}}

  {{highlights_ja}}

  {{resume_attached}}

  {{signature}}
followup:
  after_working_days: 1
  body: |
    Hi {{hr_name}}, following up on {{role}}.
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
const EXAMPLE_JA = readFileSync(path.join(import.meta.dirname, "../../profile/resume_ja.example.yaml"), "utf8");
const jaFile = path.join(profileDir, "resume_ja.yaml");
const jaYaml = (checked: boolean) => writeFileSync(jaFile, EXAMPLE_JA.replace("checked: false", `checked: ${checked}`));

process.env.GMAIL_USER = "test.candidate@example.com";
process.env.GMAIL_APP_PASSWORD = "x";
writeProfile({ ...DUMMY_PREFS, send: { dry_run: false, gap_seconds: [10, 10], days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], hours: ["00:00", "23:59"] } });
writeFileSync(path.join(profileDir, "profile.md"), readFileSync(path.join(profileDir, "profile.md"), "utf8").replace("## Summary", "## Contact\n- Email: test.candidate@example.com\n- Phone: +91 90000 00000\n\n## Summary"));
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);
writeFileSync(path.join(profileDir, "resume.yaml"), RESUME_YAML);
writeFileSync(path.join(profileDir, "photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
jaYaml(true);

const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState } = await import("../src/process/process.ts");
const { resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT } = await import("../src/prepare/draft-prompt.ts");
const { approveDraft, createDraft } = await import("../src/prepare/drafts.ts");
const { setTransportForTest } = await import("../src/send/mailer.ts");
const { tick, resetSenderForTest } = await import("../src/send/sender.ts");
const { createDueFollowups } = await import("../src/send/followups.ts");
type OutMail = import("../src/send/mailer.ts").OutMail;
const sent: OutMail[] = [];
setTransportForTest({ async send(m) { sent.push(m); return { messageId: `<ja-${sent.length}@x>` }; } });
const { acceptResumeJa, drainPrepare, resetPrepareForTest, useBaseResume, useBaseResumeJa } = await import("../src/prepare/prepare.ts");
const { enqueue, enqueueJa, queueRow, resumeFile, tailoredJaRows, tailoredRow } = await import("../src/prepare/resume/store.ts");
const { RESUME_SYSTEM_PROMPT } = await import("../src/prepare/resume/tailor.ts");
const { RESUME_JA_SYSTEM_PROMPT } = await import("../src/prepare/resume/ja-tailor.ts");
const { setPrinterForTest } = await import("../src/prepare/resume/render.ts");
const { db } = await import("../src/db/index.ts");
const { ClaudeError } = await import("../src/skills/runner.ts");

const fakePdf = (pages: number) => Buffer.from(`%PDF-1.4\n${"<< /Type /Page >>\n".repeat(pages)}<< /Type /Pages >>\n%%EOF`);
const printed: string[] = [];

const enGood = { summary: "Full stack developer with 2 years of experience in Node.js.", skills_order: ["backend"], sections: [{ id: "shop", bullets: [{ id: "built", text: null }] }], changes: [], gaps: [] };
const jaGood = {
  company_line: "決済サービスに共感し、志望いたしました。",
  motivation: "日本の開発現場で長く技術を磨きながら貢献したいと考えております。決済サービスに共感し、志望いたしました。",
  pr: "Node.js と React を用いて一貫して開発してきました（{{experience}}）。",
  pr_highlights: ["Shop：3チームが利用するECサイトをゼロから設計・開発。"],
  summary: "フルスタックエンジニアです。{{experience}}の経験があります。",
  highlights: ["Shop：3チームが利用するECサイトをゼロから設計・開発。"],
  self_pr: [{ title: "画面からデータベースまで担当できます", text: "{{experience}}、Webアプリを開発してきました。" }],
  en: { motivation: "I want to grow in Japan.", pr: "I build with Node.js and React.", pr_highlights: ["Shop"], summary: "Full stack engineer.", highlights: ["Shop"], self_pr: [{ title: "End to end", text: "Web apps." }] },
  changes: ["Led with the backend."],
  gaps: ["Kafka"],
};
let jaReply: object | "garbage" | "limit" = jaGood;
const jaPrompts: string[] = [];
const draftPrompts: string[] = [];
let jaHighlights = "現職では **Node.js** と React でWebアプリを開発しています。";

const fake = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ system, prompt }: { system: string; prompt: string }) {
    if (system === DRAFT_SYSTEM_PROMPT) {
      draftPrompts.push(prompt);
      const ja = prompt.includes('"intro_ja"') ? { intro_ja: "[MY_NAME]と申します。Node.js の開発者です。", highlights_ja: jaHighlights } : {};
      return JSON.stringify({ intro: "I'm [MY_NAME], a Node.js developer.", highlights: "I build Node.js and React apps.", ...ja });
    }
    if (system === RESUME_SYSTEM_PROMPT) return JSON.stringify(enGood);
    if (system === RESUME_JA_SYSTEM_PROMPT) {
      jaPrompts.push(prompt);
      if (jaReply === "limit") throw new ClaudeError("usage_limit", "Claude AI usage limit reached");
      return jaReply === "garbage" ? "sorry, no" : JSON.stringify(jaReply);
    }
    const tag = /\[T:(\w+)\]/.exec(prompt)![1];
    return JSON.stringify({ is_job_post: true, company: `Co ${tag}`, roles: [{ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React", "Kafka"], email_refs: [] }] });
  },
};

const ids: Record<string, number> = {};
const events = (post: number, type: string) => db.prepare("SELECT data FROM events WHERE post_id = ? AND type = ?").all(post, type).map((r: any) => JSON.parse(r.data));
const draftOf = (post: number) => db.prepare("SELECT * FROM drafts WHERE post_id = ? AND kind = 'email'").get(post) as Record<string, any>;
const japan = (post: number) => db.prepare("UPDATE posts SET country = 'japan' WHERE id = ?").run(post);

before(async () => {
  resetGatewayState();
  await useFakeModel(fake as never);
  setPrinterForTest(async (html) => (printed.push(html), fakePdf(html.includes("<h1>職務経歴書</h1>") ? 3 : html.includes("<h1>履歴書</h1>") ? 2 : 1)));
  ingestPosts(["jp", "in", "nr", "flag", "fail", "wait", "n"].map((t, i) => ({
    key: `ck:resume-ja-${t}-000000000${i}`, author: "Someone",
    text: `[T:${t}] We're hiring a Full Stack Developer, Noida, 2-4 yrs. ${t === "n" ? "Apply at https://jobs.example/1" : `Send CV to hr@${t}.example or call 98765 43210`}`,
  })));
  startProcessing(500);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:(\w+)\]/.exec(r.text)![1]] = r.id;
  for (const t of ["jp", "nr", "flag", "fail", "wait", "n"]) japan(ids[t]);
  db.prepare("UPDATE posts SET country = 'india' WHERE id = ?").run(ids.in);
});
after(() => {
  setPrinterForTest(null);
  cleanup();
});

test("a Japan job: English resume, then both Japanese documents from one Claude run; nothing personal sent", async () => {
  await createDraft(ids.jp);
  assert.equal(queueRow(ids.jp, 0)!.ja_state, "queued");
  await drainPrepare();
  assert.equal(tailoredRow(ids.jp, 0)!.status, "ready");
  const ja = tailoredJaRows(ids.jp, 0)!;
  assert.ok(ja);
  for (const [kind, file, pages] of [["rirekisho", "履歴書_Taro_Yamada.pdf", 2], ["shokumu", "職務経歴書_Taro_Yamada.pdf", 3]] as const) {
    const r = ja[kind];
    assert.deepEqual([r.status, r.provider, r.variant, r.pages, path.basename(r.pdf_path)], ["ready", "claude", "ja", pages, file]);
    assert.ok(existsSync(resumeFile(r.pdf_path)));
    assert.deepEqual(JSON.parse(r.gaps), ["Kafka"]);
  }
  assert.equal(ja.rirekisho.choices, ja.shokumu.choices);
  assert.equal(JSON.parse(ja.rirekisho.choices).en.summary, "Full stack engineer.");
  assert.deepEqual([queueRow(ids.jp, 0)!.state, queueRow(ids.jp, 0)!.ja_state], ["done", "done"]);
  assert.deepEqual(events(ids.jp, "claude_run").map((e) => e.job), ["draft", "resume", "resume_ja"]);
  assert.equal(events(ids.jp, "resume_ja_tailored")[0].status, "ready");
  // The tailored texts are printed; personal data comes from the file, not from Claude.
  const rirekisho = printed.find((h) => h.includes("<h1>履歴書</h1>") && h.includes("決済サービスに共感"))!;
  assert.ok(rirekisho);
  assert.match(rirekisho, /山田 太郎/);
  const p = jaPrompts.at(-1)!;
  for (const bad of ["山田", "Taro Yamada", "やまだ", "2000-01-31", "Example Road", "+91-0000000000", "you@example.com", "linkedin.com", "photo.jpg", "hr@jp.example", "98765"]) assert.ok(!p.includes(bad), bad);
});

test("an India job gets no Japanese documents", async () => {
  await createDraft(ids.in);
  await drainPrepare();
  assert.equal(queueRow(ids.in, 0)?.ja_state ?? null, null);
  assert.equal(tailoredJaRows(ids.in, 0), null);
  assert.equal(tailoredRow(ids.in, 0)!.status, "ready");
});

test("resume_ja.yaml not ready: a Japan job gets the English resume only", async () => {
  jaYaml(false);
  await createDraft(ids.nr);
  assert.equal(queueRow(ids.nr, 0)!.ja_state, null);
  await drainPrepare();
  assert.equal(tailoredRow(ids.nr, 0)!.status, "ready");
  assert.equal(tailoredJaRows(ids.nr, 0), null);
  assert.equal((await useBaseResumeJa(ids.nr, 0).catch((e) => e)).status, 409);
  jaYaml(true);
});

test("flagged claims wait for you; Use it anyway marks both ready; Regenerate English doesn't redo them", async () => {
  jaReply = { ...jaGood, summary: "Kafka と AWS で5年の経験があります。" };
  await createDraft(ids.flag);
  await drainPrepare();
  const ja = tailoredJaRows(ids.flag, 0)!;
  assert.deepEqual([ja.rirekisho.status, ja.shokumu.status], ["needs_review", "needs_review"]);
  const w = JSON.parse(ja.shokumu.warnings).join("\n");
  assert.match(w, /職務要約: number\(s\) 5/);
  assert.match(w, /kafka/i);
  acceptResumeJa(ids.flag, 0);
  const after = tailoredJaRows(ids.flag, 0)!;
  assert.deepEqual([after.rirekisho.status, after.shokumu.status], ["ready", "ready"]);

  const runs = jaPrompts.length;
  enqueue(ids.flag, 0, "shorter"); // Regenerate the English resume
  assert.equal(queueRow(ids.flag, 0)!.ja_state, "done");
  await drainPrepare();
  assert.equal(jaPrompts.length, runs);

  jaReply = jaGood;
  enqueueJa(ids.flag, 0, "バックエンドを強調");
  await drainPrepare();
  assert.equal(jaPrompts.length, runs + 1);
  assert.match(jaPrompts.at(-1)!, /The candidate asks: バックエンドを強調/);
  assert.equal(tailoredJaRows(ids.flag, 0)!.rirekisho.status, "ready");
});

test("a bad reply fails the Japanese documents only; Use base makes them from the file", async () => {
  jaReply = "garbage";
  await createDraft(ids.fail);
  await drainPrepare();
  assert.equal(tailoredRow(ids.fail, 0)!.status, "ready");
  assert.equal(queueRow(ids.fail, 0)!.ja_state, "failed");
  assert.match(queueRow(ids.fail, 0)!.ja_error!, /didn't fit|wasn't JSON/);
  assert.equal(events(ids.fail, "resume_ja_failed").length, 1);
  jaReply = jaGood;

  await useBaseResumeJa(ids.fail, 0);
  const ja = tailoredJaRows(ids.fail, 0)!;
  assert.deepEqual([ja.rirekisho.provider, ja.rirekisho.status, ja.shokumu.status], ["base", "ready", "ready"]);
  assert.equal(queueRow(ids.fail, 0), undefined);
});

test("a usage limit: the Japanese documents wait queued, then run once Claude is back", async () => {
  resetPrepareForTest();
  jaReply = "limit";
  await createDraft(ids.wait);
  await drainPrepare();
  assert.equal(tailoredRow(ids.wait, 0)!.status, "ready");
  assert.equal(queueRow(ids.wait, 0)!.ja_state, "queued");
  assert.match(queueRow(ids.wait, 0)!.ja_error!, /paused until/);
  // Use base for the English resume keeps the row: the Japanese work isn't dropped.
  await useBaseResume(ids.wait, 0);
  assert.equal(queueRow(ids.wait, 0)!.ja_state, "queued");
  jaReply = jaGood;
  resetPrepareForTest();
  await drainPrepare();
  assert.equal(tailoredJaRows(ids.wait, 0)!.rirekisho.provider, "claude");
});

test("an Apply-manually Japan job gets the Japanese documents too", async () => {
  const { createApp } = await import("../src/app.ts");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/api/posts/${ids.n}/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "accepted" }) });
  server.close();
  await drainPrepare();
  assert.equal(tailoredRow(ids.n, 0)!.status, "ready");
  assert.equal(tailoredJaRows(ids.n, 0)!.shokumu.status, "ready");
});

test("approve: a Japan email freezes three PDFs, Japanese first; the sender attaches them; the follow-up repeats them", async () => {
  const d = draftOf(ids.jp);
  assert.equal(d.resume_mode, "attach");
  approveDraft(d.id);
  const files = JSON.parse(draftOf(ids.jp).attachments);
  assert.deepEqual(files.map((f: any) => f.filename), ["履歴書_Taro_Yamada.pdf", "職務経歴書_Taro_Yamada.pdf", "Test_Candidate_Resume.pdf"]);

  resetSenderForTest();
  assert.equal(await tick(Date.now() - 5 * 86_400_000), "sent");
  const mail = sent.at(-1)!;
  assert.equal(mail.to, "hr@jp.example");
  assert.deepEqual(mail.attachments!.map((a) => [a.filename, a.path]), files.map((f: any) => [f.filename, resumeFile(f.path)]));

  assert.ok(createDueFollowups() >= 1);
  const f = db.prepare("SELECT * FROM drafts WHERE kind = 'followup' AND post_id = ?").get(ids.jp) as Record<string, any>;
  approveDraft(f.id);
  assert.deepEqual(JSON.parse((db.prepare("SELECT attachments FROM drafts WHERE id = ?").get(f.id) as any).attachments), files);
  db.prepare("UPDATE drafts SET status = 'rejected' WHERE id = ?").run(f.id);
});

test("approve waits while the Japanese documents are queued or flagged; English only when resume_ja.yaml wasn't ready", async () => {
  // resume_ja.yaml wasn't ready when this job was queued: the English resume alone.
  approveDraft(draftOf(ids.nr).id);
  assert.deepEqual(JSON.parse(draftOf(ids.nr).attachments).map((f: any) => f.filename), ["Test_Candidate_Resume.pdf"]);

  const d = draftOf(ids.flag);
  enqueueJa(ids.flag, 0);
  assert.throws(() => approveDraft(d.id), /Japanese 履歴書 and 職務経歴書 are still being prepared/);
  jaReply = { ...jaGood, pr: "Kafka を使いました。" };
  await drainPrepare();
  assert.throws(() => approveDraft(d.id), /Japanese documents' warnings/);
  acceptResumeJa(ids.flag, 0);
  approveDraft(d.id);
  assert.equal(JSON.parse(draftOf(ids.flag).attachments).length, 3);
  jaReply = jaGood;
});

test("the attachment route serves each frozen PDF by index with a UTF-8 file name", async () => {
  const { createApp } = await import("../src/app.ts");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/drafts/${draftOf(ids.flag).id}/attachment`;
  const first = await fetch(`${url}?i=0`);
  assert.equal(first.status, 200);
  assert.match(first.headers.get("content-disposition")!, /filename\*=UTF-8''%E5%B1%A5%E6%AD%B4%E6%9B%B8_Taro_Yamada\.pdf/);
  assert.match((await fetch(`${url}?i=2`)).headers.get("content-disposition")!, /Test_Candidate_Resume\.pdf/);
  assert.equal((await fetch(`${url}?i=3`)).status, 404);
  server.close();
});

test("a Japan email is bilingual: Japanese first, a line, then English; one draft run writes both", async () => {
  const d = draftOf(ids.jp);
  assert.equal(d.subject, "Full Stack Developerへの応募（山田 太郎 / Test Candidate）");
  const [jaPart, enPart] = d.body.split("\n\n――――――――――――\n\n");
  assert.match(jaPart, /^採用ご担当者様\n\n山田 太郎と申します。\n\n山田 太郎と申します。Node\.js の開発者です。/);
  assert.match(jaPart, /\*\*Node\.js\*\*/);
  assert.match(jaPart, /履歴書・職務経歴書・英文レジュメを添付いたします。/);
  assert.match(enPart, /^Hi,?/);
  assert.match(enPart, /I'm Test Candidate, a Node\.js developer\./);
  assert.match(enPart, /along with my 履歴書 \(rirekisho\) and 職務経歴書/);
  assert.deepEqual(JSON.parse(d.warnings), []);
  assert.equal(events(ids.jp, "claude_run").filter((e) => e.job === "draft").length, 1);
  const p = draftPrompts.find((x) => x.includes('"intro_ja"'))!;
  assert.match(p, /polite business Japanese/);
  assert.ok(!p.includes("山田"), "the Japanese name never goes to Claude");
});

test("India jobs stay English; a Japan job without its Japanese documents says so in Japanese; Japanese claims are checked", async () => {
  const india = draftOf(ids.in);
  assert.ok(!india.body.includes("――――――――――――"));
  assert.equal(india.subject, "Application for Full Stack Developer | Test Candidate");
  assert.match(india.body, /I've attached my resume\.$/m);

  const nr = draftOf(ids.nr); // resume_ja.yaml wasn't ready
  assert.match(nr.body, /^英文レジュメを添付いたします。$/m);
  assert.match(nr.body, /^I've attached my resume\.$/m);

  jaHighlights = "現職では Kafka で5年間開発しています。";
  const { regenerateDraft } = await import("../src/prepare/drafts.ts");
  const r = await regenerateDraft(draftOf(ids.wait).id, null);
  const w = JSON.parse(r.warnings).join("\n");
  assert.match(w, /Japanese: Mentions Kafka/);
  assert.match(w, /Japanese: Number\(s\) 5/);
  jaHighlights = "現職では **Node.js** と React でWebアプリを開発しています。";
});

test("email.yaml: subject_ja / body_ja are checked; follow-ups can't use the Japanese slots", async () => {
  const { emailContentStatus } = await import("../src/lib/email-settings.ts");
  const ok = emailContentStatus(EMAIL_YAML);
  assert.equal(ok.state, "ok", ok.reason);
  assert.equal(ok.settings!.subject_ja, "{{role}}への応募（{{my_name_ja}} / {{my_name}}）");
  assert.match(emailContentStatus(EMAIL_YAML.replace("{{intro_ja}}", "{{intro_jp}}")).reason!, /subject_ja \/ body_ja: \{\{intro_jp\}\}/);
  assert.match(emailContentStatus(EMAIL_YAML.replace("following up on {{role}}.", "{{intro_ja}}")).reason!, /follow-ups use your text only/);
  const noJa = emailContentStatus(EMAIL_YAML.replace(/subject_ja:[\s\S]*?(?=followup:)/, ""));
  assert.deepEqual([noJa.state, noJa.settings!.body_ja], ["ok", null]);
});

test("routes: the Japanese view, both PDFs, regenerate with a note, base and accept; India jobs are refused", async () => {
  const { createApp } = await import("../src/app.ts");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/resumes`;
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${base}${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  try {
    const v = (await call("GET", `/${ids.jp}/0/ja`)).body;
    assert.deepEqual([v.japan, v.ready, v.wanted, v.queue, v.docs.status], [true, true, true, null, "ready"]);
    assert.deepEqual(v.docs.files, { rirekisho: "履歴書_Taro_Yamada.pdf", shokumu: "職務経歴書_Taro_Yamada.pdf" });
    assert.equal(v.docs.en.summary, "Full stack engineer.");
    assert.equal(v.docs.texts.company_line, jaGood.company_line);
    for (const k of ["rirekisho", "shokumu"]) {
      const pdf = await fetch(`${base}/${ids.jp}/0/ja/${k}/pdf?download=1`);
      assert.equal(pdf.status, 200);
      assert.match(pdf.headers.get("content-disposition")!, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
    }
    assert.equal((await fetch(`${base}/${ids.jp}/0/ja/other/pdf`)).status, 404);

    const q = (await call("POST", `/${ids.jp}/0/ja/tailor`, { note: "短く" })).body;
    assert.deepEqual([q.queue.state, q.queue.note], ["queued", "短く"]);
    await drainPrepare();
    assert.match(jaPrompts.at(-1)!, /The candidate asks: 短く/);
    assert.equal((await call("GET", `/${ids.jp}/0/ja`)).body.queue, null);

    const b = (await call("POST", `/${ids.jp}/0/ja/base`)).body;
    assert.deepEqual([b.docs.provider, b.docs.status, b.docs.en], ["base", "ready", null]);
    assert.equal((await call("POST", `/${ids.jp}/0/ja/accept`)).body.docs.status, "ready");

    const india = await call("GET", `/${ids.in}/0/ja`);
    assert.deepEqual([india.body.japan, india.body.docs], [false, null]);
    assert.equal((await call("POST", `/${ids.in}/0/ja/tailor`)).status, 400);
    jaYaml(false);
    assert.equal((await call("POST", `/${ids.jp}/0/ja/base`)).status, 409);
    jaYaml(true);
  } finally {
    server.close();
  }
});
