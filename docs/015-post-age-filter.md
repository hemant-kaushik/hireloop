# 015 — Only posts from the last 7 days

## Goal
Old hiring posts are mostly filled roles. Only consider posts LinkedIn shows as posted within the last 7 days. Older ones are dropped for free, before the LLM, with a reason.

## Why
In the owner's DB (101 posts, 2026-11-16), ~58 posts carry labels like `8mo`, `1yr`, `3w` and only 5 are ≤ 4 days old. 34 have no label.

## Owner decisions (2026-11-16)
- **Server pre-filter**, not the extension. The extension keeps sending what's on screen; the server drops old posts with a logged reason. Editable in `preferences.yaml`; Re-apply rules also clears old posts already saved.
- **Strict:** a post is kept only if its label says it's less than 7 days old (`now`, `5m`, `19h`, `6d`). `1w` means 7–13 days on LinkedIn, so it's **dropped**.
- **No label → kept.** These are usually fresh feed items whose label wasn't read.

## Scope
**In**
- `preferences.yaml`: `max_post_age_days: 7` (whole number 1–365). If missing, the filter is off; the example file and the owner's file set it to 7.
- `pipeline/post-age.ts`:
  - `ageDays(label)`: `now`/`just now`/`Ns`/`Nm`/`Nh` → 0, `Nd` → N, `Nw` → 7N, `Nmo` → 30N, `Ny`/`Nyr` → 365N. Unknown → null.
  - Age is measured **when the post was captured**: the label is relative to that moment. So a decision never changes on its own as days pass, and matched or emailed posts don't flip later.
- `prefilter()` gets the post's `posted_label`. Order:
  1. blocked author
  2. **post age**: `rejected_prefilter`, rule `old_post`, reason "Posted 2w ago (older than 7 days)"
  3. hiring signal and the other rules
- Callers pass the label: Process, Re-apply rules, replay's what-if.
- **A matched post that a rule change drops** (e.g. Re-apply with this filter): its unsent draft in **To review** is moved to **Rejected**, with the reason. Queued (approved) and sent emails are not touched. **Back to review** works if you change your mind.
- Logged to `events` like every pre-filter decision; `npm run replay` groups it as "Posted too long ago".

**Out**
- Filtering inside the extension (owner chose the server).
- Guessing a date for posts without a label.

## Files touched
- `server/src/pipeline/{post-age,prefilter,process,drafts}.ts`, `server/src/lib/profile.ts`, `server/src/scripts/replay.ts`
- `profile/preferences.example.yaml`, the owner's `profile/preferences.yaml`
- tests, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`.
2. `npm run replay` shows which saved posts would move to Pre-filtered ("Posted … ago").
3. In the UI, click **Re-apply rules**. Old posts go to Pre-filtered; drafts for them leave To review.

## Status
**Done.** Built as scoped.
- **Pre-filter order:** blocked author → **post age** → hiring signal → the other rules. Reason "Posted 2w ago (older than 7 days)", rule `old_post`, logged as `prefilter_reject`.
- **When a status changes:** any change from `matched` to something else (Re-apply, Re-extract, this filter) moves that post's **unsent** drafts to Rejected, with the reason (`draft_retired` event). **Back to review** brings one back. Approving it fails with 409 until the post is matched again. Queued and sent emails are untouched.
- **Tests:** `npm test` **103/103**, typecheck passes. New tests:
  - label parsing (`now`…`2y`, unknown → null), 6d kept / 1w dropped / no label kept / filter off, block list still first
  - Re-apply with the filter drops a `3w` post, keeps a `2d` one, retires its draft, then reopen + approve → 409
- **Owner's `preferences.yaml`:** `max_post_age_days: 7` added.
- **`npm run replay` what-if on the owner's DB** (read-only, not applied): Re-apply would move **44** posts to Pre-filtered for age: 20 matched, 20 filtered out, 4 Apply manually. The 20 matched posts' drafts would leave To review.

### Owner step
Click **Re-apply rules** on the Posts page when ready (no LLM calls).
