# 034 — Full job description for approved job-site jobs

Follow-up to 033. Branch `HL-16` (on top of 033).

## Owner request (2026-12-03)
Testing 033 on Naukri: the search list only has a one-line snippet per job, so HireLoop stored "snippet only" jobs. Of
the options offered, the owner chose **option 3**: once you approve a job, the extension reads its full description
by itself; you don't open each job.

## Goal
Every job you approve from Naukri, Indeed or Wellfound gets its full description (needed for the email, the tailored
resume and the referral messages in Phase 3), with the fewest automated page loads possible: only approved jobs, only
while you're on that site, one background tab at a time, with daily limits.

## Scope

### In
- **Accept works on Apply-manually jobs.**
  - Today only matched / phone / contract jobs can be accepted, but most job-site and job-board jobs have no HR email,
    so they're Apply manually. Accept on one marks it as a job you want. There's nothing to draft, so no LLM call.
    It stays in the Apply manually tab until you mark it applied.
  - **To approve** (031) now also lists undecided Apply-manually jobs, so bulk approve covers them.
- **Pending list (server).** `GET /api/ingest/jobs/pending-jd?site=naukri` returns the approved (`decision =
  accepted`), snippet-only (`parse_quality = truncated`) jobs of that site, from every profile, deduplicated by key.
  - Jobs tried 3 times, or tried in the last 30 minutes, are left out. Attempts are kept in `data/shared.db`
    (`jd_fetch`).
  - `POST /api/ingest/jobs/jd-failed { key, reason }` records a failed try and logs `jd_fetch_failed` in each profile
    that has the job.
- **Background tab (extension), only while you're on that site.** Owner's choice, 2026-12-03, after the check below.
  - While a Naukri / Indeed / Wellfound tab is open and **visible**, the extension takes that site's pending jobs and
    opens each one in a **background tab**: inactive, next to yours; you stay where you are.
  - The page loads normally and the 033 capture reads its full description. The tab closes as soon as the description
    is read, or after 25 s.
  - The result goes through `/api/ingest/jobs` like a job you opened yourself: the snippet is replaced, and the job
    keeps your decision.
  - Limits:

    | Limit | Value | Meaning |
    |---|---|---|
    | When | that site's tab open and visible | stops when you close it or switch away; never runs while you're away |
    | Per visit | 10 jobs | per page load on that site |
    | Per day | 30 jobs per site | counted from local midnight |
    | Pace | one tab at a time, a random 6–12 s before each | |
    | Per tab | until the description is read, max 25 s | |
    | Retries | 3 per job, ≥ 30 min apart | then skipped ("Open to read full JD" still works) |
    | Stop | for the day on that site | at once on a login page, captcha or security check |

  - Never clicks, scrolls, applies or submits anything. Respects the popup's pause switch and its own on/off switch.
- **Why a tab and not a quiet background read** (checked 2026-12-03, one plain request per site):
  - Wellfound's page includes the job data (JSON-LD).
  - Naukri sends an empty "Loading job details" page and fills it in with its own scripts.
  - Indeed answered with a bot check ("Authenticating…").

  A real page load in your own Chrome works the same on all three.
- **Popup**:
  - a switch "Read full JD of approved jobs" (on by default, the owner chose this)
  - today's count per site
  - "N approved jobs wait for their full JD: open naukri.com"
- **Instahyre is not included**: its jobs have no page of their own (they open in a pop-up on the opportunities page),
  so there's nothing to fetch. You open the pop-up once.
- Every fetch, success and failure is logged: `ingest_updated` (with `source: jd_fetch`) / `jd_fetch_failed`.

### Out
- Reading jobs you haven't approved (option 2), or fetching from the server.
- Quiet background requests (`fetch`) to the job sites: they don't work on Naukri and Indeed (above).
- Opening windows, focusing a tab, or running while no tab of that site is visible.
- Instahyre (above).

