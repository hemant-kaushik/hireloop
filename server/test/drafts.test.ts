// 012 drafts: template rendering, resume choice, greeting, privacy of the drafting prompt, the re-contact rule,
// and the review API (edit / resume swap / regenerate / approve / reject / reopen). Dummy data + a fake LLM only.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile, useFakeModel } from "./helpers.ts";

const CONTACT = `## Contact
- Email: test.candidate@example.com
- Phone: +91 90000 00000
- LinkedIn: https://www.linkedin.com/in/test-candidate
- GitHub: https://github.com/test-candidate

`;
const PROFILE = DUMMY_PROFILE.replace("## Summary", `${CONTACT}## Summary`);

const EMAIL_YAML = `
title: Software Developer
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FULLSTACK123/view
    match: [full stack, react, node]
    relevant_experience: "2 years"
  - name: AI
    link: https://drive.google.com/file/d/AI456/view
    match: [llm, rag, genai]
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  I hope you're doing well.

  {{intro}}

  {{highlights}}

  Profile Summary
  Total Relevant Experience: {{relevant_experience}}

  Resume:
  {{resume_link}}

  Thank you for your time!

  {{signature}}
`;

writeProfile();
writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
const emailFile = path.join(profileDir, "email.yaml");

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { startProcessing, runState, movePhoneLeads } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT, profileForLlm, checkClaims } = await import("../src/prepare/draft-prompt.ts");
const { greetingFromEmail, pickResume, renderTemplate, setGreeting, signatureFor, pendingDraftIds } = await import("../src/prepare/drafts.ts");
const { validateEmailSettings } = await import("../src/lib/email-settings.ts");
const { contactFromProfile, checkProfile } = await import("../src/lib/profile.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;

// ---------- pure helpers ----------

test("021 greeting: the first name in the HR email address, else empty (→ 'Hi,')", () => {
  const g = (e: string, o = {}) => greetingFromEmail(e, o);
  // a name in the address
  assert.equal(g("priya.sharma@acme.com"), "Priya");
  assert.equal(g("PRIYA_sharma92@acme.com"), "Priya");
  assert.equal(g("hr.priya@acme.com"), "Priya");
  assert.equal(g("priya@acme.com"), "Priya");
  assert.equal(g("shweta.k@gmail.com"), "Shweta");
  assert.equal(g("rahul+jobs@gmail.com"), "Rahul");
  // one word: a name written in the post (or the author) that the address starts with
  assert.equal(g("priyasharma@acme.com", { text: "Send your CV to Priya Sharma at priyasharma@acme.com" }), "Priya");
  assert.equal(g("ankitverma@gmail.com", { author: "Ankit Verma" }), "Ankit");
  // no name: generic, company, tech words, initial + surname, too long to split
  for (const e of [
    "hr@acme.com", "careers@acme.com", "talent.acquisition@acme.com", "hrteam@acme.com", "hr.recruitment@acme.co.in", "jobs2024@acme.com",
    "acme@acme.com", "node@list.example", "react.jobs@acme.com", "a.sharma@acme.com", "psharma@acme.com",
    "nkumar@acme.com", "priyasharma@acme.com", "info@acme.in", "", "not-an-email",
  ]) assert.equal(g(e), "", e);
  assert.equal(g("careers.acme@gmail.com", { company: "Acme Technologies" }), ""); // the company's name isn't a person
  // the LinkedIn poster's name is never used on its own
  assert.equal(g("hr@acme.com", { author: "Divya Sharma", text: "Mail Divya at hr@acme.com" }), "");
});

test("021 empty greeting renders 'Hi,'; setGreeting swaps it; signature has no links", () => {
  const v = (hr: string) => ({ hr_name: hr, my_name: "A", role: "Dev", company: "", intro: "", highlights: "", details: "", relevant_experience: "", resume_stack: "", resume_link: "x", resume_attached: "", signature: "" });
  assert.equal(renderTemplate("Hi {{hr_name}},\n\nBody", v("")), "Hi,\n\nBody");
  assert.equal(renderTemplate("Hi {{hr_name}},\n\nBody", v("Priya")), "Hi Priya,\n\nBody");
  assert.equal(renderTemplate("**Core Stack:** {{resume_stack}}\nNext", v("")), "Next"); // other empty placeholders still drop their line
  assert.equal(setGreeting("Hi,\n\nBody", "", "Priya"), "Hi Priya,\n\nBody");
  assert.equal(setGreeting("Hi Priya,\n\nBody", "Priya", ""), "Hi,\n\nBody");
  assert.equal(setGreeting("Hello Priya!\nx", "Priya", "Neha"), "Hello Neha!\nx");
  const c = { name: "A B", email: "a@b.c", phone: "+91 1", linkedin: "https://linkedin.com/in/x", github: "https://github.com/x" };
  assert.equal(signatureFor(c, "Software Developer"), "A B\nSoftware Developer\n+91 1");
});

test("resume: most match words in title + stack; ties → the first", () => {
  const rs = [
    { name: "Full stack", link: "x", match: ["full stack", "react", "node"], relevant_experience: null, stack: null },
    { name: "AI", link: "y", match: ["llm", "rag"], relevant_experience: null, stack: null },
  ];
  assert.equal(pickResume(rs, { title: "AI Engineer", tech_stack: ["Python", "LLM", "RAG"] }).name, "AI");
  assert.equal(pickResume(rs, { title: "Full Stack Developer", tech_stack: ["Node.js", "LLM"] }).name, "Full stack");
  assert.equal(pickResume(rs, { title: "Java Developer", tech_stack: [] }).name, "Full stack");
});

test("template: placeholders filled, a line with an empty placeholder is dropped", () => {
  const v = { hr_name: "Divya", my_name: "T C", role: "SDE", company: "", intro: "I'm T C.", highlights: "Built things.", details: "", relevant_experience: "", resume_stack: "", resume_link: "L", resume_attached: "", signature: "T C" };
  const out = renderTemplate("Hi {{hr_name}},\n\n{{intro}}\nAt {{company}}\nRelevant: {{relevant_experience}}\n\n\nResume: {{resume_link}}", v);
  assert.equal(out, "Hi Divya,\n\nI'm T C.\n\nResume: L");
});

test("drafting prompt input: no contact section, no name, no emails/phones/links", () => {
  const t = profileForLlm(PROFILE.replace("# Test Candidate", "# Test Candidate\nTest Candidate likes Node."), "Test Candidate");
  for (const bad of ["test.candidate@example.com", "90000", "linkedin.com", "github.com", "Test Candidate", "## Contact"]) assert.ok(!t.includes(bad), bad);
  assert.match(t, /\[MY_NAME\] likes Node\./);
  assert.match(t, /## Skills/);
});

test("claim check: stack terms and numbers that aren't in profile.md are flagged", () => {
  const w = checkClaims({ intro: "I'm [MY_NAME], a Node.js developer.", highlights: "I built Kafka pipelines and cut latency by 73% at Example Co." }, PROFILE, ["Node.js", "Kafka"]);
  assert.deepEqual(w.length, 2);
  assert.match(w[0], /Kafka/);
  assert.match(w[1], /73/);
  assert.deepEqual(checkClaims({ intro: "I'm [MY_NAME], a Node.js and React developer.", highlights: "I build Node.js and React apps with PostgreSQL." }, PROFILE, ["Node.js"]), []);
});

test("contact + email.yaml validation", () => {
  assert.deepEqual(contactFromProfile(PROFILE), {
    name: "Test Candidate", email: "test.candidate@example.com", phone: "+91 90000 00000",
    linkedin: "https://www.linkedin.com/in/test-candidate", github: "https://github.com/test-candidate",
  });
  const bad = validateEmailSettings({ resumes: [{ name: "A", link: "https://drive.google.com/file/d/YOUR_FILE_ID/view" }], subject: "Hi {{nope}}", body: "x" });
  assert.ok(!bad.settings);
  assert.match(bad.errors.join(" "), /still the example/);
  assert.match(bad.errors.join(" "), /\{\{nope\}\}/);
  const good = validateEmailSettings({ resumes: [{ name: "A", link: "https://drive.google.com/file/d/X/view" }], subject: "For {{role}} | {{my_name}}", body: "{{resume_link}}\n{{signature}}" });
  assert.deepEqual(good.warnings, ["No `followup:` block, so follow-ups are off (see email.example.yaml)."]);
  const fu = (body: string) => validateEmailSettings({ resumes: [{ name: "A", link: "https://drive.google.com/file/d/X/view" }], subject: "x", body: "{{resume_link}} {{signature}}", followup: { body } });
  assert.deepEqual(fu("Hi {{hr_name}}, following up on {{role}}. {{resume_link}}").settings?.followup, { after_working_days: 5, body: "Hi {{hr_name}}, following up on {{role}}. {{resume_link}}" });
  assert.match(fu("{{intro}}").errors.join(), /follow-ups use your text only/);
  assert.match(validateEmailSettings({ resumes: [{ name: "A", link: "https://drive.google.com/file/d/X/view" }], subject: "x", body: "{{resume_link}} {{signature}} }}" }).warnings.join(), /Stray/);
});

// ---------- pipeline + API ----------

const role = (o: Record<string, unknown>) => ({
  title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React"], email_refs: [], ...o,
});
const extractReply: Record<string, unknown> = {
  "[T:one]": { is_job_post: true, company: "Example Labs", summary: "Full stack role on a SaaS product.", roles: [role({})] },
  "[T:same]": { is_job_post: true, roles: [role({ title: "Backend Developer" })] },
  "[T:call]": { is_job_post: true, company: "Call Labs", roles: [role({})] }, // 022: phone only
  "[T:list]": {
    is_job_post: true,
    roles: [role({ title: "Node.js Developer", email_refs: [1] }), role({ title: "MERN Developer", email_refs: [2] }), role({ title: "Sales Executive", tech_stack: [] })],
  },
};
const draftPrompts: string[] = [];
let failDrafts = false;
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ system, prompt }) {
    if (system === DRAFT_SYSTEM_PROMPT) {
      draftPrompts.push(prompt);
      if (failDrafts) throw new Error("boom");
      const hinted = /asks: (.+)/.exec(prompt)?.[1];
      return JSON.stringify({
        intro: "I'm [MY_NAME], a full stack developer building Node.js and React applications with PostgreSQL.",
        highlights: `In my current role, I've built Node.js and React apps on PostgreSQL and MongoDB.${hinted ? " (shorter)" : ""}`,
      });
    }
    const tag = Object.keys(extractReply).find((t) => prompt.includes(t));
    if (!tag) throw new Error("unknown post");
    return JSON.stringify(extractReply[tag]);
  },
};

