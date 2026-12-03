# 033 — Extension capture: Naukri, Indeed, Wellfound, Instahyre

Phase 2 of the 029 plan, after 032 (server job sources). Branch `HL-16`.

## Goal
The extension reads job lists and job pages **you open** on Naukri, Indeed, Wellfound and Instahyre, the same way it
reads LinkedIn posts: no clicks, no scrolling, no server fetching (decision 1 in 029). Every job goes through the same
pipeline as the 032 job-board jobs: stored for every profile, duplicates merged, pre-filter → LLM → each profile's
rules → To approve.

## Owner input (2026-11-27)
Sites used: LinkedIn (already captured), Naukri, Wellfound, Instahyre, **Indeed** (added to the plan). Saved pages for
writing the selectors: `extension/test/pages/{naukri,indeed,wellfound,instahyre}-{search,job}.html` (gitignored).

## What the saved pages show
| Site | Search list | Job page | Job key |
|---|---|---|---|
| Naukri | `.srp-jobtuple-wrapper[data-job-id]`: title, company, experience, location, skills, snippet, "3+ weeks ago" | JobPosting JSON-LD (+ readable classes as backup) | `data-job-id` = JSON-LD `identifier.value` |
| Indeed | `a[data-jk]` cards with `data-testid` company-name / text-location / belowJobSnippet; the search page also shows the open job's full panel | `data-testid` vj-job-title / company-info-metadata, `.simple-job-description-html` | `jk` (card `data-jk`, page `?jk=` / `?vjk=`) |
| Wellfound | company block (`data-testid="startup-header"`) then a row per job: `/jobs/<id>-…` link, salary, "In office • Noida", "2 years of exp", "1 week ago" | JobPosting JSON-LD | `<id>` in `/jobs/<id>-…` |
| Instahyre | `.employer-block` cards: "Company - Title", location chip, skills (`ul#job-skills-<id>`) | the job opens in a pop-up on the same page: `.right-section-modal` h1 / company / location / experience, `#job-description` | the pop-up shows no job id, so company + title + city for both |

JSON-LD (the `schema.org/JobPosting` block sites publish for Google) is read first wherever it exists: it's a standard,
so it outlives class-name changes.

## Scope

### In
- `extension/jobsites.js`: per site, `cards(doc)` (search list) and `detail(doc, location)` (job page / open panel)
  → `{ site, key, title, company, location, experience, salary, skills[], postedLabel, url, applyUrl, description,
  partial }`. `partial` = a search card (snippet only).
- `extension/selectors.js`: a new `HL_JOB_SELECTORS` block with every job-site selector (CLAUDE.md: all DOM selectors
  in one file).
- `extension/jobs-content.js`: content script on the four sites. A MutationObserver re-reads the page when it changes
  (these sites are single-page apps), sends only new or longer jobs, and respects the popup's pause switch.
  Read-only: never clicks, scrolls or submits.
- `background.js`: `hl:jobs` messages go into their own persistent queue and are delivered to `POST /api/ingest/jobs`
  (same retry and badge behaviour as posts).
- `manifest.json`: content scripts for `naukri.com`, `*.indeed.com`, `wellfound.com`, `instahyre.com`; version 0.3.0.
- Server `POST /api/ingest/jobs` (max 100): checks site, key format, and that the job's own link is on that site; builds
  the text the same way as 032 (header lines, blank line, description) and calls `ingestJobs()` for every profile.
  - New sources `naukri | indeed | wellfound | instahyre`: same pre-filter as job boards (no hiring-signal check,
    location rules on the header).
  - Search cards are stored with `parse_quality = 'truncated'` (snippet only).
- **Full JD upgrade.** When you open a job whose card was captured earlier, the longer text replaces the snippet
  (same key, or same company + title + city).
  - If the job was already processed and you haven't decided on it (no drafts), it goes back to `new`, so Process reads
    the full JD (1 LLM call).
  - A decided job keeps its decision; the text is updated and logged.
- UI: source badges (Naukri, Indeed, Wellfound, Instahyre); a snippet-only job shows **"Open to read full JD"**
  (opens the job; the extension does the rest).
