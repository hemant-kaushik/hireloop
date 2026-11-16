# 014 — Phase 4 (part 1 of 4): Reply tracking

## Goal
Know which sent emails got an answer, without leaving the app. Replies, out-of-office auto-replies and bounces are found in the owner's Gmail and shown on the email's card. The owner tags the outcome (interview / rejected / other). This is also the "stop" signal for follow-ups (016).

## Owner decisions (2026-11-16)
- Read Gmail over IMAP: **read-only**, same app password, **only when the owner clicks "Check now"** (no background polling).
- Only messages connected to emails HireLoop sent: same Gmail thread, or **from** an address we emailed. Mark the draft **Replied** and show a snippet. The owner tags the outcome.
- **No LLM:** nothing from the inbox leaves the laptop.

## Scope
**In**

*Reading Gmail (`server/src/replies/inbox.ts`)*
- `imapflow` → `imap.gmail.com:993` (TLS), `GMAIL_USER` + `GMAIL_APP_PASSWORD`. Opens Gmail's **All Mail** folder read-only (found by its `\All` special-use flag, so it works in any Gmail language). Nothing is marked read, moved or deleted.
- For each real sent email (status `sent`, last 90 days):
  1. Find our sent copy by its Message-ID (`X-GM-RAW rfc822msgid:`) and read its Gmail **thread id** (cached in `drafts.thread_id`).
  2. Read the messages in that thread that aren't from us.
  3. Also search messages **from** that HR address since the send. This catches answers in a new thread.
- Only the matching messages are fetched: headers + up to 200 KB of each. `mailparser` turns them into plain text, and quoted history ("On … wrote:", `>` lines) is cut. Only a snippet (≤ 600 chars) is stored.
- An `Inbox` interface lets tests use a fake mailbox.

*Classifying (no LLM)*
- **bounce:** from `mailer-daemon` / `postmaster`, or subject "Delivery Status Notification (Failure)", "Undeliverable", "Mail delivery failed". The draft's outcome is set to `bounced` (the owner can change it).
- **auto:** an `Auto-Submitted` header other than `no`, or a subject starting "Automatic reply" / "Auto-reply" / "Out of Office". Shown on the card, but the draft is **not** marked Replied (so a follow-up can still go out).
- **reply:** everything else. Sets `drafts.replied_at`, the first reply's date.

*DB (migration v7)*
- `drafts.thread_id`, `replied_at`, `outcome` (`interview | rejected | other | bounced`), `outcome_at`.
- `replies`: draft_id, post_id, `msg_key` UNIQUE (Message-ID), from, name, subject, snippet, kind, received_at, matched_by (`thread | address`).
- The last check's result goes in `app_state`. Events: `reply_check`, `reply_found`, `outcome_set`.

*API*
- `POST /api/replies/check` runs one check and returns: emails checked, new replies / auto-replies / bounces, duration. 409 if a check is already running; 400 if Gmail isn't set up.
- `GET /api/replies/status`: the last check (time, result, error).
- `GET /api/drafts?status=replied` (sent + replied). Each draft includes `replies[]`, `replied_at`, `outcome`.
- `PUT /api/drafts/:id/outcome { outcome }`: `interview | rejected | other | bounced | null`.

*UI*
- Drafts page:
  - A **Replies** row: "Last checked … · N new", with a **Check now** button.
  - A new **Replied** tab.
  - Sent cards show each reply (badge reply / auto-reply / bounce, from, date, snippet) and an **Outcome** picker.
- Posts page: the email badge shows "replied", "interview", etc.

**Out**
- Follow-ups (016), stats (017).
- Background polling (owner chose click-only).
- Reading attachments, and replying from the app.

## Files touched
- `server/package.json` (imapflow, mailparser)
- `server/src/db/migrations.ts`
- `server/src/replies/{inbox,check}.ts`
- `server/src/routes/{replies,drafts,posts}.ts`, `server/src/app.ts`
- `client/src/lib/api.ts`, `client/src/components/{DraftsPage,PostsPage}.tsx`, `client/src/styles.css`
- `server/test/replies.test.ts`, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, `npm run typecheck`. A fake inbox covers thread replies, a new-thread reply from the HR address, an auto-reply, a bounce, our own messages ignored, re-checks not duplicating, outcome tagging, and that test sends / unsent drafts are ignored.
2. Live, once Gmail is set up and one real email was sent:
   - Reply to it from another account, using the HR address you sent to (or ask a friend).
   - Drafts → **Check now**. The email moves to **Replied**.
   - Tag the outcome.

## Status
**Done (code). Waiting for the owner's first live check.** No connection to the owner's Gmail was made.

### What was built
As scoped. Details worth knowing:
- **Libraries:** `imapflow` **2.12.1**, `mailparser` **3.14.4**. `npm audit`: 0 vulnerabilities.
- **What's checked:** only real sends (`status = sent`, last 90 days). Dry-run `test_sent` emails are ignored. Our own messages in a thread are skipped and their bodies are never downloaded.
- **Thread lookup:** the thread id is cached after the first time it's found. Emails whose sent copy isn't found yet (e.g. Gmail still indexing) are looked up again on the next check.
- **Reply in a new thread:** credited to the latest email sent to that address before the message arrived. Messages from the HR address dated before our send are ignored.
- **Deduping:** by the reply's Message-ID, so re-checks never duplicate. The same auto-reply found by both thread and address counts once.
- **`replied_at`** is the first real reply's date. A bounce sets the outcome to `bounced` only if no outcome was tagged yet.
- **Sent tab:** "Replied" sits next to Sent, and Sent still lists every sent email. The Posts page badge shows the outcome or "replied".

### Test results (2026-11-16)
- `npm test`: **101/101**. New `replies.test.ts` (6 tests; fake mailbox) covers:
  - classify and snippet
  - Check now: a thread reply from another address, a new-thread reply from the HR address, an auto-reply (thread + address, counted once), a bounce → `bounced`, own messages ignored, test sends skipped
  - re-check with no duplicates and cached thread ids
  - outcome set / clear / invalid (400) / not a real send (409) / unknown (404)
  - a Gmail error reported and remembered
- **Fixed in 013's `send.test.ts`:** the queue tests used a fixed Monday 2026-11-16, which became the past today, so one assertion failed. They now run on the *next* Monday, so the real-clock parts (gap, 30-day rule) work on any date.
- `npm run typecheck`, `npm run build`: pass.

### Note
On 2026-11-16, port **3001** was used by another local project (OmniSync), so HireLoop's API couldn't start and couldn't be checked live. Stop that app, or set `PORT` in `server/.env` and the Vite proxy target to another port.

### Owner steps
1. Make sure HireLoop's API is the one on port 3001. Gmail must be set up (013), and at least one real email sent.
2. Drafts → **Check now**. The first check takes a few seconds.
3. Tag outcomes on the **Replied** tab.

### Open
- Gmail IMAP is on by default for personal accounts. If Check now reports that IMAP is disabled, turn it on in Gmail → Settings → Forwarding and POP/IMAP.