## Design
```
you Accept a snippet-only Naukri job (Posts / To approve)
...later, you're on naukri.com (tab visible)
jobs-content.js (that tab, the "driver"):
  limits ok (switch on, not paused, < 30 today, not stopped today, < 10 this visit)?
  → background "hl:jd:pending" → GET /api/ingest/jobs/pending-jd?site=naukri → [{key, url}]
  for each: wait 6–12 s → background "hl:jd:open" {key, url}
    background: chrome.tabs.create({ url, active: false, openerTabId }) → remembers tab → key
      the new tab's jobs-content.js captures as usual ("hl:jobs"); background tags those jobs via: "jd_fetch"
      and answers "done" when the job arrives with its full description
      the new tab sees a login / captcha page → "hl:jd:blocked" → answer "blocked"
      25 s without either → answer "timeout"
    background closes the tab
  done → count it · timeout → POST /api/ingest/jobs/jd-failed · blocked → stop this site for today
```
- The driver runs in the visible site tab (which stays alive), not in the service worker (which Chrome can stop
  between events). The worker only opens, watches and closes one tab per request.
- A background tab is hidden, so its own content script never starts a driver: only a visible tab drives.
- Login / captcha / security-check detection: selectors in `HL_JOB_SELECTORS.blocked`.

## Files touched
- `server/src/routes/posts.ts` (Accept on Apply manually; To approve view), `server/src/routes/ingest.ts`
  (pending / failed routes), `server/src/db/migrations.ts` (shared v3 `jd_fetch`)
- `extension/selectors.js` (`blocked`), `extension/jobsites.js` (`isBlocked`), `extension/jobs-content.js` (the driver), `extension/background.js` (open / watch / close one tab),
  `extension/popup.html`, `extension/popup.js`, `extension/manifest.json` (0.3.1), `extension/test/jobsites.test.html`
- `client/src/components/PostsPage.tsx` (Accept on Apply manually, selectable there)
- `server/test/jobsites.test.ts`, `server/test/profiles.test.ts` (message), `README.md`, `extension/README.md`,
  `PLAN.md`, `docs/029-…`

## How to test
- `npm test`: Accept on Apply manually (no draft, no LLM call); To approve includes it; the pending list (site filter,
  only accepted + snippet, every profile, dedupe, attempts / cool-down); failures recorded; a fetched full JD upgrades
  the job and keeps the decision.
- `extension/test/jobsites.test.html`: login / captcha pages are recognised, job pages aren't.
- Manual: approve a snippet-only Naukri job, open naukri.com, a background tab opens and closes within ~30 s, the job
  loses "snippet only".

## Status
Built (2026-12-03), on branch `HL-16` (with 033).

**What was built**
- Server:
  - Accept on Apply-manually jobs (no draft, no LLM call). To approve includes undecided Apply-manually jobs.
  - `GET /api/ingest/jobs/pending-jd`, `POST /api/ingest/jobs/jd-failed`, shared v3 `jd_fetch`.
  - Full JDs read this way are logged with `via: "jd_fetch"`.
- Extension:
  - `HL_JOB_SELECTORS.blocked` + `HL_JOBS.isBlocked`
  - the driver in `jobs-content.js` (visible tab only)
  - open / watch / close one background tab in `background.js` (tabs it opened are remembered in session storage and
    closed after a worker restart)
  - popup switch and counts; manifest 0.3.1
- UI: Accept and bulk select on Apply manually; row note "Accepted · full JD on your next visit to the site".
- CLAUDE.md: a rule naming this as the only automation allowed on the job sites.
- Plans: this change took number 034, so the later changes moved up one (Claude worker 035 … Hunter 042) in
  `docs/029` and `PLAN.md`.

**Design change while building** (owner's choice, see Scope): a quiet `fetch` of the job page was planned first, but
Naukri's raw page has no job data (its scripts load it) and Indeed answered with a bot check. So a real page load in
a background tab is used instead.

**Tests**
- `npm test` → 191 pass: 3 new, plus 1 message updated in `profiles.test.ts`.
- While running them, a date bug in 032's `sources.test.ts` showed up: it pinned "now" to 2026-11-27 but the board
  readers use the real clock. Now fixed.
- `extension/test/jobsites.test.html` → all 20 pass (5 new: login, captcha and Cloudflare pages recognised; normal pages
  not).
- The 8 saved real pages → none mistaken for a block.
- Server and client typecheck; client builds.

**Not checked yet:** the background tabs live in your Chrome (this needs the reloaded extension, a real approved
snippet-only job, and the site open). Indeed's bot check may still appear for background tabs. If it does, Indeed
stops for the day and you open those jobs yourself.

**Open questions:** none.
