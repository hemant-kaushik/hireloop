# 016 — Phase 4 (part 2 of 4): Follow-ups

## Goal
One polite nudge when HR hasn't answered: **5 working days** after a real email, a follow-up draft from the owner's own template appears in To review. Once approved, it goes out as a reply **in the same Gmail thread**, never after a reply.

## Owner decisions (2026-11-16)
- 5 working days, **1 follow-up** per email.
- Text comes from the **owner's template in `email.yaml`** (no LLM), drafted automatically when due, reviewed before sending.
- Sent as `Re: <original subject>` in the same thread.
- **Reply guard:** right before a follow-up goes out, HireLoop reads **only that email's thread** (and messages from that HR address), read-only. If there's a reply (or a bounce), the follow-up is cancelled. This is the one exception to "Gmail is read only on Check now"; the owner agreed to it.

## Scope
**In**

*Template: `email.yaml` → `followup:`*
- `after_working_days` (default 5, 1–30) and `body`. Same placeholders as the first email, except the LLM slots (`{{intro}}`, `{{highlights}}` are an error here).
- Without a `followup:` block, follow-ups are off and the Setup page says so.
- The owner's `email.yaml` gets a starter text in their style.

*When a follow-up is drafted* (`pipeline/followups.ts`; no LLM, so it's free)
- For each email with: `kind = email`, status `sent` (real, not a dry-run test), no reply, no outcome tag, no follow-up yet.
- Due = `sent_at` + `after_working_days` of the **send window's days** (Mon–Fri) in its time zone.
- What it creates: a `drafted` row with `kind = followup` and `parent_id`. To / resume / greeting are copied from the email; subject = `Re: <subject>`; body from the template.
- Runs when the Drafts page loads and every 10 minutes in the sender loop. Logged as `followup_drafted`.

*Approve and send*
- **Approve** checks that the email has no reply and no outcome. The 30-day re-contact rule doesn't apply (it's the same conversation). The post doesn't need to still be `matched`.
- The sender sends it with `In-Reply-To` / `References` = the email's Message-ID, so Gmail threads it.
- **Reply guard before sending:** reads that thread + messages from the HR address (the same logic as Check now, for one email). New replies are stored as usual.
  - A reply or bounce → the follow-up becomes `skipped` ("They replied on …").
  - If Gmail can't be read → the follow-up is not sent, and is retried in 5 minutes (never sent blind).
- **Dry run:** goes to the owner like any email (`test_sent`). The guard still runs.
- **Re-apply / post filters** never retire a follow-up.

*DB (migration v8)*
- `drafts` gets `kind` (`email | followup`) and `parent_id`. Uniqueness becomes one row per (post, role, kind), plus one follow-up per email.
- SQLite can't drop a constraint, so `drafts` is rebuilt with SQLite's documented 12-step table rebuild (foreign keys off, copy, swap, `foreign_key_check`). Ids and `replies` links are kept.

*API / UI*
- Drafts include `kind`, `parent_id` and `parent` (subject, sent_at). Regenerate is refused for follow-ups (it's your template: edit the text).
- Cards show a **Follow-up** badge: "to your email of 16 Nov (no reply)". Regenerate and other roles are hidden for them.
- Posts page badge: "follow-up …".
- Check now only checks first emails. A follow-up's thread is the same thread.

**Out**
- More than one follow-up; follow-ups for Apply-manually notes.
- The LLM writing follow-ups (owner chose the template).

## Files touched
- `server/src/db/{index,migrations}.ts`
- `server/src/lib/email-settings.ts`
- `server/src/pipeline/{followups,drafts}.ts`
- `server/src/send/{mailer,sender}.ts`
- `server/src/replies/check.ts`
- `server/src/routes/{drafts,posts}.ts`
- `client/src/lib/api.ts`, `client/src/components/{DraftsPage,PostsPage}.tsx`, `client/src/styles.css`
- `profile/email.example.yaml`, the owner's `profile/email.yaml`
- tests, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, covering:
   - working-day maths and template validation
   - due / not due / replied / tagged / already followed up
   - approve rules
   - threading headers on the sent follow-up
   - the guard cancelling on a reply, and holding when Gmail fails
   - the v8 rebuild keeping ids and replies
2. Live: 5 working days after a real send with no reply, a follow-up shows in To review. Approve it; Gmail shows it under the first email in the same thread.

## Status
**Done (code). Waiting for a real email to come due** (5 working days after a real send).

### What was built
As scoped. Details worth knowing:
- **When it's due:** the calendar day (send time zone) of `sent_at` + 5 working days. Drafted on Drafts page load and every 10 min in the sender loop (only while the server runs).
- **What the draft copies:** To, resume, greeting and role come from the first email, so a resume you changed on the first email is kept. `{{company}}` comes from the job row.
- **The reply guard** is `scanOne()`, the same matching as Check now for one email: thread + messages from that HR address since the send. Anything new is stored as a reply (so the first email moves to Replied). It's logged as `reply_guard`; a hold is logged as `followup_held`.
- **When the guard runs:** for dry-run follow-ups too, and it uses the first email's cached thread id.
- **Stops:** tagging the first email with any outcome, or a reply recorded by Check now, makes approving the follow-up return 409, and the sender skips it.
- **Check now** only checks first emails (`kind = email`). A follow-up lives in the same thread, so replies are credited to the first email.
- **v8 migration:** `db/index.ts` now supports migrations marked `-- @fk-off`. Foreign keys go off around the transaction and `PRAGMA foreign_key_check` runs before COMMIT.
  - Run on a **copy** of the owner's DB: v8, 22/22 drafts kept, 0 foreign-key problems, `replies` still references `drafts`.

### Test results (2026-11-16)
- `npm test`: **108/108**. New `followups.test.ts` (5 tests) covers:
  - working days over a weekend
  - due vs not due / replied / tagged / dry-run test send, drafted from the template with the first email's resume and greeting, never twice, Regenerate refused, never retired by rule changes
  - approve ignores the 30-day rule; sent with `In-Reply-To`/`References`
  - guard cancels on a reply (and marks the first email Replied)
  - guard holds when Gmail is down
  - tagging the first email blocks approval
- `drafts.test.ts` adds `followup:` validation (LLM slots refused; missing block → warning).
- `npm run typecheck`, `npm run build`: pass.
- Owner's `email.yaml` got a `followup:` block (starter text in their style); it validates with no warnings.

### Owner steps
- Nothing to do now. Once a real email has gone unanswered for 5 working days, a **Follow-up** card appears in To review. Edit, approve, and it goes out in the same thread.
- Change the text or the number of days in `profile/email.yaml` → `followup:`.
