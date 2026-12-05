# 037 — Compact Posts rows, job facts first; remove bulk Approve / Reject and leftover profile data

## Owner request (2026-12-05)
Remove bulk Approve / Reject and the leftover data of 036. On each Posts row, highlight experience, location, salary,
tech stack and where the job was captured, so they're seen first; keep them on one line (smaller font if needed) so as
many posts as possible fit on the screen.

## Goal
Scan many jobs quickly, one decision at a time.

## Scope

### In
- Remove 031's bulk Approve / Reject: row checkboxes, the bulk bar, `POST /api/posts/decisions`, its test and styles.
  The **To approve** tab stays.
- Delete the unused profile data: `profile/avantika/`, `data/profiles/`, `data/shared.db`, the `__AVANTIKA` lines in
  `server/.env`. `data/backups/pre-036/` stays.
- Posts rows:
  - under the title, one highlighted line: source, experience, location (+ work mode), salary, tech stack; cut with
    "…" when too long, full value on hover;
  - job-board / job-site posts with no extraction (pre-filtered, new) take these from their own header lines
    (`Location:`, `Experience:`, `Salary:`, `Skills:`);
  - one line of summary, or the drop reason for dropped posts;
  - smaller fonts and padding; status and its note share a line.

### Out
- The expanded card, other pages, how salary is read (035).

## Files touched
`client/src/components/PostsPage.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`, `server/src/routes/posts.ts`,
`server/test/jobsites.test.ts`, `README.md`, `PLAN.md`, `TESTING.md`, `docs/029`.

## How to test
`npm test`, `npm run typecheck`, `npm run build`; Posts page by eye.

## Status
Built (2026-12-05), on branch `HL-17`, not committed.

- Bulk Approve / Reject removed (UI, route, test). The To approve tab stays.
- Deleted: `profile/avantika/` (3 settings files), `data/profiles/` (its database: 1408 captured posts, no drafts, no
  decisions), `data/shared.db`, and the 4 second-profile lines in `server/.env`. `data/backups/pre-036/` still holds
  copies of the two databases (not of the `profile/avantika/` files).
- Posts rows as designed: about 71 px each (checked by screenshot on a throwaway copy, at 1400 and 1100 px wide). The
  Posts header is also shorter (no subtitle, smaller tabs), and between 781 and 1300 px the avatar is hidden and the
  other columns narrowed.
- `npm test` → 180 pass; typecheck and build pass.
- Follow-up (owner: too bold): the facts keep a light tint but use normal weight; the source tag is grey instead of
  solid blue; title, author, badges, Accept and score are lighter too.