let base = "";
let close: () => void;
const ids: Record<string, number> = {};

async function run(opts = {}) {
  startProcessing(500, opts);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  return runState();
}

before(async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestPosts([
    { key: "ck:draft-one-00000000001", author: "Divya Sharma", text: "[T:one] We're hiring a Full Stack Developer at Example Labs, Noida, 2-4 yrs. Mail hr@labs.example or call 98765 43210" },
    { key: "ck:draft-same-0000000002", author: "Example Careers", text: "[T:same] We're hiring a Backend Developer, Noida, 2-4 yrs. Send CV to hr@labs.example" },
    { key: "ck:draft-list-0000000003", author: "Ravi Kumar", text: "[T:list] Hiring now:\n1. Node.js Developer — node@list.example\n2. MERN Developer — react@list.example\n3. Sales Executive" },
  ]);
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) ids[/\[T:(\w+)\]/.exec(r.text)![1]] = r.id;
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test("without email.yaml: Process still runs, drafting is skipped with a note, Setup shows the file missing", async () => {
  rmSync(emailFile, { force: true });
  const s = await run();
  assert.deepEqual([s.counts.matched, s.counts.phone], [2, 1]); // 022: "one" has an HR phone → Phone tab (still emailed)
  assert.equal(s.lastError, null); // 025: nothing is drafted before you accept
  assert.equal(pendingDraftIds().length, 0);
  db.exec("UPDATE posts SET decision = 'accepted' WHERE status IN ('matched', 'phone')");
  const s2 = await run({ draftsOnly: true });
  assert.match(s2.lastError ?? "", /Drafts skipped for 3 accepted post\(s\): profile\/email\.yaml is missing/);
  assert.equal(draftPrompts.length, 0);
  const p = checkProfile();
  assert.equal(p.files.email.state, "missing");
  assert.equal(p.ready, true); // email.yaml doesn't block Phase 2
});

