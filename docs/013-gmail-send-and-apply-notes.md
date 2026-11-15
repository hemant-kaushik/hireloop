# 013 — Phase 3 (part 3 of 3): Send through Gmail + notes for "Apply manually"

## Goal
Approved drafts (012) go out from the owner's own Gmail: throttled, capped, only during office hours, and never twice to the same address. Dry run comes first. For posts with no email, the owner can get a short note to paste into the application form or a LinkedIn message.

## Owner decisions (2026-11-15)
1. **Send window: Mon–Fri 9:30–18:30 IST.** Approved emails wait in the queue outside it.
2. **Apply-manually notes: only when clicked** (1 LLM call each), 3–4 lines, with the best-fit resume link.
3. **Dry run:** an approved draft is sent to the owner's own address and marked `test_sent`, which is final. **Send for real** on that draft puts it back in the queue (to HR once `dry_run: false`).
4. From earlier (012): Approve = queued, and sending starts by itself with a Pause switch. From = the `profile.md` email. One email per address per `recontact_after_days`. Plain text with resume links, no attachment.

## Scope
**In**

*Settings*
- `server/.env`: `GMAIL_USER`, `GMAIL_APP_PASSWORD` (spaces ignored). Sending is off until both are set.
- `GMAIL_USER` must equal the Email in `profile.md`'s Contact section. Otherwise sending is blocked with a clear message.
- `preferences.yaml` `send:` gets `days` (default `[mon, tue, wed, thu, fri]`), `hours` (default `["09:30", "18:30"]`) and `timezone` (default `Asia/Kolkata`). Existing keys: `daily_cap`, `gap_seconds`, `recontact_after_days`, `dry_run`.

