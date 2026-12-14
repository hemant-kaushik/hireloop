// 048: profile/resume_ja.yaml → 履歴書 and 職務経歴書. The committed example file is the test data (no real person).
// The PDF printer is faked; the HTML it receives is checked.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { cleanup, profileDir, writeProfile } from "./helpers.ts";

const EXAMPLE = readFileSync(path.join(import.meta.dirname, "../../profile/resume_ja.example.yaml"), "utf8");
const jaFile = path.join(profileDir, "resume_ja.yaml");
const photoFile = path.join(profileDir, "photo.jpg");
writeProfile();
writeFileSync(jaFile, EXAMPLE);

const { createApp } = await import("../src/app.ts");
const { ageOn, checkResumeJa, experienceText, resumeJaContentStatus, resumeJaReady } = await import("../src/prepare/resume/ja-source.ts");
const { rirekishoHtml, shokumuHtml } = await import("../src/prepare/resume/ja-render.ts");
const { setPrinterForTest } = await import("../src/prepare/resume/render.ts");

const printed: string[] = [];
setPrinterForTest(async (html) => (printed.push(html), Buffer.from(`%PDF-1.4\n<< /Type /Page >>\n<< /Type /Page >>\n%%EOF`)));

let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server?.close();
  setPrinterForTest(null);
  cleanup();
});

const today = new Date(2026, 11, 14);

test("the example file is valid and finished; it isn't ready until checked and its photo is there", () => {
  const st = resumeJaContentStatus(EXAMPLE);
  assert.equal(st.state, "ok", st.reason);
  assert.deepEqual(st.unfinished, []);
  assert.equal(st.photo, "missing");
  assert.equal(resumeJaReady(st), false);
  writeFileSync(photoFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const checked = resumeJaContentStatus(EXAMPLE.replace("checked: false", "checked: true"));
  assert.equal(checked.photo, "found");
  assert.equal(resumeJaReady(checked), true);
  rmSync(photoFile);
});

test("unfinished fields are listed by project name and keep the file from being ready", () => {
  const yaml = EXAMPLE.replace("checked: false", "checked: true")
    .replace("photo: photo.jpg", "")
    .replace("tech: [React, Node.js, PostgreSQL]", "tech: [React, 【要記入】]")
    .replace("事業内容：Webサービスの受託開発", "事業内容：【要記入】");
  const st = resumeJaContentStatus(yaml);
  assert.equal(st.state, "ok", st.reason);
  assert.deepEqual(st.unfinished, ["company_note", "Shop › tech"]);
  assert.equal(resumeJaReady(st), false);
  assert.match(shokumuHtml(st.source!, undefined, today), /<mark>【要記入】<\/mark>/);
});

test("bad files are refused with a reason", () => {
  assert.equal(resumeJaContentStatus("name: [").state, "invalid");
  const st = resumeJaContentStatus(EXAMPLE.replace("birth_date: 2000-01-31", "birth_date: 31/01/2000"));
  assert.equal(st.state, "invalid");
  assert.match(st.reason!, /birth_date/);
});

test("date, age and {{experience}} are computed when printed", () => {
  assert.equal(ageOn("2005-01-06", today), 21);
  assert.equal(ageOn("2005-12-15", today), 20);
  assert.equal(experienceText("2024-07", today), "約2年5か月");
  assert.equal(experienceText("2025-12", today), "約1年");
  assert.equal(experienceText("2026-09", today), "約3か月");
  const s = checkResumeJa().source!;
  const r = rirekishoHtml(s, undefined, today);
  assert.match(r, /2026年12月14日現在/);
  assert.match(r, /2000年1月31日（満26歳）/);
  assert.match(r, /以上/);
  assert.match(r, /本人希望記入欄/);
  assert.doesNotMatch(r, /\{\{/);
  const c = shokumuHtml(s, undefined, today);
  assert.match(c, /約2年5か月の経験があります/);
  assert.match(c, /職務経歴（概要）/);
  assert.match(c, /【技術】<\/span> React、Node\.js、PostgreSQL/);
  assert.doesNotMatch(c, /\{\{/);
});

test("the photo is embedded in the 履歴書 only when the file is there", () => {
  const s = checkResumeJa().source!;
  assert.match(rirekishoHtml(s, undefined, today), /写真なし/);
  writeFileSync(photoFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.match(rirekishoHtml(s, undefined, today), /src="data:image\/jpeg;base64,\/9j\/2Q=="/);
  rmSync(photoFile);
});

test("API: status, the two previews, and the Settings editor", async () => {
  const st = (await (await fetch(`${base}/api/resumes/ja/status`)).json()) as { ok: boolean; ready: boolean; file: { state: string; source?: unknown } };
  assert.equal(st.ok, true);
  assert.equal(st.file.state, "ok");
  assert.equal(st.file.source, undefined); // the file's content isn't sent with the status
  assert.equal(st.ready, false);

  for (const kind of ["rirekisho", "shokumu"]) {
    const res = await fetch(`${base}/api/resumes/ja/preview/${kind}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(res.headers.get("x-pages"), "2");
  }
  assert.match(printed.at(-2)!, /<h1>履歴書<\/h1>/);
  assert.match(printed.at(-1)!, /<h1>職務経歴書<\/h1>/);
  assert.equal((await fetch(`${base}/api/resumes/ja/preview/other`)).status, 404);

  const read = (await (await fetch(`${base}/api/settings/files/resume_ja`)).json()) as { content: string };
  assert.match(read.content, /furigana/);
  const bad = await fetch(`${base}/api/settings/files/resume_ja`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "name: x" }) });
  assert.equal(bad.status, 400);
  assert.equal(readFileSync(jaFile, "utf8"), EXAMPLE);

  rmSync(jaFile);
  assert.equal((await fetch(`${base}/api/resumes/ja/preview/shokumu`)).status, 409);
});