- Popup: job counts next to post counts.
- Tests: `extension/test/jobsites.test.html` (synthetic cards modelled on the saved pages, no real data, like
  `parse.test.html`); server tests for the new route and the upgrade rule; a local check of the parsers against the
  saved real pages in headless Chrome (not committed: the pages are gitignored).

### Out
- Auto-scrolling or opening pages on these sites (decision 1). LinkedIn's runner (027) is unchanged.
- Applying on these sites, or reading recruiter messages / your applications.
- Indeed's "Apply on company site" target (the button has no link in the page; the job's Indeed link is used).

## Design
```
naukri / indeed / wellfound / instahyre tab
  jobs-content.js: MutationObserver → HL_JOBS.parse(document, location) → new / longer jobs
  → chrome.runtime.sendMessage({ type: "hl:jobs", jobs })
background.js: jobQueue (chrome.storage) → POST /api/ingest/jobs (batches of 50, retry every minute)
server: validate → SourceJob (text = header + description) → ingestJobs() per profile
  same key / same company+title+city: longer text upgrades a snippet; else seen
```

## Files touched
- new: `extension/jobsites.js`, `extension/jobs-content.js`, `extension/test/jobsites.test.html`, `server/test/jobsites.test.ts`
- `extension/selectors.js`, `extension/manifest.json`, `extension/background.js`, `extension/popup.js`,
  `extension/popup.html`, `extension/README.md`
- `server/src/routes/ingest.ts`, `server/src/sources/types.ts`, `server/src/sources/boards.ts`,
  `server/src/sources/index.ts`, `server/src/pipeline/prefilter.ts`
- `client/src/components/PostsPage.tsx`, `client/src/lib/api.ts`
- `README.md`, `PLAN.md`

## How to test
- `npm test`: route validation (site, key, links), text built like 032, stored in every profile, snippet → full JD
  upgrade (undecided → back to new; decided → kept), duplicates across sites.
- Open `extension/test/jobsites.test.html` in Chrome: all green.
- Local only: headless Chrome runs `jobsites.js` on the 8 saved pages and prints what it read.
- Manual: reload the extension, open a Naukri search, open one job, check Posts → New.

## Status
Built (2026-11-27), on branch `HL-16`.

**What was built:** as in Scope.
- Extension: `jobsites.js`, `jobs-content.js`, `HL_JOB_SELECTORS`, job queue in `background.js`, popup line,
  manifest 0.3.0.
- Server: `POST /api/ingest/jobs` (`cleanSiteJob`, `ingestSiteJobs`) and the snippet → full JD upgrade in `ingestJobs`
  (also used by 032's job boards, where a refetch with the same text still changes nothing).
- UI: site badges, "snippet only", "Open to read full JD". The CLAUDE.md selectors rule now names the job sites too.

**Found while testing on the saved pages**
- A comma selector list ("a, b, h1") returns whichever element comes first *in the page*. On Indeed's search page the
  page heading won over the job title. Every list is now tried in order.
- Naukri's experience selector also matched the box that holds the salary ("0 - 3 yearsNot Disclosed"). It now matches
  only the experience element, and "Not disclosed" salaries are dropped.
- Wellfound's list doesn't always show "In office • City"; some rows show just "Noida" or "Delhi+1".
- "Just posted" / "Today" / "Yesterday" are now read as post ages (Indeed, Naukri wording). One 032 test changed with
  this.

**Tests**
- `npm test` → 188 pass (5 new in `jobsites.test.ts`).
- `extension/test/jobsites.test.html` → all 15 pass (run in headless Chrome).
- The 8 saved real pages, read by `jobsites.js` in headless Chrome (offline, page scripts removed) → 106 jobs:
  Naukri 20 + 1 full, Indeed 16 incl. the open panel, Wellfound 19 + 1 full, Instahyre 24 incl. the pop-up. Every one
  is accepted by the server route; card and page keys match on all four sites.
- Server and client typecheck; client builds.

**Not checked yet:** the extension live in your Chrome (reload it, browse each site, check Posts).

**Open questions**
- Instahyre shows no per-job link, so "Open" goes to the opportunities page; you open the job's pop-up there.
- Naukri's saved job page was from 2024 (posted 2024-02-20), so it would be dropped by the 7-day age filter; new
  pages will have recent dates.
