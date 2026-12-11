import assert from "node:assert/strict";
import { test } from "node:test";
import { ExtractionSchema, maskContacts, sanitizeExtraction, type Extraction, type Role } from "../src/process/extract.ts";
import { isJobList } from "../src/process/prefilter.ts";
import { applyRules } from "../src/process/rules.ts";
import { skillsFromProfile } from "../src/lib/profile.ts";
import { DUMMY_PREFS, DUMMY_PROFILE } from "./helpers.ts";

const role: Role = {
  title: "Node.js Developer",
  company: "Acme",
  exp_min: 2,
  exp_max: 4,
  location: "Noida",
  work_mode: "onsite",
  employment_type: "full-time",
  tech_stack: ["Node.js", "React", "PostgreSQL", "AWS"],
  nice_to_have: [],
  apply_url: null,
  email_refs: [],
};
const post = (roles: Partial<Role>[], o: Partial<Extraction> = {}): Extraction => ({
  is_job_post: true, is_job_seeker: false, company: "Acme", apply_url: null, summary: "Node dev",
  apply: { instructions: null, subject_format: null, details_requested: [] },
  roles: roles.map((r) => ({ ...role, ...r })), ...o,
});
const skills = skillsFromProfile(DUMMY_PROFILE);
const rules = (extraction: Extraction, text = "We are hiring", emails = ["jobs@acme.example"]) =>
  applyRules({ text, extraction, prefs: DUMMY_PREFS, skills, emails });
/** Single-role post (same cases as 008). */
const run = (r: Partial<Role>, text = "We are hiring", emails = ["jobs@acme.example"], o: Partial<Extraction> = {}) =>
  rules(post([r], o), text, emails);

test("skills come from the profile's ## Skills section", () => {
  for (const s of ["node.js", "react.js", "postgresql", "mongodb", "typescript", "rest apis"]) assert.ok(skills.includes(s), s);
  assert.ok(!skills.includes("languages"));
});

test("good match with email → matched, score = stack 3/4·50 + role 20 + exp 20 + loc 10", () => {
  const r = run({});
  assert.equal(r.status, "matched");
  assert.equal(r.score, Math.round(50 * 0.75 + 20 + 20 + 10));
  assert.match(r.matchReasons[0], /Stack: Node\.js, React, PostgreSQL \(3\/4\)/);
});

test("no email → no_email (Apply manually)", () => {
  const r = run({}, "We are hiring", []);
  assert.equal(r.status, "no_email");
  assert.ok(r.matchReasons.some((m) => /apply manually/i.test(m)));
});

test("experience: outside range filtered; '3+' in range; not stated keeps half credit", () => {
  assert.equal(run({ exp_min: 6, exp_max: 10 }).status, "filtered_out");
  assert.match(run({ exp_min: 6, exp_max: 10 }).filterReasons[0], /Needs 6–10 yrs; you accept 1–4 yrs/);
  const plus = run({ exp_min: 3, exp_max: null });
  assert.equal(plus.status, "matched");
  assert.ok(plus.matchReasons.includes("Experience in your range: 3+ yrs"));
  const none = run({ exp_min: null, exp_max: null });
  assert.equal(none.status, "matched");
  assert.equal(none.score, Math.round(37.5 + 20 + 10 + 10));
  assert.ok(none.matchReasons.includes("Experience not stated"));
});

test("location: alias match, remote, not stated, PAN India, elsewhere", () => {
  assert.ok(run({ location: "Gurugram" }).matchReasons.includes("Location: gurgaon"));
  assert.ok(run({ location: null, work_mode: "remote" }).matchReasons.includes("Remote"));
  const ns = run({ location: null, work_mode: null });
  assert.ok(ns.matchReasons.includes("Location not stated"));
  assert.equal(run({ location: "PAN India" }).status, "matched");
  const far = run({ location: "Chennai" });
  assert.equal(far.status, "filtered_out");
  assert.match(far.filterReasons.join(), /Location "Chennai" not in your locations/);
});

test("role: title match, text-only half credit, no match filtered", () => {
  assert.ok(run({ title: "Software Developer" }).matchReasons.some((m) => /Role matches/.test(m))); // alias of software engineer
  const textOnly = run({ title: "Engineer II" }, "We are hiring for our backend team");
  assert.ok(textOnly.matchReasons.some((m) => /Role mentioned in text: backend/.test(m)));
  assert.equal(run({ title: "Data Analyst" }, "Hiring a data analyst").status, "filtered_out");
});

