# 024 — Emailed and Applied tabs on Posts

## Goal
The Matched and 📞 Phone tabs should list only posts that still need an email. Posts you're done with move to their own tabs.

## Owner request (2026-11-18)
"If I have already sent the email for a post, why is it still in the Matched tab? Matched / Phone should show only posts that are new to send. Done ones go to different tabs."

## Scope
**In**
- **Done (emailed):** the post has an email draft that is:
  - `approved` or `sending` (queued: it will go out on its own)
  - `sent`
  - `skipped` (you already emailed that address recently, so it won't be emailed again)
- **Done (applied):** an Apply-manually post whose note is marked **applied** (`notes.applied_at`).
- Posts API: `GET /api/posts?status=…` now treats some statuses as tabs.
  - `matched` and `phone`: only posts that aren't emailed yet.
  - `emailed` (new): matched + phone posts that are emailed, newest send first.
  - `no_email`: only posts not marked applied.
  - `applied` (new): Apply-manually posts marked applied.
  - The counts follow the same split.
  - A phone-only post (no email) can't be emailed, so it stays in Phone.
- UI: new Posts tabs **✉ Emailed** (after 📞 Phone) and **✓ Applied** (after Apply manually).

**Out**
- Not counted as done:
  - a dry-run test send (`test_sent`)
  - a rejected draft
  - a failed send
  
  Those posts stay in Matched / Phone so you can act on them.
- Call tracking for phone leads.
- The post `status` column doesn't change. These are views, so Re-apply rules and Stats are unaffected.

## Files touched
- `server/src/routes/posts.ts`
- `client/src/components/PostsPage.tsx`
- `server/test/post-instructions.test.ts`, `server/test/send.test.ts`
- `PLAN.md`, `README.md`, this doc.

## How to test
- `npm test`: a matched post with a sent draft is listed in Emailed, not in Matched. The counts match. An applied note moves its post to Applied.
- By hand: Posts → Matched has no post you've already emailed; ✉ Emailed lists them.

## Status
✅ Built (2026-11-18), on branch `HL-11`.
- `routes/posts.ts`:
  - `TAB_WHERE` adds views for `matched` / `phone` / `emailed` / `no_email` / `applied`, with counts to match
  - Emailed is sorted by the latest send or queue time; Applied by the applied time
- Posts page: new tabs **✉ Emailed** and **✓ Applied**. The "All" count is unchanged, because the views split the same posts.
- Tests: 142 pass.
  - New: `post-instructions.test.ts` checks that a `test_sent` draft stays in Matched, a `sent` one moves to Emailed, and an applied note moves to Applied.
  - Updated: the Apply-manually test (`send.test.ts`) now finds the applied post under `applied`.
- On the owner's DB (running server): Matched 2, Phone 0, ✉ Emailed 4, Apply manually 4, ✓ Applied 0.
