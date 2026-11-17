# 020 — Fresh start + end-to-end Guide page

## Goal
The owner wants a clean database and a reliable way to test HireLoop for real, end to end: from scanning LinkedIn to a sent email, a reply and a follow-up. Make both repeatable: a reset command, and an in-app **Guide** page that walks through the test and ticks off each step as it really happens.

## Owner request (2026-11-16)
- Delete the current database for a fresh start.
- Explain how to test the whole project for real, end to end.
- A guide page for it.

## Scope
**In**

*Fresh start: `npm run db:reset`* (`server/src/scripts/reset-db.ts`)
- Refuses while the HireLoop API answers on its port (the server holds the DB open; stop `npm run dev` first).
- **Moves** `data/hireloop.db` (+ `-wal`, `-shm`) to `data/backups/hireloop-<timestamp>.db…` instead of erasing it. `data/` is gitignored, and you can delete the backup when you no longer want it.
- The next `npm run dev` creates a new empty DB (all migrations).
- Profile files, `server/.env` and the extension are untouched.
- Prints what it did. `--dry-run` shows what it would move.

*Guide page (`#/guide`, in the side menu)*
- The real end-to-end test as 11 steps, each with what to do, what you should see, a link to the right page, and a **live tick** when it has really happened (read from the DB, no LLM):
  1. Setup ready (profile, preferences, email template, an LLM key)
  2. Gmail connected (configured, From = profile email)
  3. Extension capturing (at least one post captured; last capture time)
  4. Processed (posts went through filters + LLM)
  5. Drafts written
  6. Dry-run test email (`test_sent`)
  7. First real email, to **your own second address** first (`sent`)
  8. Reply detected (Check now)
  9. Follow-up drafted
  10. Apply-manually note
  11. Go live (dry run off)
- It also shows the steps that can't be ticked automatically: tagging an outcome, and checking your inbox / Sent folder.
- Plus "Before you start" and "Safety" notes.
- `GET /api/today` gains a `progress` object: total posts, processed, drafts, test sends, real sends, replies, follow-ups drafted, notes written, last capture time, dry run.

**Out**
- Deleting backups automatically.
- Resetting the extension's own counters (they're just display; the extension keeps working with a fresh DB).

## Files touched
- `server/src/scripts/reset-db.ts`, `server/package.json`, `package.json`
- `server/src/routes/today.ts`
- `client/src/components/{GuidePage,Sidebar}.tsx`, `client/src/App.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`
- `server/test/today.test.ts`, `README.md`, `PLAN.md`, this doc

## How to test
- `npm test`: the reset script on a temp DB (moves the files, refuses when the API answers, dry run moves nothing), and `progress` counts.
- Run the Guide on real data.

## Status
**Done.**
- **`npm run db:reset`:** built as scoped. It checks the API by calling `/api/health` (`app: "hireloop"`), and moves `.db`, `-wal` and `-shm` with one timestamp.
- **Guide page:** 11 steps with live ticks. The current step is highlighted, and each step has a link to the right page.
  - **Step 7** sends two real emails to the owner's own addresses: A, a second account to reply from (HireLoop ignores replies from the sending address itself), and B, `name+followup@gmail.com` with no reply, for the follow-up test. Each address is a different string, so the 30-day rule doesn't block either.
  - **Follow-up test tip:** set `after_working_days: 1` temporarily.
- **Tests:** `npm test` **123/123**. New tests in `today.test.ts`: the `progress` counts, and reset (moves and never erases, dry run moves nothing, no files → nothing, detects a running API). `npm run typecheck` and `npm run build` pass.
- **Owner's database reset on 2026-11-16:** the owner's API dev server (`npm run dev` in `server/`) was stopped, the UI left running, then `npm run db:reset` ran.
  - It moved `hireloop.db`, `-wal` and `-shm` (101 posts, 22 drafts, 1 test send) to `data/backups/hireloop-2026-11-16T11-33-30-572Z.db*`.
  - Profile files, `server/.env` and the extension were untouched.
  - The next `npm run dev` creates a fresh v8 database.
