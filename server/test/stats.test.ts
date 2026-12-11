// 017 stats: funnel (one cohort, monotonic even after a re-apply), tiles, per-day buckets, per-resume rows,
// drop reasons, LLM usage, and the range filter. Seeded dummy rows only.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { cleanup, writeProfile } from "./helpers.ts";

writeProfile();
const { createApp } = await import("../src/app.ts");
const { ingestPosts } = await import("../src/capture/ingest.ts");
const { db } = await import("../src/db/index.ts");

const DAY = 86_400_000;
const NOW = Date.now();
let base = "";
let close: () => void;

before(async () => {
  const tags = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "p11", "p12"];
  ingestPosts(tags.map((t) => ({ key: `ck:stats-${t}-000000000001`, author: `A ${t}`, text: `[${t}] We're hiring a Node.js developer at company ${t}. hr@${t}.example` })));
  const id: Record<string, number> = {};
  for (const r of db.prepare("SELECT id, text FROM posts").all() as { id: number; text: string }[]) id[/\[(p\d+)\]/.exec(r.text)![1]] = r.id;
  const post = (t: string, status: string, reason: string | null = null, seenAgo = 3_600_000) =>
    db.prepare("UPDATE posts SET status = ?, reject_reason = ?, seen_at = ? WHERE id = ?").run(status, reason, NOW - seenAgo, id[t]);
  post("p1", "matched");
  post("p2", "matched");
  post("p3", "matched");
  post("p4", "rejected_prefilter", "Posted 2w ago (older than 7 days)"); // emailed, then dropped by a later re-apply
  post("p5", "no_email");
  post("p6", "filtered_out", "Needs 6+ yrs; you accept 2–4 yrs");
  post("p7", "not_job", "Not a job post");
  post("p8", "rejected_prefilter", "No hiring signal (hiring, opening, apply, send CV…)");
  post("p9", "new");
  post("p10", "duplicate");
  post("p11", "matched", null, 40 * DAY); // outside the 30-day range
  post("p12", "matched");
  db.prepare("INSERT INTO jobs (post_id, is_job_post, extracted_at, filter_reasons) VALUES (?, 1, ?, ?)").run(id.p6, NOW, JSON.stringify(["Needs 6+ yrs; you accept 2–4 yrs"]));

  const draft = db.prepare(
    `INSERT INTO drafts (post_id, role_index, to_email, subject, body, status, resume, created_at, updated_at, sent_at, replied_at, outcome, kind, parent_id)
     VALUES (?, 0, 'hr@x.example', 's', 'b', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const d = (t: string, status: string, resume: string | null, sentAgo: number | null, o: { replied?: number; outcome?: string; kind?: string; parent?: number } = {}) =>
    Number(
      draft.run(id[t], status, resume, NOW - DAY, NOW, sentAgo === null ? null : NOW - sentAgo, o.replied ?? null, o.outcome ?? null, o.kind ?? "email", o.parent ?? null)
        .lastInsertRowid,
    );
  d("p1", "sent", "Full stack", 2 * DAY, { replied: NOW - DAY, outcome: "interview" });
  const p2 = d("p2", "sent", "AI", 9 * DAY, { replied: NOW - DAY / 2 });
  d("p2", "sent", "AI", DAY, { kind: "followup", parent: p2 }); // follow-up, then they replied
  d("p3", "drafted", "Full stack", null);
  d("p4", "sent", "Full stack", 3 * DAY);
  d("p11", "sent", "Full stack", 40 * DAY);
  d("p12", "test_sent", "AI", DAY);
  db.prepare("INSERT INTO notes (post_id, body, created_at, updated_at, applied_at) VALUES (?, 'note', ?, ?, ?)").run(id.p5, NOW - DAY, NOW, NOW - DAY);

  const call = db.prepare("INSERT INTO llm_calls (at, provider, model, task, ok) VALUES (?, ?, 'm', ?, ?)");
  for (let i = 0; i < 3; i++) call.run(NOW - 60_000, "gemini", "extract", 1);
  call.run(NOW - 60_000, "groq", "draft", 0);
  call.run(NOW - 60 * DAY, "gemini", "extract", 1); // outside every per-day window

  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});

const get = async (q = "") => (await (await fetch(`${base}/api/stats${q}`)).json()) as Record<string, any>;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

test("funnel: one cohort (posts captured in range), each stage ≤ the one before", async () => {
  const s = await get("?days=30");
  assert.deepEqual(
    Object.fromEntries(s.funnel.map((f: any) => [f.id, f.count])),
    { captured: 10, passed: 8, job: 7, fit: 6, email: 5, drafted: 5, sent: 3, replied: 2, interview: 1 },
  );
  for (let i = 1; i < s.funnel.length; i++) assert.ok(s.funnel[i].count <= s.funnel[i - 1].count, s.funnel[i].id);
  assert.equal(s.tiles.waiting, 1);
});

test("tiles: real sends only, reply rate, follow-ups, Apply manually", async () => {
  const t = (await get("?days=30")).tiles;
  assert.deepEqual(
    { sent: t.sent, replied: t.replied, interviews: t.interviews, testSent: t.testSent, followupsSent: t.followupsSent, repliedAfterFollowup: t.repliedAfterFollowup },
    { sent: 3, replied: 2, interviews: 1, testSent: 1, followupsSent: 1, repliedAfterFollowup: 1 },
  );
  assert.equal(t.replyRate, 2 / 3);
  assert.deepEqual([t.toReview, t.notesWritten, t.applied], [1, 1, 1]);
});

test("per day, per resume, reasons, LLM", async () => {
  const s = await get("?days=30");
  assert.equal(s.daily.days.length, 30);
  assert.equal(s.daily.days.at(-1), new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(NOW)));
  assert.equal(sum(s.daily.captured), 10); // 12 posts − 1 duplicate − p11 (40 days ago, outside the chart)
  assert.equal(sum(s.daily.sent.email), 3);
  assert.equal(sum(s.daily.sent.followup), 1);
  assert.equal(sum(s.daily.llm.gemini), 3);
  assert.equal(sum(s.daily.llm.groq), 1);
  assert.equal(sum(s.daily.llmFailed), 1);

  assert.deepEqual(s.resumes, [
    { resume: "Full stack", sent: 2, replied: 1, interviews: 1 },
    { resume: "AI", sent: 1, replied: 1, interviews: 0 },
  ]);
  assert.deepEqual(
    s.reasons.map((r: any) => [r.stage, r.reason, r.count]).sort(),
    [
      ["Not a job (LLM)", "Not a job post", 1],
      ["Pre-filter", "No hiring signal", 1],
      ["Pre-filter", "Posted too long ago", 1],
      ["Your rules", "Experience out of range", 1],
    ],
  );
  assert.deepEqual(s.llm.byTask, [{ task: "extract", ok: 3, failed: 0 }, { task: "draft", ok: 0, failed: 1 }]);
  assert.equal(typeof s.llm.budget, "number");
});

test("range: 7 days narrows, All includes older rows, bad values fall back to 30", async () => {
  const week = await get("?days=7");
  assert.equal(week.tiles.sent, 2); // p2's first email was 9 days ago
  assert.equal(week.daily.days.length, 7);
  const all = await get("?days=0");
  assert.equal(all.funnel[0].count, 11);
  assert.equal(all.tiles.sent, 4);
  assert.equal(all.daily.days.length, 90);
  assert.deepEqual(all.llm.byTask.find((t: any) => t.task === "extract"), { task: "extract", ok: 4, failed: 0 });
  assert.equal((await get("?days=13")).range.days, 30);
});
