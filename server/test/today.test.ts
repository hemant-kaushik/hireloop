// 019 GET /api/today: counts, up-next order (follow-ups first, then score), activity sentences, send status.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { cleanup, writeProfile } from "./helpers.ts";

writeProfile();
const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/routes/ingest.ts");
const { logEvent } = await import("../src/lib/events.ts");
const { db } = await import("../src/db/index.ts");

let base = "";
let close: () => void;
before(async () => {
  ingestPosts(["a", "b", "c", "d"].map((t) => ({ key: `ck:today-${t}-00000000001`, author: `A ${t}`, text: `[${t}] We're hiring a Node.js developer. hr@${t}.example` })));
  const id: Record<string, number> = {};
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) id[/\[(\w)\]/.exec(r.text)![1]] = r.id;
  db.prepare("UPDATE posts SET status = 'matched' WHERE id IN (?, ?, ?)").run(id.a, id.b, id.c); // d stays new
  const job = db.prepare("INSERT INTO jobs (post_id, is_job_post, extracted_at, title, company, score) VALUES (?, 1, 0, ?, ?, ?)");
  job.run(id.a, "Full Stack Developer", "Example Labs", 95);
  job.run(id.b, "Backend Engineer", "Northwind", 70);
  job.run(id.c, "QA Engineer", "Bluepeak", 60);
  const draft = db.prepare("INSERT INTO drafts (post_id, role_index, role_title, to_email, status, created_at, updated_at, kind, sent_at, message_id) VALUES (?, 0, ?, ?, ?, 0, 0, ?, ?, ?)");
  draft.run(id.b, "Backend Engineer", "hr@b.example", "drafted", "email", null, null);
  draft.run(id.a, "Full Stack Developer", "hr@a.example", "drafted", "email", null, null);
  const sent = Number(draft.run(id.c, "QA Engineer", "hr@c.example", "sent", "email", Date.now() - 86_400_000, "<m@x>").lastInsertRowid);
  db.prepare("INSERT INTO drafts (post_id, role_index, role_title, to_email, status, created_at, updated_at, kind, parent_id) VALUES (?, 0, 'QA Engineer', 'hr@c.example', 'drafted', 0, 0, 'followup', ?)").run(id.c, sent);
  db.prepare("INSERT INTO replies (draft_id, post_id, msg_key, from_email, kind, received_at, matched_by, created_at) VALUES (?, ?, 'r1', 'hr@c.example', 'reply', ?, 'thread', 0)").run(sent, id.c, Date.now());
  logEvent(id.c, "email_sent", { draft: sent, to: "hr@c.example" });
  logEvent(id.c, "llm_extract", { provider: "x" }); // not shown
  logEvent(id.c, "reply_found", { draft: sent, kind: "reply", from: "hr@c.example" });
  logEvent(id.a, "reply_found", { kind: "bounce", from: "mailer-daemon@googlemail.com" });
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});

test("GET /api/today: counts, up next, activity in plain words, send status", async () => {
  const t = (await (await fetch(`${base}/api/today`)).json()) as Record<string, any>;
  assert.deepEqual(t.counts, { newPosts: 1, toReview: 3, queued: 0, replies: 1, interviews: 0, needsDraft: 0 });
  assert.deepEqual(t.upNext.map((d: any) => [d.kind, d.role_title]), [
    ["followup", "QA Engineer"],
    ["email", "Full Stack Developer"],
    ["email", "Backend Engineer"],
  ]);
  assert.deepEqual(t.activity.map((a: any) => [a.tone, a.text]), [
    ["bad", "An email bounced (Full Stack Developer): the address doesn't exist"],
    ["ok", "hr@c.example replied (QA Engineer)"],
    ["accent", "Email sent to hr@c.example (QA Engineer)"],
  ]);
  assert.equal(t.funnel[0].id, "captured");
  assert.equal(typeof t.send.dryRun, "boolean");
});
