// 050 step 2: tailoring the English CV. The committed example file is the test data (no real person).
// This file covers the prompt, the schema, apply and the claim check; the worker and attachments come in later tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { cleanup, writeProfile } from "./helpers.ts";

writeProfile();
after(() => cleanup());

const EXAMPLE = readFileSync(path.join(import.meta.dirname, "../../profile/cv.example.yaml"), "utf8");
const TWO = `
  - id: second
    name: Second | Another project
    duties: [Built a Go service handling 200 requests a second.]
    tech: [Go]
personal_projects: []`;
const { cvContentStatus } = await import("../src/prepare/resume/cv-source.ts");
const { baseCvDoc } = await import("../src/prepare/resume/cv-render.ts");
const { applyCvChoices, baseCvChoices, buildCvPrompt, checkCvClaims, CV_SYSTEM_PROMPT, CvChoicesSchema } = await import("../src/prepare/resume/cv-tailor.ts");

const s = cvContentStatus(EXAMPLE.replace("personal_projects: []", TWO)).source!;
const job = {
  title: "Backend Engineer", company: "Acme Payments", summary: "Node.js APIs for a payments product",
  tech_stack: ["Node.js", "Kafka"], nice_to_have: ["AWS"], exp_min: 2, exp_max: 5,
  text: "Acme Payments is hiring. Email jobs@acme.example or call +1 555 123 4567.",
};
const good = {
  summary: "Backend-leaning full-stack engineer building web applications with Node.js and React. {{experience}} of experience.",
  highlights: ["Shop: designed and built an online store from scratch, now used by 3 teams."],
  project_order: ["second", "shop"],
  self_pr: [{ title: "I can own a feature from the screen to the database", text: "For {{experience}} I have built web applications used by real businesses." }],
  changes: ["Put the backend first."],
  gaps: ["Kafka"],
};

test("the skill loads, and the prompt has the job and career facts but never the name or contact details", () => {
  assert.match(CV_SYSTEM_PROMPT, /Use ONLY facts in the CV source/);
  const p = buildCvPrompt(s, job, "Lead with the backend work");
  assert.match(p, /Backend Engineer/);
  assert.match(p, /"id":"second"/);
  assert.match(p, /Lead with the backend work/);
  for (const secret of ["Taro Yamada", "you@example.com", "+91-0000000000", "linkedin.com/in/your-handle", "github.com/your-handle", "Example City, India\""]) {
    assert.ok(!p.includes(secret), `prompt contains ${secret}`);
  }
  assert.ok(!p.includes("jobs@acme.example") && !p.includes("555 123 4567"), "job contacts are masked");
});

test("the schema trims and caps, and tolerates nulls", () => {
  const c = CvChoicesSchema.parse({
    summary: "  **Bold**  text ", highlights: ["a", "", "b", "c", "d", "e"], project_order: ["x", "x", " y "],
    self_pr: [{ title: "t", text: "" }, { title: "t2", text: "x" }], changes: null, gaps: undefined,
  });
  assert.equal(c.summary, "Bold text");
  assert.deepEqual(c.highlights, ["a", "b", "c", "d"]);
  assert.deepEqual(c.project_order, ["x", "y"]);
  assert.deepEqual(c.self_pr, [{ title: "t2", text: "x" }]);
  assert.deepEqual(c.changes, []);
  assert.equal(CvChoicesSchema.parse({}).summary, "");
});

test("apply: empty fields keep the file's text, unknown project ids are dropped", () => {
  const doc = applyCvChoices(s, CvChoicesSchema.parse({ ...good, project_order: ["nope", "second"] }));
  assert.deepEqual(doc.project_order, ["second"]);
  assert.equal(doc.summary, good.summary);
  const empty = applyCvChoices(s, CvChoicesSchema.parse({ project_order: ["nope"] }));
  assert.deepEqual(empty, baseCvDoc(s));
  assert.deepEqual(applyCvChoices(s, baseCvChoices(s)), baseCvDoc(s));
});

test("claim check: honest rewording passes", () => {
  assert.deepEqual(checkCvClaims(s, applyCvChoices(s, CvChoicesSchema.parse(good)), job), []);
});

test("claim check: new numbers, stuffed tech, unknown names, the company, links and markers are flagged", () => {
  const bad = applyCvChoices(s, CvChoicesSchema.parse({
    ...good,
    summary: "Engineer with 5 years of Kafka and Terraform. {{experience}} of experience.",
    highlights: ["Shop: used by 40 teams at Acme Payments.", "See https://example.com", "Results [To fill]"],
    self_pr: [{ title: "Owner", text: "I led the Zephyr migration." }],
  }));
  const w = checkCvClaims(s, bad, job);
  const all = w.join("\n");
  assert.match(all, /Summary: number\(s\) 5 aren't in cv\.yaml/);
  assert.match(all, /Summary: .*kafka.*terraform|Summary: .*Kafka.*Terraform/i);
  assert.match(all, /Key achievement 1: number\(s\) 40/);
  assert.match(all, /Key achievement 1: names the hiring company \(Acme Payments\)/);
  assert.match(all, /Key achievement 2: contains a link/);
  assert.match(all, /Key achievement 3: contains an unfinished marker/);
  assert.match(all, /About me 1: Zephyr isn't in cv\.yaml/);
});

test("claim check: numbers inside names (JLPT N5) don't allow the bare number", () => {
  const withN5 = cvContentStatus(EXAMPLE).source!; // activities mention JLPT N5
  const doc = { ...baseCvDoc(withN5), summary: "Engineer with 5 years of Node.js." };
  assert.match(checkCvClaims(withN5, doc, job).join("\n"), /number\(s\) 5/);
});
