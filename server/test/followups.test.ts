// 016 follow-ups: working days, when one is drafted (and when not), template text, approve rules, threading headers,
// the reply guard (cancel on reply, hold when Gmail fails), and that rule changes never retire them.
// Fake transport + fake inbox: nothing leaves this machine.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.GMAIL_USER = "me@example.com"; // set before load: server/.env never overrides it
process.env.GMAIL_APP_PASSWORD = "dummy";

const { DUMMY_PREFS, DUMMY_PROFILE, cleanup, profileDir, writeProfile } = await import("./helpers.ts");
const PROFILE = DUMMY_PROFILE.replace("## Summary", "## Contact\n- Email: me@example.com\n- Phone: +91 90000 00000\n\n## Summary");
writeProfile({
  ...DUMMY_PREFS,
  send: { dry_run: false, daily_cap: 50, gap_seconds: [10, 20], recontact_after_days: 30, days: ["mon", "tue", "wed", "thu", "fri"], hours: ["09:30", "18:30"], timezone: "Asia/Kolkata" },
});
writeFileSync(path.join(profileDir, "profile.md"), PROFILE);
writeFileSync(
  path.join(profileDir, "email.yaml"),
  `title: Software Developer
resumes:
  - name: Full stack
    link: https://drive.google.com/file/d/FS1/view
  - name: AI
    link: https://drive.google.com/file/d/AI2/view
subject: "Application for {{role}} | {{my_name}}"
body: |
  Hi {{hr_name}},
  {{intro}}
  {{highlights}}
  {{resume_link}}
  {{signature}}
followup:
  after_working_days: 5
  body: |
    Hi {{hr_name}},

    Following up on my application for the {{role}} role. I'm still very interested.

    Resume:
    {{resume_link}}

    {{signature}}
`,
);

const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { addWorkingDays, createDueFollowups } = await import("../src/send/followups.ts");
const { retireDrafts } = await import("../src/prepare/drafts.ts");
const { setTransportForTest } = await import("../src/send/mailer.ts");
const { setInboxForTest } = await import("../src/send/replies/inbox.ts");
const { tick, resetSenderForTest } = await import("../src/send/sender.ts");
const { db } = await import("../src/db/index.ts");
type OutMail = import("../src/send/mailer.ts").OutMail;
type InboxMessage = import("../src/send/replies/inbox.ts").InboxMessage;

const DAY = 86_400_000;
const WIN = { days: ["mon", "tue", "wed", "thu", "fri"], hours: ["09:30", "18:30"] as [string, string], timezone: "Asia/Kolkata" };

test("working days skip the weekend", () => {
  const fri = Date.parse("2026-11-20T04:30:00Z"); // Fri 10:00 IST
  const mon = Date.parse("2026-11-16T04:30:00Z"); // Mon 10:00 IST
  assert.equal(addWorkingDays(WIN, fri, 5), Date.parse("2026-11-27T04:30:00Z")); // next Fri
  assert.equal(addWorkingDays(WIN, mon, 5), Date.parse("2026-11-23T04:30:00Z")); // next Mon
  assert.equal(addWorkingDays(WIN, fri, 1), Date.parse("2026-11-23T04:30:00Z")); // Fri + 1 → Mon
});

// ---------- fakes ----------
const sent: OutMail[] = [];
setTransportForTest({
  async send(m) {
    sent.push(m);
    return { messageId: `<out-${sent.length}@example>` };
  },
});
const msg = (o: Partial<InboxMessage>): InboxMessage => ({ key: "k", from: "x@example", fromName: null, subject: "Re: x", date: Date.now(), autoSubmitted: null, text: "Thanks", ...o });
const THREADS: Record<string, InboxMessage[]> = {};
let inboxDown = false;
setInboxForTest(async () => {
  if (inboxDown) throw new Error("Connection timed out");
  return {
    threadOf: async (id) => ({ "<m-a@local>": "ta", "<m-f@local>": "tf", "<m-g@local>": "tg" } as Record<string, string>)[id] ?? null,
    thread: async (tid) => THREADS[tid] ?? [],
    from: async () => [],
    close: async () => undefined,
  };
});

let base = "";
let close: () => void;
const email: Record<string, number> = {};
const NOW = Date.now();
let Q_MON_1000 = Date.parse("2026-11-16T04:30:00Z"); // next Monday 10:00 IST in the future (inside the send window)
while (Q_MON_1000 <= NOW) Q_MON_1000 += 7 * DAY;

