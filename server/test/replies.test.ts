// 014 reply tracking: classify + snippet (pure), then "Check now" against a FAKE mailbox: thread replies from any
// address, new-thread replies from the HR address, auto-replies, bounces, our own messages ignored, no duplicates on
// re-check, outcome tags, and errors. Nothing connects to Gmail.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

process.env.GMAIL_USER = "me@example.com"; // set before load: server/.env never overrides it
process.env.GMAIL_APP_PASSWORD = "dummy";

const { cleanup, writeProfile } = await import("./helpers.ts");
writeProfile();
const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { classify, snippetOf } = await import("../src/send/replies/check.ts");
const { setInboxForTest } = await import("../src/send/replies/inbox.ts");
const { db } = await import("../src/db/index.ts");
type InboxMessage = import("../src/send/replies/inbox.ts").InboxMessage;

test("classify: bounce / auto-reply / reply, without an LLM", () => {
  const m = (from: string, subject: string, autoSubmitted: string | null = null) => ({ from, subject, autoSubmitted });
  assert.equal(classify(m("mailer-daemon@googlemail.com", "Delivery Status Notification (Failure)")), "bounce");
  assert.equal(classify(m("postmaster@corp.example", "Undeliverable: Application")), "bounce");
  assert.equal(classify(m("hr@a.example", "Automatic reply: Application for SDE")), "auto");
  assert.equal(classify(m("hr@a.example", "Re: Application", "auto-replied")), "auto");
  assert.equal(classify(m("hr@a.example", "Re: Application", "no")), "reply");
  assert.equal(classify(m("hr@a.example", "Re: Application for SDE")), "reply");
});

test("snippet: only the new text, quoted history cut", () => {
  const text = "Hi Test,\n\nThanks for applying. Are you free for a call on Thursday?\n\nRegards,\nDivya\n\nOn Mon, 16 Nov 2026 at 10:00, Test <me@example.com> wrote:\n> Hi Divya,\n> I'm Test…";
  assert.equal(snippetOf(text), "Hi Test,\n\nThanks for applying. Are you free for a call on Thursday?\n\nRegards,\nDivya");
  assert.equal(snippetOf("x".repeat(700)).length, 600);
});

// ---------- Check now ----------