test("flat (pre-010) reply: other_titles become roles sharing the main role's fields", () => {
  const e = ExtractionSchema.parse({ is_job_post: true, title: "QA Engineer", other_titles: ["MERN Stack Developer"], exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["React"] });
  assert.deepEqual(e.roles.map((r) => [r.title, r.location, r.exp_min]), [["QA Engineer", "Noida", 2], ["MERN Stack Developer", "Noida", 2]]);
  const r = rules(e, "Hiring QA and MERN");
  assert.equal(r.status, "matched");
  assert.equal(r.best, 1);
});

test("avoid list and must-have", () => {
  assert.match(run({}, "We are hiring a sales engineer").filterReasons.join(), /"sales" \(avoid list\)/);
  assert.equal(run({}, "We are hiring Salesforce devs").status, "matched"); // whole word
  const noMust = run({ title: "Java Backend Developer", tech_stack: ["Java", "Spring"] }, "Hiring Java backend devs");
  assert.match(noMust.filterReasons.join(), /None of your must-have skills/);
});

test("all problems are listed, not just the first", () => {
  const r = run({ exp_min: 8, exp_max: 12, location: "Chennai" });
  assert.equal(r.filterReasons.length, 2);
});

test("not a job / job seeker → not_job", () => {
  assert.equal(run({}, undefined, undefined, { is_job_post: false }).status, "not_job");
  assert.match(run({}, undefined, undefined, { is_job_post: false, is_job_seeker: true }).filterReasons[0], /looking for a job/);
});

// ---------- job lists (010) ----------
const LIST_TEXT = "Today's openings: 1. QA Intern 2. Full Stack Developer 3. Senior Java Lead. Mail hr@a.example";

test("job list: kept if ANY role fits; best role first; text fallbacks are not used for list roles", () => {
  const r = rules(
    post([
      { title: "QA Intern", employment_type: "internship", tech_stack: [] },
      { title: "Full Stack Developer", tech_stack: ["React", "Node.js"] },
      { title: "Senior Java Lead", exp_min: 8, exp_max: null, tech_stack: ["Java"] },
    ]),
    LIST_TEXT,
  );
  assert.equal(r.status, "matched");
  assert.equal(r.best, 1);
  assert.equal(r.score, 100);
  assert.ok(r.matchReasons.includes("Fits 1 of 3 roles"));
  assert.equal(r.roleResults[0].filter_reasons[0], "Internship role");
  assert.match(r.roleResults[2].filter_reasons.join(), /Needs 8\+ yrs/);
  assert.match(r.roleResults[2].filter_reasons.join(), /None of your must-have skills/);
});

test("job list: an avoid word in another line doesn't drop the post; it drops only the role that has it", () => {
  const r = rules(post([{ title: "Sales Executive", tech_stack: [] }, { title: "Backend Engineer", tech_stack: ["Node.js"] }]), "Hiring: Sales Executive; Backend Engineer");
  assert.equal(r.status, "matched");
  assert.match(r.roleResults[0].filter_reasons.join(), /"sales" \(avoid list\)/);
  // a single-role post still reads the whole text
  assert.equal(run({}, "We are hiring, sales experience a plus").status, "filtered_out");
});