before(async () => {
  const tags = ["a", "b", "c", "d", "e", "f", "g"];
  ingestPosts(tags.map((t) => ({ key: `ck:fu-${t}-0000000000001`, author: `Person ${t}`, text: `[F:${t}] We're hiring a Node.js developer. hr@${t}.example` })));
  const ins = db.prepare(
    `INSERT INTO drafts (post_id, role_index, role_title, to_email, subject, body, status, resume, hr_name, created_at, updated_at, sent_at, message_id, replied_at, outcome)
     VALUES (?, 0, 'Node.js Developer', ?, 'Application for Node.js Developer | Test Candidate', 'Body', ?, 'AI', ?, ?, ?, ?, ?, ?, ?)`,
  );
  const spec: Record<string, { ago: number; status?: string; replied?: boolean; outcome?: string }> = {
    a: { ago: 8 }, // due
    b: { ago: 1 }, // not yet
    c: { ago: 10, replied: true }, // they replied
    d: { ago: 10, outcome: "rejected" }, // you tagged it
    e: { ago: 10, status: "test_sent" }, // dry-run test, not a real email
    f: { ago: 9 }, // due; the guard will find a reply
    g: { ago: 9 }, // due; Gmail will be down at send time
  };
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) {
    const t = /\[F:(\w)\]/.exec(r.text)![1];
    const s = spec[t];
    const at = NOW - s.ago * DAY;
    email[t] = Number(ins.run(r.id, `hr@${t}.example`, s.status ?? "sent", t === "a" ? "Divya" : "there", at, at, at, `<m-${t}@local>`, s.replied ? at + DAY : null, s.outcome ?? null).lastInsertRowid);
  }
  db.prepare("INSERT INTO contacts (email, last_contacted_at, times_contacted) VALUES ('hr@a.example', ?, 1)").run(NOW - 8 * DAY);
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
const followupOf = (parent: number) => db.prepare("SELECT * FROM drafts WHERE parent_id = ?").get(parent) as Record<string, any> | undefined;

test("drafted when due: only real, unanswered, untagged emails after 5 working days; from your template", async () => {
  const { body } = await call("GET", "/api/drafts?status=drafted"); // the page load drafts due follow-ups
  const fus = body.drafts.filter((d: any) => d.kind === "followup");
  assert.deepEqual(fus.map((d: any) => d.parent_id).sort(), [email.a, email.f, email.g].sort());
  for (const t of ["b", "c", "d", "e"]) assert.equal(followupOf(email[t]), undefined, t);

  const a = fus.find((d: any) => d.parent_id === email.a);
  assert.equal(a.subject, "Re: Application for Node.js Developer | Test Candidate");
  assert.equal(a.to_email, "hr@a.example");
  assert.equal(a.resume, "AI"); // same resume as the first email
  assert.equal(
    a.body,
    "Hi Divya,\n\nFollowing up on my application for the Node.js Developer role. I'm still very interested.\n\nResume:\nhttps://drive.google.com/file/d/AI2/view\n\nTest Candidate\nSoftware Developer\n+91 90000 00000",
  );
  assert.equal(a.parent.id, email.a);
  assert.deepEqual(a.other_roles, []);
  assert.equal(createDueFollowups(), 0); // never twice
  assert.ok((await call("GET", `/api/posts/${a.post_id}`)).body.events.some((e: any) => e.type === "followup_drafted"));
  assert.equal((await call("POST", `/api/drafts/${a.id}/regenerate`, {})).status, 400); // template, not LLM
  assert.equal(retireDrafts(a.post_id, "rejected_prefilter", "Posted 2w ago"), 0); // rule changes never retire follow-ups
});

test("approve ignores the 30-day rule (same conversation); sent in the same thread", async () => {
  const fu = followupOf(email.a)!;
  assert.equal((await call("POST", `/api/drafts/${fu.id}/approve`)).body.draft.status, "approved");
  resetSenderForTest();
  assert.equal(await tick(Q_MON_1000), "sent");
  const m = sent.at(-1)!;
  assert.equal(m.to, "hr@a.example");
  assert.equal(m.subject, "Re: Application for Node.js Developer | Test Candidate");
  assert.equal(m.inReplyTo, "<m-a@local>");
  assert.equal(m.references, "<m-a@local>");
  assert.equal(followupOf(email.a)!.status, "sent");
  assert.ok((await call("GET", `/api/posts/${fu.post_id}`)).body.events.some((e: any) => e.type === "reply_guard"));
});

test("reply guard: a reply found right before sending cancels the follow-up", async () => {
  THREADS.tf = [msg({ key: "own-f", from: "me@example.com", date: NOW - 9 * DAY }), msg({ key: "reply-f", from: "recruiter@f.example", date: NOW - DAY, text: "Let's talk." })];
  const fu = followupOf(email.f)!;
  await call("POST", `/api/drafts/${fu.id}/approve`);
  resetSenderForTest();
  const before = sent.length;
  assert.equal(await tick(Q_MON_1000), "skipped");
  assert.equal(sent.length, before);
  assert.match(followupOf(email.f)!.skip_reason, /^They replied on \d{4}-\d{2}-\d{2}/);
  assert.ok((db.prepare("SELECT replied_at FROM drafts WHERE id = ?").get(email.f) as { replied_at: number }).replied_at);
});

test("reply guard: if Gmail can't be read, the follow-up waits (never sent blind)", async () => {
  const fu = followupOf(email.g)!;
  await call("POST", `/api/drafts/${fu.id}/approve`);
  resetSenderForTest();
  inboxDown = true;
  const before = sent.length;
  assert.equal(await tick(Q_MON_1000), "held");
  assert.equal(sent.length, before);
  const row = followupOf(email.g)!;
  assert.equal(row.status, "approved");
  assert.ok(row.retry_at > Q_MON_1000);
  assert.match(row.error, /Couldn't check Gmail for a reply/);
  inboxDown = false;

  // Tagging the first email (e.g. you heard back by phone) stops the follow-up too.
  await call("POST", `/api/drafts/${fu.id}/reopen`);
  await call("PUT", `/api/drafts/${email.g}/outcome`, { outcome: "interview" });
  const r = await call("POST", `/api/drafts/${fu.id}/approve`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /tagged the first email as interview/);
});