test("Draft them: best role, its own email, resume link, greeting, signature, other fitting roles, prompt privacy", async () => {
  writeFileSync(emailFile, EMAIL_YAML);
  const { status } = await call("POST", "/api/drafts/run");
  assert.equal(status, 202);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(draftPrompts.length, 3); // all three were "drafted"-eligible when the run started (none approved yet)

  const { body } = await call("GET", "/api/drafts?status=drafted");
  assert.equal(body.from, "test.candidate@example.com");
  assert.deepEqual(body.resumes.map((r: any) => r.name), ["Full stack", "AI"]);
  const one = body.drafts.find((d: any) => d.post_id === ids.one);
  assert.equal(one.to_email, "hr@labs.example");
  assert.equal(one.subject, "Application for Full Stack Developer | Test Candidate");
  assert.match(one.body, /^Hi,\n\nI hope you're doing well\.\n\nI'm Test Candidate, a full stack developer/); // 021: hr@ has no name; the poster (Divya) isn't used
  assert.match(one.body, /Total Relevant Experience: 2 years\n\nResume:\nhttps:\/\/drive\.google\.com\/file\/d\/FULLSTACK123\/view/);
  assert.match(one.body, /Test Candidate\nSoftware Developer\n\+91 90000 00000$/); // 021: no LinkedIn/GitHub
  assert.deepEqual(one.post.phones, ["+91 98765 43210"]); // 021: the HR phone, for calling
  // 022 Phone tab: a fitting post with an HR phone; it has an email too, so it was drafted above.
  // 025: once accepted it leaves 📞 Phone for Accepted.
  const tabs = (await call("GET", "/api/posts?status=accepted")).body;
  assert.deepEqual([tabs.counts.phone, tabs.counts.accepted], [0, 3]);
  const phonePost = tabs.posts.find((p: any) => p.id === ids.one);
  assert.equal(phonePost.status, "phone");
  assert.deepEqual(phonePost.job.match_reasons.slice(-1), ["HR phone + email: call and email"]);
  assert.deepEqual(phonePost.drafts.map((d: any) => d.status), ["drafted"]);
  assert.deepEqual(one.warnings, []);
  assert.equal(one.job.company, "Example Labs");

  const list = body.drafts.find((d: any) => d.post_id === ids.list);
  assert.equal(list.role_title, "Node.js Developer");
  assert.equal(list.to_email, "node@list.example");
  assert.match(list.body, /^Hi,/); // node@ is a mailbox, not a name
  assert.deepEqual(list.other_roles.map((r: any) => [r.title, r.emails, r.same_email, r.draft]), [["MERN Developer", ["react@list.example"], false, null]]);

  // Privacy: the drafting prompt never contains the post text, author, HR email, phone or the owner's name/contact.
  for (const p of draftPrompts) {
    for (const bad of ["hr@labs.example", "98765", "Divya", "Ravi", "test.candidate@example.com", "90000", "Test Candidate", "[T:"]) assert.ok(!p.includes(bad), bad);
    assert.match(p, /Role: /);
  }
  const events = (await call("GET", `/api/posts/${ids.one}`)).body.events.map((e: any) => e.type);
  assert.ok(events.includes("draft_created"));
  const posts = (await call("GET", "/api/posts?status=accepted")).body.posts;
  assert.deepEqual(posts.find((p: any) => p.id === ids.one).drafts.map((d: any) => d.status), ["drafted"]);
});