test("job list: no role fits → filtered_out with a per-role summary", () => {
  const roles = Array.from({ length: 7 }, (_, i) => ({ title: `Data Analyst ${i + 1}`, tech_stack: ["Excel"] }));
  const r = rules(post(roles), "Hiring analysts");
  assert.equal(r.status, "filtered_out");
  assert.equal(r.filterReasons[0], "None of 7 roles fit");
  assert.match(r.filterReasons[1], /^Data Analyst 1: Role "Data Analyst 1" doesn't match your roles/);
  assert.equal(r.filterReasons.at(-1), "…and 2 more");
  assert.equal(r.filterReasons.length, 1 + 5 + 1);
});

test("job list: a list role with no stack passes must-have as not stated; a single-role post still checks the text", () => {
  const r = rules(post([{ title: "Full Stack Developer", tech_stack: [] }, { title: "QA", tech_stack: [] }]), "Hiring");
  assert.equal(r.status, "matched");
  assert.ok(r.roleResults[0].match_reasons.includes("Tech stack not stated"));
  assert.match(run({ title: "Backend Engineer", tech_stack: [] }, "Hiring backend, Go and Rust").filterReasons.join(), /must-have/);
});

test("per-role emails: email_refs pick the role's email; unreferenced roles have none; best prefers an emailable role", () => {
  const emails = ["a@x.example", "b@y.example"];
  const r = rules(post([{ title: "Full Stack Developer", email_refs: [] }, { title: "Node Developer", email_refs: [2], tech_stack: ["AWS"] }]), "Hiring", emails);
  assert.deepEqual(r.roleResults[0].emails, []);
  assert.deepEqual(r.roleResults[1].emails, ["b@y.example"]);
  assert.equal(r.status, "matched");
  assert.equal(r.best, 1); // lower score, but it can be emailed
  // only the fitting role lacks an email → Apply manually
  const ne = rules(post([{ title: "Full Stack Developer" }, { title: "Data Analyst", email_refs: [1] }]), "Hiring", emails);
  assert.equal(ne.status, "no_email");
  assert.ok(ne.matchReasons.includes("No email for this role: apply manually"));
  // no refs anywhere → every post email applies to every role
  const all = rules(post([{ title: "Full Stack Developer" }, { title: "Node Developer" }]), "Hiring", emails);
  assert.deepEqual(all.roleResults[1].emails, emails);
});

test("internship role check follows disable_rules", () => {
  const r = applyRules({ text: "x", extraction: post([{ title: "Node Intern" }]), prefs: { ...DUMMY_PREFS, disable_rules: ["internship"] }, skills, emails: ["a@x.example"] });
  assert.equal(r.status, "matched");
  assert.equal(run({ title: "Node Intern" }).status, "filtered_out");
});

test("isJobList: keycaps, bullets, numbers, repeated 📍 / Apply lines; not section headings", () => {
  assert.ok(isJobList("Openings\n1️⃣ Full Stack\n2️⃣ QA Intern\n3️⃣ Java"));
  assert.ok(isJobList("Roles:\n• A — Pune\n• B — Noida\n• C (Intern) — Kochi"));
  assert.ok(isJobList("🔹 1. A\n🔹 2. B\n🔹 3. C"));
  assert.ok(isJobList("EY\n📍 Noida\nApply: x\nIris\n📍 Pune\nApply: y\nDXC\n📍 Delhi\nApply: z"));
  assert.ok(!isJobList("We're hiring a Full Stack Developer\n📍 Location: Noida\n🔹 Key skills\n🔹 Good to have\nApply now"));
});

// ---------- extraction parsing ----------
test("schema is lenient with typical model output", () => {
  const e = ExtractionSchema.parse({
    is_job_post: true,
    title: "",
    other_titles: null,
    roles: "not a list",
    company: "N/A",
    exp_min: "3",
    exp_max: null,
    location: "Not mentioned",
    work_mode: "Remote",
    employment_type: "Full Time",
    tech_stack: ["React", "React", "Node.js"],
    apply_url: null,
    summary: "x",
  });
  assert.equal(e.roles.length, 1); // flat shape → one role
  const r = e.roles[0];
  assert.equal(r.title, null);
  assert.equal(e.company, null);
  assert.equal(r.exp_min, 3);
  assert.equal(r.location, null);
  assert.equal(r.work_mode, "remote");
  assert.equal(r.employment_type, "full-time");
  assert.deepEqual(r.tech_stack, ["React", "Node.js"]);
  assert.equal(e.is_job_seeker, false);
  assert.equal(ExtractionSchema.safeParse({ title: "x" }).success, false); // is_job_post is required

  const roles = ExtractionSchema.parse({
    is_job_post: true,
    company: "Acme",
    roles: [{ title: "A", email_refs: ["EMAIL2", "[EMAIL1]", 2, "x"] }, "junk", { title: "B", company: "Beta", tech_stack: null, exp_min: "N/A" }],
  }).roles;
  assert.equal(roles.length, 2);
  assert.deepEqual(roles[0].email_refs, [2, 1]);
  assert.equal(roles[0].company, "Acme"); // inherits the post's company
  assert.equal(roles[1].company, "Beta");
  assert.deepEqual(roles[1].tech_stack, []);
  assert.equal(roles[1].exp_min, null);
  assert.deepEqual(ExtractionSchema.parse({ is_job_post: false }).roles, []);
});

test("emails and phone numbers are masked before the LLM sees the text", () => {
  const m = maskContacts("Mail hr@acme.example or call +91 98765 43210 / 011-2345-6789. 2-4 yrs, 12 LPA, 2026.");
  assert.equal(m, "Mail [EMAIL1] or call [PHONE] / [PHONE]. 2-4 yrs, 12 LPA, 2026.");
  // numbered like posts.emails (lowercased, de-duplicated, in order); image names are not emails
  assert.equal(maskContacts("A: x@a.example, B: Y@b.example, again X@A.example, logo@2x.png"), "A: [EMAIL1], B: [EMAIL2], again [EMAIL1], [EMAIL]");
  assert.equal(maskContacts("Call (011) 2345 6789 or 9876543210."), "Call [PHONE] or [PHONE].");
  assert.equal(maskContacts("Budget 1,20,000 to 2,40,000; ref 2024-2025"), "Budget 1,20,000 to 2,40,000; ref 2024-2025");
});

test("apply_url is kept only if it is in the post text; seekers are never job posts", () => {
  const text = "Apply at https://acme.example/careers/42 today";
  const e = ExtractionSchema.parse({ is_job_post: true, apply_url: "https://acme.example/careers/42." });
  assert.equal(sanitizeExtraction(e, text).apply_url, "https://acme.example/careers/42");
  const fake = ExtractionSchema.parse({ is_job_post: true, apply_url: "https://invented.example/jobs" });
  assert.equal(sanitizeExtraction(fake, text).apply_url, null);
  const seeker = ExtractionSchema.parse({ is_job_post: true, is_job_seeker: true });
  assert.equal(sanitizeExtraction(seeker, text).is_job_post, false);
  const withRoles = ExtractionSchema.parse({ is_job_post: true, roles: [{ title: "A", apply_url: "https://acme.example/careers/42", email_refs: [1, 3] }, { title: "B", apply_url: "https://made.up/x" }] });
  const clean = sanitizeExtraction(withRoles, `${text} mail a@acme.example`);
  assert.equal(clean.roles[0].apply_url, "https://acme.example/careers/42");
  assert.equal(clean.roles[1].apply_url, null);
  assert.deepEqual(clean.roles[0].email_refs, [1]); // the post has only one email
});

test("prompt asks for roles and tells the model recruiter lists are job posts", async () => {
  const { buildScreenPrompt, SYSTEM_PROMPT } = await import("../src/process/extract.ts");
  assert.match(SYSTEM_PROMPT, /"roles"/);
  assert.match(SYSTEM_PROMPT, /even when they open with a question like "Looking for a new opportunity\?"/);
  assert.match(buildScreenPrompt(["Looking for a new opportunity? Openings: x@a.example"]), /\[EMAIL1\]/);
});

test("045: a screening batch numbers posts P1…Pn, masks emails per post, and asks for every id", async () => {
  const { buildScreenPrompt, SYSTEM_PROMPT } = await import("../src/process/extract.ts");
  assert.doesNotMatch(SYSTEM_PROMPT, /^---/, "the skill's frontmatter isn't sent");
  assert.match(SYSTEM_PROMPT, /"posts": \[/);
  const p = buildScreenPrompt(["Mail a@x.example", "Mail b@y.example or c@z.example"]);
  assert.match(p, /=== POST P1 ===\n"""\nMail \[EMAIL1\]\n"""/);
  assert.match(p, /=== POST P2 ===\n"""\nMail \[EMAIL1\] or \[EMAIL2\]\n"""/, "numbering restarts in every post");
  assert.match(p, /one entry for each of these 2 post\(s\): P1, P2\.$/);
  assert.ok(!p.includes("@"));
});

test("022 routing of fitting posts: email only → matched, phone (with or without email) → phone, neither → no_email", () => {
  const go = (emails: string[], phones: string[], o: Partial<Extraction> = {}) =>
    applyRules({ text: "We are hiring", extraction: post([{}], o), prefs: DUMMY_PREFS, skills, emails, phones });
  assert.equal(go(["jobs@acme.example"], []).status, "matched");
  const both = go(["jobs@acme.example"], ["+91 98765 43210"]);
  assert.equal(both.status, "phone");
  assert.ok(both.matchReasons.includes("HR phone + email: call and email"));
  const only = go([], ["+91 98765 43210"], { apply_url: "https://acme.example/apply" });
  assert.equal(only.status, "phone");
  assert.ok(only.matchReasons.includes("HR phone, no email: call"));
  assert.equal(go([], []).status, "no_email");
  // a post that doesn't fit stays filtered out, phone or not
  assert.equal(applyRules({ text: "x", extraction: post([{ exp_min: 10, exp_max: 12 }]), prefs: DUMMY_PREFS, skills, emails: [], phones: ["+91 98765 43210"] }).status, "filtered_out");
});
