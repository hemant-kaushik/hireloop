# 035 — Job details on Posts rows + fixes to the background full-JD reader

Took number 035, so the planned changes in `docs/029` move up one (Claude worker 036 … Hunter 043).

## Goal
1. See experience, salary, tech stack and location on every Posts row without opening it.
2. Make the 034 background full-JD reader reliable, and make it say why when it isn't running.

## What was observed (2026-12-05, owner's database, read-only)
- 9 approved snippet-only Naukri jobs; `pending-jd` offers all 9.
- `jd_fetch` is empty and no `jd_fetch` upgrade or `jd_fetch_failed` event exists: no attempt ever reported back.

## Scope

### In
- Posts rows: experience, location (+ work mode), salary (only when the post states one), tech stack.
- Salary is read from the post text by plain code (`server/src/lib/salary.ts`): free, works on posts already stored,
  no re-extraction. Not shown for job lists (a number there could belong to another role).
- Extension (0.3.2):
  - The driver checks again every 30 s and on in-page navigation, not only on page load / tab switch (approving jobs
    with the site visible in another window never started it).
  - The page is read at most 2.5 s after it starts changing, even if it never stops (a busy page could postpone the
    read until the 25 s timeout).
  - A failed read (timeout, closed tab, blocked) is recorded by the background worker, so it isn't lost when you
    navigate the driving tab away.
  - The popup says what the reader did last on a site, or why it isn't opening anything.

### Out
- Changing 034's limits. Salary extraction by the LLM, salary filters (planned with Japan filters).

## Files touched
- new: `server/src/lib/salary.ts`, `server/test/salary.test.ts`
- `server/src/routes/posts.ts`
- `client/src/lib/api.ts`, `client/src/components/PostsPage.tsx`, `client/src/styles.css`
- `extension/jobs-content.js`, `extension/background.js`, `extension/popup.js`, `extension/manifest.json`
- `docs/029-…`, `PLAN.md` (renumbering)

## How to test
- `npm test`, `npm run typecheck`, `npm run build`.
- Extension: headless Chrome with a copy of the extension pointed at a throwaway API and a fake local Naukri page.
- Manual: reload the extension (0.3.2), refresh the naukri.com tab, keep it visible; the popup shows the reader's line.

## Status
Built (2026-12-05), on branch `HL-17`, not committed.
- `npm test` → 193 pass (2 new in `salary.test.ts`); typecheck clean; build passes.
- Headless Chrome, extension copy → throwaway API + fake Naukri: a job approved after the site tab had loaded was
  picked up by the re-check, read in a background tab from a late-rendering, constantly changing page (33 s), tagged
  `via: jd_fetch`, and the tab closed.
- Salary found on 55 of 339 fitting single-role posts already in the owner's database (read-only check).
- Posts rows checked by screenshot on a throwaway copy of the database.

**Not checked yet:** against the live naukri.com. The fixes cover real faults, but why no attempt was recorded on
the owner's machine isn't proven (an extension not reloaded since 034 would also explain it). The popup's new line
tells which.