const DAY = 86_400_000;
const T = Date.now() - 10 * DAY; // first send
const msg = (o: Partial<InboxMessage>): InboxMessage => ({
  key: "k", from: "x@example", fromName: null, subject: "Re: Application", date: T + DAY, autoSubmitted: null, text: "Thanks!", ...o,
});
const THREADS: Record<string, InboxMessage[]> = {
  t1: [
    msg({ key: "own-1", from: "me@example.com", date: T }), // our sent copy
    msg({ key: "r1", from: "recruiter@a.example", fromName: "Divya Sharma", text: "Can we talk tomorrow?\n\nOn Mon … wrote:\n> old", date: T + DAY }),
    msg({ key: "auto1", from: "hr@a.example", subject: "Automatic reply: Application", date: T + 1000 }),
  ],
  t3: [msg({ key: "own-3", from: "me@example.com", date: T }), msg({ key: "b3", from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", date: T + 5000 })],
};
const FROM: Record<string, InboxMessage[]> = {
  "hr@b.example": [
    msg({ key: "old-b", from: "hr@b.example", subject: "Newsletter", date: T - 20 * DAY }), // before we wrote: ignored
    msg({ key: "r2", from: "hr@b.example", subject: "Your application", text: "Please share your notice period.", date: T + 2 * DAY }),
  ],
  "hr@a.example": [msg({ key: "auto1", from: "hr@a.example", subject: "Automatic reply: Application", date: T + 1000 })], // same as in thread: no duplicate
};
const calls = { threadOf: 0, closed: 0 };
let failNext: string | null = null;
setInboxForTest(async () => {
  if (failNext) {
    const e = failNext;
    failNext = null;
    throw new Error(e);
  }
  return {
    async threadOf(id) {
      calls.threadOf++;
      return ({ "<m1@local>": "t1", "<m3@local>": "t3" } as Record<string, string>)[id] ?? null;
    },
    thread: async (tid) => THREADS[tid] ?? [],
    from: async (addr) => FROM[addr] ?? [],
    async close() {
      calls.closed++;
    },
  };
});

let base = "";
let close: () => void;
const draft: Record<string, number> = {};

before(async () => {
  ingestPosts(["a", "b", "c", "d"].map((t) => ({ key: `ck:reply-${t}-000000000001`, author: `Person ${t}`, text: `[R:${t}] We're hiring a Node.js developer. hr@${t}.example` })));
  const ins = db.prepare(
    `INSERT INTO drafts (post_id, role_index, to_email, subject, body, status, created_at, updated_at, sent_at, message_id)
     VALUES (?, 0, ?, 'Application', 'Body', ?, ?, ?, ?, ?)`,
  );
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) {
    const t = /\[R:(\w)\]/.exec(r.text)![1];
    const status = t === "d" ? "test_sent" : "sent"; // dry-run test sends are never checked
    draft[t] = Number(ins.run(r.id, `hr@${t}.example`, status, T, T, T, `<m${{ a: 1, b: 2, c: 3, d: 4 }[t]}@local>`).lastInsertRowid);
  }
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
const row = (id: number) => db.prepare("SELECT * FROM drafts WHERE id = ?").get(id) as Record<string, any>;

test("Check now: thread reply from another address, new-thread reply, auto-reply, bounce; own messages ignored", async () => {
  const { status, body } = await call("POST", "/api/replies/check");
  assert.equal(status, 200);
  assert.equal(body.result.checked, 3); // a, b, c (d was a dry-run test send)
  assert.deepEqual(body.result.found, { reply: 2, auto: 1, bounce: 1 });
  assert.equal(calls.closed, 1);

  assert.equal(row(draft.a).replied_at, T + DAY);
  assert.equal(row(draft.a).thread_id, "t1");
  assert.equal(row(draft.b).replied_at, T + 2 * DAY);
  assert.equal(row(draft.c).replied_at, null);
  assert.equal(row(draft.c).outcome, "bounced");

  const replied = (await call("GET", "/api/drafts?status=replied")).body;
  assert.equal(replied.counts.replied, 2);
  assert.deepEqual(replied.drafts.map((d: any) => d.id).sort(), [draft.a, draft.b].sort());
  const a = replied.drafts.find((d: any) => d.id === draft.a);
  assert.deepEqual(a.replies.map((r: any) => [r.kind, r.from_email, r.matched_by]), [
    ["auto", "hr@a.example", "thread"],
    ["reply", "recruiter@a.example", "thread"],
  ]);
  assert.equal(a.replies[1].snippet, "Can we talk tomorrow?");
  assert.equal(replied.drafts.find((d: any) => d.id === draft.b).replies[0].matched_by, "address");

  const types = (await call("GET", `/api/posts/${row(draft.a).post_id}`)).body.events.map((e: any) => e.type);
  assert.ok(types.includes("reply_found"));
  const posts = (await call("GET", "/api/posts")).body.posts;
  assert.ok(posts.some((p: any) => p.drafts.some((d: any) => d.replied_at)));
});

test("re-check: nothing duplicated, thread ids cached; status endpoint", async () => {
  const before = calls.threadOf;
  const { body } = await call("POST", "/api/replies/check");
  assert.deepEqual(body.result.found, { reply: 0, auto: 0, bounce: 0 });
  assert.equal(calls.threadOf - before, 1); // only b (no thread found last time) is looked up again
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM replies").get() as { n: number }).n, 4);
  const st = (await call("GET", "/api/replies/status")).body;
  assert.equal(st.running, false);
  assert.equal(st.last.checked, 3);
});

test("outcome tags: set, clear, validate", async () => {
  assert.equal((await call("PUT", `/api/drafts/${draft.a}/outcome`, { outcome: "interview" })).body.outcome, "interview");
  assert.equal(row(draft.a).outcome, "interview");
  assert.ok(row(draft.a).outcome_at);
  assert.equal((await call("PUT", `/api/drafts/${draft.a}/outcome`, { outcome: null })).body.outcome, null);
  assert.equal((await call("PUT", `/api/drafts/${draft.a}/outcome`, { outcome: "hired!" })).status, 400);
  assert.equal((await call("PUT", `/api/drafts/${draft.d}/outcome`, { outcome: "other" })).status, 409); // not a real send
  assert.equal((await call("PUT", "/api/drafts/99999/outcome", { outcome: "other" })).status, 404);
});

test("a Gmail error is reported and remembered", async () => {
  failNext = "Invalid credentials (Failure)";
  const r = await call("POST", "/api/replies/check");
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Invalid credentials/);
  assert.match((await call("GET", "/api/replies/status")).body.last.error, /Invalid credentials/);
});