test("approve → the other draft to the same address can't be approved; a new draft to it is skipped", async () => {
  const drafts = (await call("GET", "/api/drafts?status=drafted")).body.drafts;
  const one = drafts.find((d: any) => d.post_id === ids.one);
  const same = drafts.find((d: any) => d.post_id === ids.same);
  assert.equal((await call("POST", `/api/drafts/${one.id}/approve`)).body.draft.status, "approved");
  const blocked = await call("POST", `/api/drafts/${same.id}/approve`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Another email to hr@labs\.example is already approved \(post #\d+/);

  // Reject it, and drafting that post again is now skipped with no LLM call.
  await call("POST", `/api/drafts/${same.id}/reject`);
  db.prepare("DELETE FROM drafts WHERE id = ?").run(same.id);
  const before = draftPrompts.length;
  const again = await call("POST", "/api/drafts", { post_id: ids.same });
  assert.equal(again.body.draft.status, "skipped");
  assert.match(again.body.draft.skip_reason, /already approved/);
  assert.equal(draftPrompts.length, before);

  // Reopen the approved one → the skipped one can be drafted for real.
  assert.equal((await call("POST", `/api/drafts/${one.id}/reopen`)).body.draft.status, "drafted");
  const real = await call("POST", "/api/drafts", { post_id: ids.same });
  assert.equal(real.body.draft.status, "drafted");
  assert.equal(draftPrompts.length, before + 1);
  assert.equal((await call("POST", "/api/drafts", { post_id: ids.same })).status, 409); // already drafted
});

test("edit, resume swap, regenerate with a hint, draft another role of a list", async () => {
  const drafts = (await call("GET", "/api/drafts?status=drafted")).body.drafts;
  const one = drafts.find((d: any) => d.post_id === ids.one);

  // Not edited yet: switching the resume re-renders (the AI resume has no relevant_experience → that line goes).
  let d = (await call("PUT", `/api/drafts/${one.id}`, { resume: "AI" })).body.draft;
  assert.equal(d.resume, "AI");
  assert.match(d.body, /AI456/);
  assert.ok(!d.body.includes("Total Relevant Experience"));

  // Edited by hand: switching swaps only the link and keeps the edit.
  d = (await call("PUT", `/api/drafts/${one.id}`, { body: `${d.body}\nP.S. Available immediately.` })).body.draft;
  assert.equal(d.edited, true);
  d = (await call("PUT", `/api/drafts/${one.id}`, { resume: "Full stack" })).body.draft;
  assert.match(d.body, /FULLSTACK123[\s\S]*P\.S\. Available immediately\.$/);

  assert.equal((await call("PUT", `/api/drafts/${one.id}`, { to_email: "not an email" })).status, 400);
  assert.equal((await call("PUT", `/api/drafts/${one.id}`, { subject: "  " })).status, 400);

  const before = draftPrompts.length;
  d = (await call("POST", `/api/drafts/${one.id}/regenerate`, { hint: "make it shorter" })).body.draft;
  assert.equal(draftPrompts.length, before + 1);
  assert.match(draftPrompts.at(-1)!, /The candidate asks: make it shorter/);
  assert.equal(d.edited, false);
  assert.equal(d.hint, "make it shorter");
  assert.ok(!d.body.includes("P.S."));

  const list = drafts.find((x: any) => x.post_id === ids.list);
  const other = await call("POST", "/api/drafts", { post_id: ids.list, role_index: list.other_roles[0].index });
  assert.equal(other.body.draft.to_email, "react@list.example");
  assert.equal(other.body.draft.role_title, "MERN Developer");
  assert.equal((await call("POST", "/api/drafts", { post_id: ids.list, role_index: 2 })).status, 400); // Sales doesn't fit
  assert.equal((await call("GET", "/api/drafts?status=drafted")).body.drafts.find((x: any) => x.id === list.id).other_roles[0].draft.status, "drafted");
});

test("reject / reopen, LLM failure keeps the post matched with no draft, counts", async () => {
  const d = (await call("GET", "/api/drafts?status=drafted")).body.drafts[0];
  assert.equal((await call("POST", `/api/drafts/${d.id}/reject`)).body.draft.status, "rejected");
  assert.equal((await call("POST", `/api/drafts/${d.id}/reject`)).status, 409);
  assert.equal((await call("POST", `/api/drafts/${d.id}/reopen`)).body.draft.status, "drafted");
  assert.equal((await call("POST", "/api/drafts/99999/approve")).status, 404);

  db.prepare("DELETE FROM drafts WHERE post_id = ?").run(ids.one);
  failDrafts = true;
  const r = await call("POST", "/api/drafts", { post_id: ids.one });
  failDrafts = false;
  assert.equal(r.status, 502);
  const { body } = await call("GET", "/api/drafts?status=all");
  assert.equal(body.pending, 1);
  assert.equal(body.counts.drafted, 3);
});

test("015: Re-apply with max_post_age_days drops an old post and retires its unsent drafts", async () => {
  db.prepare("UPDATE posts SET posted_label = '3w' WHERE id = ?").run(ids.list);
  db.prepare("UPDATE posts SET posted_label = '2d' WHERE id = ?").run(ids.same);
  writeProfile({ ...DUMMY_PREFS, max_post_age_days: 7 });
  writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
  assert.equal((await call("POST", "/api/process/reapply")).status, 200);

  const post = (await call("GET", `/api/posts/${ids.list}`)).body;
  assert.equal(post.post.status, "rejected_prefilter");
  assert.equal(post.post.reject_reason, "Posted 3w ago (older than 7 days)");
  assert.ok(post.events.some((e: any) => e.type === "draft_retired"));
  const rejected = (await call("GET", "/api/drafts?status=rejected")).body.drafts.filter((d: any) => d.post_id === ids.list);
  assert.ok(rejected.length >= 1);
  assert.match(rejected[0].skip_reason, /^Post is now rejected prefilter: Posted 3w ago/);
  assert.equal((await call("GET", `/api/posts/${ids.same}`)).body.post.status, "matched"); // 2d: kept

  // Back to review is allowed, but approving waits until the post matches again.
  assert.equal((await call("POST", `/api/drafts/${rejected[0].id}/reopen`)).body.draft.status, "drafted");
  const r = await call("POST", `/api/drafts/${rejected[0].id}/approve`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /now rejected prefilter/);
  writeProfile();
  writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
});

test("022: a phone-only post gets no email draft; older matched / Apply-manually posts with a phone move to Phone at startup", async () => {
  resetGatewayState(); // an earlier test made the fake provider fail, which leaves it cooling down
  ingestPosts([{ key: "ck:draft-call-0000000004", author: "Neha Gupta", text: "[T:call] Hiring a Full Stack Developer, Noida, 2-4 yrs. Call 91234 56789" }]);
  const callId = (db.prepare("SELECT id FROM posts WHERE text LIKE '[T:call]%'").get() as { id: number }).id;
  startProcessing(500);
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((db.prepare("SELECT status FROM posts WHERE id = ?").get(callId) as { status: string }).status, "phone");
  assert.ok(!pendingDraftIds().includes(callId)); // no email → nothing to draft
  const r = await call("POST", "/api/drafts", { post_id: callId });
  assert.equal(r.status, 400);

  // A post decided before 022: Apply manually with a phone → Phone, logged.
  db.prepare("UPDATE posts SET status = 'no_email' WHERE id = ?").run(callId);
  assert.equal(movePhoneLeads(), 1);
  assert.equal((db.prepare("SELECT status FROM posts WHERE id = ?").get(callId) as { status: string }).status, "phone");
  assert.ok((await call("GET", `/api/posts/${callId}`)).body.events.some((e: any) => e.type === "phone_lead"));
  assert.equal(movePhoneLeads(), 0); // once
});

test("045: Claude off → Draft answers 503 with the reason; the Process run's drafting step waits, nothing is lost", async () => {
  const { pendingDraftIds } = await import("../src/prepare/drafts.ts");
  db.prepare("DELETE FROM drafts WHERE post_id = ?").run(ids.one);
  db.prepare("UPDATE posts SET decision = 'accepted' WHERE id = ?").run(ids.one);
  const before = pendingDraftIds().length;
  assert.ok(before >= 1);
  process.env.CLAUDE_ENABLED = "false";
  try {
    const r = await call("POST", "/api/drafts", { post_id: ids.one });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /Claude is turned off/);
    const st = await run({ draftsOnly: true });
    assert.match(st.stoppedReason ?? "", /^Drafts wait: Claude is turned off/);
    assert.equal(pendingDraftIds().length, before, "the accepted posts still wait for a draft");
  } finally {
    delete process.env.CLAUDE_ENABLED;
  }
  const st = await run({ draftsOnly: true });
  assert.equal(st.stoppedReason, null);
  assert.equal(pendingDraftIds().length, 0);
});

test("046: Ready segments: review / queue / done list the right drafts, with counts", async () => {
  const all = (await call("GET", "/api/drafts?status=all")).body.drafts as { id: number; status: string }[];
  const group = { review: ["drafted"], queue: ["approved", "sending", "failed"], done: ["sent", "test_sent", "skipped"] } as Record<string, string[]>;
  for (const [g, statuses] of Object.entries(group)) {
    const r = (await call("GET", `/api/drafts?status=${g}`)).body;
    const want = all.filter((d) => statuses.includes(d.status)).map((d) => d.id).sort();
    assert.deepEqual(r.drafts.map((d: { id: number }) => d.id).sort(), want, g);
    assert.equal(r.counts[g], want.length, `${g} count`);
  }
});
