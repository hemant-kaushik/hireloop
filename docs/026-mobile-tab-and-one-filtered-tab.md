# 026 — 📱 Mobile tab for accepted phone-only posts; one Filtered out tab

## Goal
Accepted posts that can only be called get their own list. Every dropped post, whatever the reason, is in one tab that shows why it was dropped.

## Owner request (2026-11-18)
1. "Don't move [an accepted phone-only post] to Accepted: put it in a new tab, Mobile."
2. "Show all the posts that are filtered out, no matter what the reason, in one tab, showing the post details and the reason it was filtered out."

## Scope
**In**
- **📱 Mobile** (new Posts tab): 📞 Phone posts you accepted that have no email for their best role, so there's nothing to draft and you call instead. **Accepted** no longer lists them. Accept on such a post says "Moved to 📱 Mobile: call …".
- **Filtered out** now holds every dropped post:
  - pre-filtered (free rules: too old, no hiring signal, internship, low salary…)
  - blocked author
  - not a job (LLM)
  - filtered out by your rules (experience, location, min score…)
  
  The separate Not a job, Pre-filtered and Blocked tabs are gone; their counts are part of Filtered out.
- Each row in that tab shows a badge with the stage (Pre-filtered / Blocked / Not a job / Filtered out) and the full reason under the post summary. The expanded card shows the post, the extracted job when there is one, and the reason (per role for job lists), as before.
- Views only: post statuses don't change. `GET /api/posts?status=not_job` and the others still work.

**Out**
- Call tracking (called / no answer) for Mobile.

## Files touched
- `server/src/routes/posts.ts`, `client/src/components/PostsPage.tsx`, `client/src/styles.css`
- `server/test/decisions.test.ts`, `PLAN.md`, `README.md`, this doc.

## How to test
- `npm test`: accepting a phone-only post puts it in Mobile, not Accepted. Filtered out lists pre-filtered, not-a-job and rule-filtered posts. The tab counts still add up to All.
- By hand: Posts → Filtered out shows each post's reason in the row.

## Status
✅ Built (2026-11-18), on branch `HL-11` (with 024 and 025, uncommitted).
- `routes/posts.ts`:
  - `PHONE_ONLY` (phone status, no email for the best role) gives the new `mobile` view; `accepted` excludes those posts
  - the `filtered_out` view covers `filtered_out`, `rejected_prefilter`, `blocked` and `not_job`; their own counts are folded into it
  - Accept on a phone-only post returns "Moved to 📱 Mobile…"
- Posts page:
  - **📱 Mobile** tab after Accepted
  - the Not a job tab is removed (its posts are in Filtered out)
  - rows of dropped posts show a red "Why: …" line with the full reason (hover for all of it), plus the stage badge
  - a phone-only accepted post shows "📱 To call"
- Tests: 152 pass, with 2 new in `decisions.test.ts` (Mobile; one Filtered out tab with reasons, counts still add up to All). Typecheck and client build are clean.
- Live (running server): Filtered out 392 = every dropped post (pre-filtered, not a job, your rules).
