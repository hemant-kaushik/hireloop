// 049: tailoring the Japanese 履歴書 + 職務経歴書. The committed example file is the test data (no real person).
// This file covers the prompt, the schema and the claim check; the worker, attachments and email come in later tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { cleanup, writeProfile } from "./helpers.ts";

writeProfile();
after(() => cleanup());

const EXAMPLE = readFileSync(path.join(import.meta.dirname, "../../profile/resume_ja.example.yaml"), "utf8");
const { resumeJaContentStatus } = await import("../src/prepare/resume/ja-source.ts");
const { baseJaDoc } = await import("../src/prepare/resume/ja-render.ts");
const { applyJaChoices, baseJaChoices, buildJaPrompt, checkJaClaims, JaChoicesSchema, RESUME_JA_SYSTEM_PROMPT } = await import("../src/prepare/resume/ja-tailor.ts");

const s = resumeJaContentStatus(EXAMPLE).source!;
const job = {
  title: "Backend Engineer", company: "Sakura Tech", summary: "Node.js APIs for a payments product",
  tech_stack: ["Node.js", "Kafka"], nice_to_have: ["AWS"], exp_min: 2, exp_max: 5,
  text: "Sakura Tech is hiring. Email jobs@sakura.example or call +81 90 1234 5678.",
};

const good = {
  company_line: "Sakura Techの決済サービスに共感し、志望いたしました。",
  motivation: "日本の開発現場で長く技術を磨きながら貢献したいと考えております。Sakura Techの決済サービスに共感し、志望いたしました。",
  pr: "Node.js と React を用いて、APIからデータベースまで一貫して開発してきました（{{experience}}）。",
  pr_highlights: ["Shop：3チームが利用するECサイトをゼロから設計・開発。"],
  summary: "バックエンドを中心とするフルスタックエンジニアです。{{experience}}の経験があります。",
  highlights: ["Shop：3チームが利用するECサイトをゼロから設計・開発。"],
  self_pr: [{ title: "APIからデータベースまで担当できます", text: "{{experience}}、Webアプリを開発してきました。" }],
  en: { motivation: "…", pr: "…", pr_highlights: ["…"], summary: "…", highlights: ["…"], self_pr: [{ title: "…", text: "…" }] },
  changes: ["Led with the backend work."],
  gaps: ["Kafka"],
};

test("the skill loads", () => {
  assert.match(RESUME_JA_SYSTEM_PROMPT, /履歴書/);
  assert.match(RESUME_JA_SYSTEM_PROMPT, /\{\{experience\}\}/);
});

test("the prompt has career facts but no personal data, and the job's contacts are masked", () => {
  const p = buildJaPrompt(s, job, "強調: バックエンド");
  for (const v of [s.name, s.name_latin!, s.furigana, s.birth_date, s.address, s.phone, s.email, s.linkedin!, s.photo!, "2000", "Example High School", "Example University", "入社"]) {
    assert.ok(!p.includes(v), `prompt contains ${v}`);
  }
  assert.ok(!p.includes("jobs@sakura.example"));
  assert.ok(!p.includes("1234 5678"));
  assert.match(p, /\[EMAIL1\]/);
  assert.match(p, /ECサイトの設計・開発/); // a duty
  assert.match(p, /JLPT/); // licenses / languages
  assert.match(p, /\{\{experience\}\}/); // kept as a token
  assert.match(p, /強調: バックエンド/); // the note
});

test("the schema caps lists and accepts a reply without en", () => {
  const long = { ...good, pr_highlights: ["a", "b", "c", "d", "e"], self_pr: [1, 2, 3, 4].map((i) => ({ title: `t${i}`, text: `x${i}` })), en: undefined };
  const c = JaChoicesSchema.parse(long);
  assert.equal(c.pr_highlights.length, 4);
  assert.equal(c.self_pr.length, 3);
  assert.equal(c.en, undefined);
  assert.throws(() => JaChoicesSchema.parse({ ...good, summary: undefined }));
});

test("apply keeps the file's text where the reply is empty", () => {
  const c = JaChoicesSchema.parse({ ...good, summary: "", highlights: [] });
  const d = applyJaChoices(s, c);
  assert.equal(d.summary, s.cv.summary.trim());
  assert.deepEqual(d.highlights, s.cv.highlights);
  assert.equal(d.pr, good.pr);
});

test("the base version and a faithful reply pass the claim check", () => {
  assert.deepEqual(checkJaClaims(s, applyJaChoices(s, baseJaChoices(s)), "", job), []);
  assert.deepEqual(baseJaChoices(s).changes, []);
  assert.deepEqual(applyJaChoices(s, baseJaChoices(s)), baseJaDoc(s));
  const c = JaChoicesSchema.parse(good);
  assert.deepEqual(checkJaClaims(s, applyJaChoices(s, c), c.company_line, job), []);
});

test("claim check: new numbers (full-width and with commas too)", () => {
  const w = (pr: string) => checkJaClaims(s, applyJaChoices(s, JaChoicesSchema.parse({ ...good, pr })), "", job);
  assert.match(w("APIの応答時間を40%改善しました。").join(), /自己PR: number\(s\) 40/);
  assert.match(w("４０００件のデータを処理。").join(), /4000/);
  assert.match(w("4,000件のデータを処理。").join(), /4000/);
  assert.match(w("2年の経験があります。").join(), /number\(s\) 2 /); // experience must be {{experience}}
  assert.match(w("5年の経験があります。").join(), /number\(s\) 5 /); // the 5 of "JLPT N5" doesn't count
  assert.deepEqual(w("JLPT N5 を取得しました。"), []);
  assert.deepEqual(w("3チームが利用するECサイトを開発（{{experience}}）。"), []);
});

test("claim check: tools and names not in the file; the company only in 志望動機", () => {
  const c = JaChoicesSchema.parse({ ...good, summary: "Kafka と AWS を用いた開発経験があります。", highlights: ["Sakura Techで活躍したいです。"] });
  const w = checkJaClaims(s, applyJaChoices(s, c), c.company_line, job).join("\n");
  assert.match(w, /職務要約: .*kafka/i);
  assert.match(w, /職務要約: .*aws/i);
  assert.match(w, /職務経歴書 主な実績 1: Sakura, Tech/);
  assert.doesNotMatch(w, /志望動機/);
  // A Latin word at the start of a Japanese sentence is still checked.
  const c2 = JaChoicesSchema.parse({ ...good, pr: "Rust でのAPI開発を担当しました。" });
  assert.match(checkJaClaims(s, applyJaChoices(s, c2), "", job).join(), /自己PR: rust/i);
});

test("claim check: unfinished markers, links and emails", () => {
  const c = JaChoicesSchema.parse({ ...good, summary: "【要記入】フルスタックエンジニア。", pr: "詳細は https://example.com をご覧ください。", self_pr: [{ title: "連絡", text: "me@example.com まで。" }] });
  const w = checkJaClaims(s, applyJaChoices(s, c), "", job).join("\n");
  assert.match(w, /職務要約: contains an unfinished marker/);
  assert.match(w, /自己PR: contains a link/);
  assert.match(w, /自己PR 1: contains a link/);
});

test("en is never checked", () => {
  const c = JaChoicesSchema.parse({ ...good, en: { ...good.en, summary: "10 years of Kafka at Google" } });
  assert.deepEqual(checkJaClaims(s, applyJaChoices(s, c), c.company_line, job), []);
});
