// 050 step 1: profile/cv.yaml → English CV. The committed example file is the test data (no real person).
// The PDF printer is faked; the HTML it receives is checked.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { cleanup, profileDir, writeProfile } from "./helpers.ts";

const EXAMPLE = readFileSync(path.join(import.meta.dirname, "../../profile/cv.example.yaml"), "utf8");
const cvFile = path.join(profileDir, "cv.yaml");
writeProfile();

const { createApp } = await import("../src/app.ts");
const { checkCv, cvContentStatus, cvReady, experienceTextEn } = await import("../src/prepare/resume/cv-source.ts");
const { baseCvDoc, cvFileName, cvHtml, orderProjects } = await import("../src/prepare/resume/cv-render.ts");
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

const today = new Date(2026, 11, 16);
const TWO = `
  - id: second
    name: Second | Another project
    duties: [Built it.]
    tech: [Go]
personal_projects: []`;

test("the example file is valid and finished; it isn't ready until checked", () => {
  const st = cvContentStatus(EXAMPLE);
  assert.equal(st.state, "ok", st.reason);
  assert.deepEqual(st.unfinished, []);
  assert.equal(cvReady(st), false);
  assert.equal(cvReady(cvContentStatus(EXAMPLE.replace("checked: false", "checked: true"))), true);
});

test("unfinished fields are listed by project name and keep the file from being ready", () => {
  const yaml = EXAMPLE.replace("checked: false", "checked: true")
    .replace("tech: [React, Node.js, PostgreSQL]", "tech: [React, \"[To fill]\"]")
    .replace("Used by 3 teams.", "TODO numbers");
  const st = cvContentStatus(yaml);
  assert.equal(st.state, "ok", st.reason);
  assert.deepEqual(st.unfinished, ["Shop › results", "Shop › tech"]);
  assert.equal(cvReady(st), false);
});

test("bad files are invalid with a reason: syntax, a missing field, repeated project ids", () => {
  assert.equal(cvContentStatus("name: [").state, "invalid");
  const noEmail = cvContentStatus(EXAMPLE.replace("  email: you@example.com\n", ""));
  assert.equal(noEmail.state, "invalid");
  assert.match(noEmail.reason!, /contact\.email/);
  const dup = cvContentStatus(EXAMPLE.replace("personal_projects: []", TWO.replace("id: second", "id: shop")));
  assert.equal(dup.state, "invalid");
  assert.match(dup.reason!, /repeated: shop/);
  assert.equal(checkCv().state, "missing");
});

test("experience is counted in English from career_start", () => {
  assert.equal(experienceTextEn("2024-07", today), "2 years 5 months");
  assert.equal(experienceTextEn("2025-12", today), "1 year");
  assert.equal(experienceTextEn("2026-11", today), "1 month");
  assert.equal(experienceTextEn("2026-12", today), "1 month");
});

test("the HTML has every section, fills {{experience}}, escapes text and marks unfinished parts", () => {
  const s = cvContentStatus(EXAMPLE.replace("Used by 3 teams.", "Used by <3> teams [To fill]")).source!;
  const html = cvHtml(s, baseCvDoc(s), today);
  for (const h of ["Summary", "Work history", "Projects", "Technical skills", "Education", "Certifications, languages and activities", "About me"]) assert.match(html, new RegExp(`<h2>${h}</h2>`));
  assert.match(html, /2 years 5 months of experience/);
  assert.doesNotMatch(html, /\{\{/);
  assert.match(html, /&lt;3&gt;/);
  assert.match(html, /<mark>\[To fill\]<\/mark>/);
  assert.match(html, /you@example\.com/);
  assert.doesNotMatch(html, /Personal projects/); // none in the example
});

test("projects follow the doc's order; unknown ids are ignored and the rest keep the file's order", () => {
  const s = cvContentStatus(EXAMPLE.replace("personal_projects: []", TWO)).source!;
  assert.deepEqual(orderProjects(s.projects, ["second", "nope"]).map((p) => p.id), ["second", "shop"]);
  assert.deepEqual(orderProjects(s.projects, []).map((p) => p.id), ["shop", "second"]);
  const html = cvHtml(s, { ...baseCvDoc(s), project_order: ["second"] }, today);
  assert.ok(html.indexOf("Second | Another project") < html.indexOf("Shop | Online store"));
});

test("file name uses the Latin name", () => {
  assert.equal(cvFileName({ name: "Taro Yamada" }), "CV_Taro_Yamada.pdf");
  assert.equal(cvFileName({ name: "山田 太郎" }), "CV.pdf");
});

test("routes: status, preview PDF, and cv.yaml through the settings editor", async () => {
  let r = await fetch(`${base}/api/resumes/cv/status`);
  assert.equal(((await r.json()) as { file: { state: string } }).file.state, "missing");
  r = await fetch(`${base}/api/resumes/cv/preview`);
  assert.equal(r.status, 409);

  writeFileSync(cvFile, EXAMPLE.replace("checked: false", "checked: true"));
  r = await fetch(`${base}/api/resumes/cv/status`);
  const st = (await r.json()) as { ready: boolean; file: { state: string } };
  assert.equal(st.file.state, "ok");
  assert.equal(st.ready, true);

  printed.length = 0;
  r = await fetch(`${base}/api/resumes/cv/preview`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.equal(r.headers.get("x-pages"), "2");
  assert.match(r.headers.get("content-disposition")!, /CV_Taro_Yamada\.pdf/);
  assert.match(printed[0], /<h1>Taro Yamada<\/h1>/);

  r = await fetch(`${base}/api/settings/files/cv`);
  assert.equal(r.status, 200);
  r = await fetch(`${base}/api/settings/files/cv`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "name: [" }) });
  assert.equal(r.status, 400);
  rmSync(cvFile);
});