*Sender (`server/src/send/`)*
- Nodemailer → `smtp.gmail.com:465` (TLS) with the app password. Plain-text email, From `"<name from profile.md>" <GMAIL_USER>`.
- **Queue:** oldest approved first. A tick every 15 s sends at most one email, when all of these hold:
  - not paused, Gmail configured, the From check passes
  - inside the window
  - under `daily_cap` (sent + test-sent today, in the window's timezone)
  - a random `gap_seconds` since the last send has passed
- Just before sending, the re-contact rule is checked again; if it fails, the draft becomes `skipped`.
- **Dry run** (`dry_run: true`): To = `GMAIL_USER`, subject `[DRY RUN → hr@…] <subject>`, status `test_sent`. No `contacts` row.
- **Real send:** status `sent`, `sent_at`, `message_id`. Upserts `contacts` (`last_contacted_at`, `times_contacted`). Gmail puts it in the Sent folder itself.
- **Failures:**
  - Wrong app password / auth: the draft goes back to `approved` and sending is **paused** with the reason.
  - Network / 4xx: the draft goes back to `approved`, and is retried after 5 min, up to 3 attempts, then `failed`.
  - Other 5xx (e.g. 550 no such user): `failed` with Gmail's message.
- **Never twice:** a draft is marked `sending` before the SMTP call. If the server stops mid-send, it starts with that row as `failed`: "server stopped while sending: check your Gmail Sent folder before retrying". It's never resent automatically.
- **Pause:** stored in the DB, so it survives restarts.
- **Test email:** sends one email to yourself to check the app password (doesn't count toward a draft).
- Every send, failure, pause and resume is logged to `events`.

*Notes for Apply-manually posts*
- `POST /api/posts/:id/note { hint? }` for a `no_email` post.
- The LLM gets the same masked profile and role facts as drafts, and writes 2–3 sentences (≤ 70 words, first person).
- The app adds a `Resume: <link>` line using the best-fit resume.
- Claim-check warnings work like drafts.
- Stored in a `notes` table. The owner can edit the note, copy it, regenerate it, and **Mark applied**.

*DB (migration v6)*
- `drafts.attempts`
- `notes` (post_id PK, body, resume, warnings, hint, provider, model, created_at, updated_at, applied_at)
- `app_state` (key PK, value): the pause flag and reason

*API*
- `GET /api/send/status` returns:
  - configured, from, the From check, paused + reason, dry_run
  - the window and whether it's open now, the next opening
  - sent today / cap, queued, the next send time, the last error
- `POST /api/send/pause`, `/resume`, `/test`.
- `POST /api/drafts/:id/retry` (failed → approved), `/send-real` (test_sent → approved). Reopen also works from failed / test_sent.
- `POST /api/posts/:id/note`, `PUT /api/posts/:id/note { body }`, `POST /api/posts/:id/applied { applied }`.

*UI*
- **Drafts page:**
  - New tabs Sent / Test sent / Failed.
  - A **Sending** panel: status line ("Dry run: emails go to you", "Next email 11:42", "Outside send hours, opens Mon 09:30", "30/30 sent today"), Pause/Resume, Send test email.
- **Apply manually cards:** Write note (1 LLM call) → editable note with Copy, Regenerate and Mark applied.
- **Setup page:** a "Gmail" line (configured? From matches the profile?).

**Out**
- Follow-ups and reply tracking (Phase 4).
- HTML email, attachments.

## Files touched
- `server/package.json` (nodemailer), `server/.env.example`
- `server/src/db/migrations.ts`
- `server/src/lib/profile.ts`
- `server/src/send/{window,mailer,sender}.ts`
- `server/src/pipeline/{drafts,notes}.ts`
- `server/src/routes/{send,drafts,posts,health}.ts`, `server/src/app.ts`, `server/src/index.ts`
- `client/src/lib/api.ts`, `client/src/components/{DraftsPage,PostsPage,HealthCard}.tsx`, `client/src/styles.css`
- `profile/preferences.example.yaml`
- tests, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, `npm run typecheck`. Tests use a fake transport (no network) and a fixed clock for the window.
2. Add `GMAIL_USER` + `GMAIL_APP_PASSWORD` to `server/.env` and restart. Drafts → Sending panel → **Send test email** → it arrives in your inbox.
3. With `dry_run: true`, approve 1–2 drafts. During send hours they arrive in **your** inbox as `[DRY RUN → hr@…]`.
4. Set `dry_run: false`. Approve one real draft and check Gmail → Sent. **Phase 3 done.**

## Status
**Done (code). Waiting for the owner's Gmail app password and first real send.** No real email was sent and no LLM calls were made for this change.

### What was built
As scoped. Details worth knowing:
- **Library:** Nodemailer **10.5.0**. `^7` was tried first, but `npm audit` flagged known advisories; the current release has 0.
- **Daily cap:** counts drafts whose `sent_at` is today (real + test sends), in the window's time zone. A test send re-queued with **Send for real** no longer counts (at most one extra email per draft). The 15 s tick never sends more than one email at a time.
- **Re-contact rule:** `test_sent` doesn't count as contacted. Real sends write `contacts`, and the rule is re-checked just before each real send (the draft becomes `skipped` if it fails).
- **Auth or quota errors:** they don't count as a failed attempt on the draft. The draft goes back to the queue and sending pauses with the reason. Resume after fixing `.env` (and restarting).
- **Days:** `send.days` accepts `mon` or `monday`. `send.hours` must be quoted `"HH:MM"`; the end time is exclusive.
- **Owner's `preferences.yaml`:** got `days`, `hours` and `timezone` written out (same as the defaults). `server/.env` was not changed: the owner adds the Gmail lines.
- **Notes:** written only on click, for `no_email` posts. **Mark applied** works with or without a note. Notes use the same masked profile as drafts (no post text, author, emails or the owner's name/contact).
- **Setup page:** shows a Gmail line. The Drafts page shows a **Sending** panel (dry-run/live, today's count, queue, window, why it's waiting, Pause/Resume, Send test email) and tabs Queued / Sent / Test sent / Failed.

### Test results (2026-11-15)
- `npm test`: **95/95**. New `send.test.ts` (9 tests; fake transport, fixed clock, dummy Gmail env set before load so the real `.env` can't be used) covers:
  - the window (closed at 09:29, 18:30 and Saturday; Friday 19:00 → Mon 09:30; IST midnight)
  - preference validation and Gmail error classification
  - the queue:
    - idle, closed hours and pause
    - dry run to self → `test_sent` with no contact and not resent
    - Send for real → `sent` to HR, contacts updated, random gap, daily cap
    - approve blocked for an emailed address
  - failures: 550 → failed → Retry; timeout → retry after 5 min; wrong password → paused → Resume → sent
  - the re-contact re-check at send time, the From mismatch block, and crash recovery (`sending` → failed, not resent)
  - the test email and status endpoint
  - notes: masked prompt, resume line, 400 for matched posts, edit, applied/undo
- `npm run typecheck`, `npm run build`: pass.
- **Live dev server:** migrated `data/hireloop.db` to **v6** (adds 2 columns + `notes` + `app_state`). `GET /api/send/status`: not configured, window Mon–Fri 09:30–18:30 IST, next opening Mon 09:30, cap 30, 0 queued. The Drafts page screenshot shows the Sending panel and the 22 drafts.

### Owner steps
1. Make the Gmail app password and add `GMAIL_USER` + `GMAIL_APP_PASSWORD` to `server/.env`. Restart `npm run dev`.
2. Drafts → **Send test email** → check your inbox.
3. Keep `dry_run: true`. Approve 1–2 drafts. During send hours they arrive in your inbox as `[DRY RUN → hr@…]`. Read them as HR would.
4. Set `dry_run: false` (the file is read fresh; no restart). In **Test sent**, click **Send for real** on one, or approve new ones. Check Gmail → Sent. **Phase 3 done.**

### Open
- Phase 4 ideas from this change: a "sent / replied" stats page, and follow-up drafts after 5 days (the `contacts` table and `sent_at` are ready for it).
