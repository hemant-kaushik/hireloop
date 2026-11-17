// 013 sending: send window, Gmail error handling, the queue (dry run → test_sent, real → sent + contacts),
// pause, daily cap, gap, re-contact re-check, failures/retry, crash recovery, and Apply-manually notes.
// Fake transport + fake LLM only: nothing leaves this machine.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

// Set before any app module loads: server/.env never overrides variables that are already set,
// so the owner's real Gmail settings can't leak into tests.
process.env.GMAIL_USER = "test.candidate@example.com";
process.env.GMAIL_APP_PASSWORD = "dummy dummy dummy dummy";

const { toHtml } = await import("../src/lib/email-format.ts");
const { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile } = await import("./helpers.ts");

const PROFILE = DUMMY_PROFILE.replace("## Summary", `## Contact\n- Email: test.candidate@example.com\n- Phone: +91 90000 00000\n\n## Summary`);
const EMAIL_YAML = `
title: Software Developer
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FULLSTACK123/view
    match: [full stack, node]
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},

  {{intro}}

  {{highlights}}

  Resume: {{resume_link}}

  {{signature}}
`;
const send = (o: Record<string, unknown> = {}) => ({
  daily_cap: 2, gap_seconds: [10, 20], recontact_after_days: 30, dry_run: true,
  days: ["mon", "tue", "wed", "thu", "fri"], hours: ["09:30", "18:30"], timezone: "Asia/Kolkata", ...o,
});
const setPrefs = (o: Record<string, unknown> = {}) => {
  writeProfile({ ...DUMMY_PREFS, send: send(o) });
  writeFileSync(path.join(profileDir, "profile.md"), PROFILE); // writeProfile resets it
};
setPrefs();
writeFileSync(path.join(profileDir, "email.yaml"), EMAIL_YAML);

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/routes/ingest.ts");
const { startProcessing, runState } = await import("../src/pipeline/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
const { DRAFT_SYSTEM_PROMPT, NOTE_SYSTEM_PROMPT } = await import("../src/pipeline/draft-prompt.ts");
const { isOpen, nextOpen, label, startOfDay } = await import("../src/send/window.ts");
const { classify, setTransportForTest } = await import("../src/send/mailer.ts");
const { tick, sendStatus, recoverInterrupted, resetSenderForTest, pauseSending, resumeSending } = await import("../src/send/sender.ts");
const { validatePreferences } = await import("../src/lib/profile.ts");
const { db } = await import("../src/db/index.ts");
type Provider = import("../src/llm/providers.ts").Provider;
type OutMail = import("../src/send/mailer.ts").OutMail;

// Fixed instants (Asia/Kolkata = UTC+5:30).
const MON_1000 = Date.parse("2026-11-16T04:30:00Z"); // Monday 10:00 IST
const MON_0929 = Date.parse("2026-11-16T03:59:00Z"); // Monday 09:29 IST
const MON_1830 = Date.parse("2026-11-16T13:00:00Z"); // Monday 18:30 IST (closed: end is exclusive)
const FRI_1900 = Date.parse("2026-11-20T13:30:00Z"); // Friday 19:00 IST
const SAT_1100 = Date.parse("2026-11-21T05:30:00Z"); // Saturday 11:00 IST
const WIN = { days: ["mon", "tue", "wed", "thu", "fri"], hours: ["09:30", "18:30"] as [string, string], timezone: "Asia/Kolkata" };

test("send window: Mon–Fri 09:30–18:30 IST", () => {
  assert.equal(isOpen(WIN, MON_1000), true);
  assert.equal(isOpen(WIN, MON_0929), false);
  assert.equal(isOpen(WIN, MON_1830), false);
  assert.equal(isOpen(WIN, SAT_1100), false);
  assert.equal(label(WIN, nextOpen(WIN, FRI_1900)!), "Mon 09:30");
  assert.equal(nextOpen(WIN, FRI_1900), Date.parse("2026-11-23T04:00:00Z"));
  assert.equal(nextOpen(WIN, MON_0929), Date.parse("2026-11-16T04:00:00Z"));
  assert.equal(startOfDay(WIN, MON_1000), Date.parse("2026-11-15T18:30:00Z")); // IST midnight
});

test("preferences: send window defaults and validation", () => {
  const base = { roles: ["node"], my_experience_years: 2, accept_exp_range: [1, 3] };
  const ok = validatePreferences(base);
  assert.deepEqual([ok.prefs!.send.days, ok.prefs!.send.hours, ok.prefs!.send.timezone], [WIN.days, WIN.hours, "Asia/Kolkata"]);
  const bad = validatePreferences({ ...base, send: { days: ["mon", "funday"], hours: ["18:30", "09:30"], timezone: "Mars/Base" } });
  assert.match(bad.errors.join(" "), /funday/);
  assert.match(bad.errors.join(" "), /start must be before the end/);
  assert.match(bad.errors.join(" "), /Mars\/Base/);
});

test("Gmail errors: auth / quota pause, 5xx fails, network retries", () => {
  assert.equal(classify({ code: "EAUTH", responseCode: 535, message: "Invalid login" }).kind, "auth");
  assert.equal(classify({ responseCode: 550, response: "550 5.4.5 Daily user sending limit exceeded" }).kind, "quota");
  assert.equal(classify({ responseCode: 550, response: "550 5.1.1 The email account does not exist" }).kind, "permanent");
  assert.equal(classify({ code: "ETIMEDOUT", message: "timeout" }).kind, "temporary");
  assert.equal(classify({ responseCode: 421, response: "421 try later" }).kind, "temporary");
});

// ---------- queue ----------

// The queue tests run on the NEXT Monday 10:00 IST (always in the future), so the real-clock parts
// (30-day re-contact rule, "next send at") keep working whatever today's date is.
const WEEK = 7 * 86_400_000;
let Q_MON_1000 = MON_1000;
while (Q_MON_1000 <= Date.now()) Q_MON_1000 += WEEK;
const Q_SAT_1100 = Q_MON_1000 + 5 * 86_400_000 + 3_600_000;

const sent: OutMail[] = [];
let nextError: unknown = null;
setTransportForTest({
  async send(m) {
    if (nextError) {
      const e = nextError;
      nextError = null;
      throw e;
    }
    sent.push(m);
    return { messageId: `<fake-${sent.length}@example>` };
  },
});

const role = (o: Record<string, unknown>) => ({ title: "Full Stack Developer", exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js", "React"], email_refs: [], ...o });
const notePrompts: string[] = [];
const fakeLlm: Provider = {
  name: "fake",
  model: "fake-1",
  rpm: 60_000,
  configured: () => true,
  listModels: async () => [],
  async call({ system, prompt }) {
    if (system === DRAFT_SYSTEM_PROMPT) {
      return JSON.stringify({ intro: "I'm [MY_NAME], a full stack developer working with Node.js and React.", highlights: "In my current role, I've built Node.js and React apps on PostgreSQL." });
    }
    if (system === NOTE_SYSTEM_PROMPT) {
      notePrompts.push(prompt);
      return JSON.stringify({ note: "Hi, I'm [MY_NAME], a full stack developer building Node.js and React apps with PostgreSQL. I'd love to be considered for this role." });
    }
    const tag = /\[T:(\w+)\]/.exec(prompt)?.[1];
    if (tag === "n") return JSON.stringify({ is_job_post: true, roles: [role({ apply_url: null })] });
    if (tag) return JSON.stringify({ is_job_post: true, company: `Co ${tag}`, roles: [role({})] });
    throw new Error("unknown post");
  },
};

let base = "";
let close: () => void;
const ids: Record<string, number> = {};
const draftOf = (postId: number) => db.prepare("SELECT * FROM drafts WHERE post_id = ?").get(postId) as Record<string, any>;
const approve = (postId: number) => db.prepare("UPDATE drafts SET status = 'approved', approved_at = ? WHERE post_id = ?").run(Date.now(), postId);

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

before(async () => {
  resetGatewayState();
  setProvidersForTest([fakeLlm]);
  ingestPosts(
    ["a", "b", "c", "d"].map((t, i) => ({
      key: `ck:send-${t}-00000000000${i}`, author: `Person ${t.toUpperCase()}x Sharma`,
      text: `[T:${t}] We're hiring a Full Stack Developer, Noida, 2-4 yrs. Send CV to hr@${t}.example`,
    })).concat([{ key: "ck:send-n-000000000009", author: "Nikhil Rao", text: "[T:n] We're hiring a Full Stack Developer, Noida, 2-4 yrs. Apply at https://jobs.example/fs-1" }]),
  );
  startProcessing();
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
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

test("queue: blocked outside hours and while paused; dry run goes to you and is final (test_sent)", async () => {
  assert.equal(draftOf(ids.a).status, "drafted");
  assert.equal(await tick(Q_MON_1000), "idle"); // nothing approved
  approve(ids.a);
  assert.equal(await tick(Q_SAT_1100), "blocked: Outside send hours; opens Mon 09:30.");
  pauseSending();
  assert.match(await tick(Q_MON_1000), /^blocked: Paused/);
  resumeSending();

  assert.equal(await tick(Q_MON_1000), "test_sent");
  assert.deepEqual(sent.at(-1), {
    from: '"Test Candidate" <test.candidate@example.com>',
    to: "test.candidate@example.com",
    subject: "[DRY RUN → hr@a.example] Application for Full Stack Developer | Test Candidate",
    text: draftOf(ids.a).body,
    html: toHtml(draftOf(ids.a).body), // 021: formatted part alongside the plain text
  });
  const d = draftOf(ids.a);
  assert.equal(d.status, "test_sent");
  assert.equal(d.message_id, "<fake-1@example>");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM contacts").get() as { n: number }).n, 0); // not contacted by a test
  assert.equal(await tick(Q_MON_1000), "idle"); // final: not sent again
  const types = (await call("GET", `/api/posts/${ids.a}`)).body.events.map((e: any) => e.type);
  assert.ok(types.includes("email_test_sent"));
});

test("Send for real → real email to HR, contacts updated, gap set, then the daily cap", async () => {
  setPrefs({ dry_run: false, daily_cap: 1 });
  resetSenderForTest();
  const r = await call("POST", `/api/drafts/${draftOf(ids.a).id}/send-real`);
  assert.equal(r.body.draft.status, "approved");
  assert.equal(await tick(Q_MON_1000), "sent");
  assert.equal(sent.at(-1)!.to, "hr@a.example");
  assert.equal(sent.at(-1)!.subject, "Application for Full Stack Developer | Test Candidate");
  assert.equal(draftOf(ids.a).status, "sent");
  assert.deepEqual(db.prepare("SELECT email, times_contacted FROM contacts").all().map((x) => ({ ...x })), [{ email: "hr@a.example", times_contacted: 1 }]);

  const st = sendStatus(Q_MON_1000); // the fixed clock, not today (the test must not depend on the real date)
  assert.ok(st.nextSendAt! - Q_MON_1000 >= 10_000 && st.nextSendAt! - Q_MON_1000 <= 20_000, "random gap from gap_seconds");
  assert.match(await tick(Q_MON_1000 + 5_000), /^(blocked: Next email at|idle)/);

  // 1 email today = daily_cap 1 → the next approved one waits. (The re-queued test send no longer counts.)
  approve(ids.b);
  resetSenderForTest();
  assert.match(await tick(Q_MON_1000), /^blocked: Daily cap reached \(1\/1\)/);
  assert.equal(draftOf(ids.b).status, "approved");

  // Drafting another post to hr@a.example now is skipped (already emailed).
  db.prepare("UPDATE drafts SET to_email = 'hr@a.example', status = 'drafted', approved_at = NULL WHERE post_id = ?").run(ids.b);
  const again = await call("POST", `/api/drafts/${draftOf(ids.b).id}/approve`);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /Already emailed hr@a\.example on/);
});

test("failures: 5xx → failed (Retry re-queues); network → retried later; wrong password → paused", async () => {
  setPrefs({ dry_run: false, daily_cap: 50 });
  db.prepare("UPDATE drafts SET to_email = 'hr@b.example' WHERE post_id = ?").run(ids.b);
  approve(ids.b);
  resetSenderForTest();
  nextError = { responseCode: 550, response: "550 5.1.1 The email account that you tried to reach does not exist" };
  assert.equal(await tick(Q_MON_1000), "failed: permanent");
  assert.equal(draftOf(ids.b).status, "failed");
  assert.match(draftOf(ids.b).error, /does not exist/);
  assert.equal((await call("POST", `/api/drafts/${draftOf(ids.b).id}/retry`)).body.draft.status, "approved");

  nextError = { code: "ETIMEDOUT", message: "Connection timeout" };
  assert.equal(await tick(Q_MON_1000), "failed: temporary");
  assert.equal(draftOf(ids.b).status, "approved");
  assert.equal(draftOf(ids.b).attempts, 1);
  assert.ok(draftOf(ids.b).retry_at > Q_MON_1000);
  assert.equal(await tick(Q_MON_1000), "idle"); // waits for retry_at
  db.prepare("UPDATE drafts SET retry_at = NULL WHERE post_id = ?").run(ids.b);

  nextError = { code: "EAUTH", responseCode: 535, message: "Invalid login: 535-5.7.8 Username and Password not accepted" };
  assert.equal(await tick(Q_MON_1000), "failed: auth");
  assert.equal(draftOf(ids.b).status, "approved");
  const st = (await call("GET", "/api/send/status")).body;
  assert.equal(st.paused, true);
  assert.match(st.pausedReason, /GMAIL_APP_PASSWORD/);

  const resumed = await call("POST", "/api/send/resume"); // resume + immediate tick (real clock: may be outside hours)
  assert.equal(resumed.body.paused, false);
  if (draftOf(ids.b).status === "approved") assert.equal(await tick(Q_MON_1000), "sent");
  assert.equal(draftOf(ids.b).status, "sent");
});

test("re-contact re-check at send time; From must match profile.md; a crash mid-send is never resent", async () => {
  approve(ids.c);
  db.prepare("INSERT INTO contacts (email, last_contacted_at, times_contacted) VALUES ('hr@c.example', ?, 1)").run(Date.now());
  resetSenderForTest();
  assert.equal(await tick(Q_MON_1000), "skipped");
  assert.match(draftOf(ids.c).skip_reason, /Already emailed hr@c\.example/);

  approve(ids.d);
  const { config } = await import("../src/config.ts");
  (config.gmail as { user: string }).user = "someone.else@example.com";
  assert.match(await tick(Q_MON_1000), /GMAIL_USER \(someone\.else@example\.com\) is not the Email in profile\.md/);
  assert.equal((await call("GET", "/api/send/status")).body.fromOk, false);
  (config.gmail as { user: string }).user = "test.candidate@example.com";

  db.prepare("UPDATE drafts SET status = 'sending' WHERE post_id = ?").run(ids.d);
  assert.equal(recoverInterrupted(), 1);
  assert.equal(draftOf(ids.d).status, "failed");
  assert.match(draftOf(ids.d).error, /Check your Gmail Sent folder/);
});

test("test email + status endpoint", async () => {
  const before = sent.length;
  const r = await call("POST", "/api/send/test");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.to, "test.candidate@example.com");
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1)!.subject, "HireLoop test email");
  const st = (await call("GET", "/api/send/status")).body;
  assert.equal(st.configured, true);
  assert.equal(st.fromOk, true);
  assert.equal(st.window.timezone, "Asia/Kolkata");
  assert.equal(st.cap, 50);
});

test("Apply-manually note: on click, masked prompt, resume line, edit, mark applied", async () => {
  const id = ids.n;
  assert.equal((await call("GET", `/api/posts/${id}`)).body.post.status, "no_email");
  assert.equal(draftOf(id), undefined); // no email → no draft
  const r = await call("POST", `/api/posts/${id}/note`, { hint: "mention Postgres" });
  assert.equal(r.status, 200);
  assert.equal(
    r.body.note.body,
    "Hi, I'm Test Candidate, a full stack developer building Node.js and React apps with PostgreSQL. I'd love to be considered for this role.\nResume: https://drive.google.com/file/d/FULLSTACK123/view",
  );
  assert.equal(notePrompts.length, 1);
  for (const bad of ["Nikhil", "test.candidate@example.com", "90000", "Test Candidate", "[T:n]"]) assert.ok(!notePrompts[0].includes(bad), bad);
  assert.match(notePrompts[0], /The candidate asks: mention Postgres/);

  assert.equal((await call("POST", `/api/posts/${ids.a}/note`)).status, 400); // matched posts get emails, not notes
  assert.equal((await call("PUT", `/api/posts/${id}/note`, { body: "Edited note" })).body.note.body, "Edited note");
  assert.ok((await call("POST", `/api/posts/${id}/applied`, { applied: true })).body.applied_at);
  const p = (await call("GET", "/api/posts?status=no_email")).body.posts[0];
  assert.equal(p.note.body, "Edited note");
  assert.ok(p.note.applied_at);
  assert.equal((await call("POST", `/api/posts/${id}/applied`, { applied: false })).body.applied_at, null);
});
