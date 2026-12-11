# 040 — Japan sources: Japan Dev (server) + TokyoDev (extension)

## Owner request (2026-12-09)
Build the Japan phase before referrals (plan change: `docs/029` decisions 18–23, `PLAN.md` Phase 8). This is its
first part: get Japan jobs in.

## Goal
Japan jobs flow into HireLoop like the other job sources: Japan Dev fetched by the server, TokyoDev read by the
extension from pages you open, and Google Jobs searches in Japan.

## Scope

### In
- **Japan Dev** (`japandev`), fetched by the server:
  - Job links come from Japan Dev's sitemap (`/cdn/sitemaps/sitemap.xml`, about 280 jobs). Its robots.txt allows this.
  - Title gate **before** downloading a job: the words in the job's link (`…/jobs/dinii/dinii-senior-software-engineer-q41fc0`)
    must fit your title keywords / roles. The real title is checked again after the download.
  - Only jobs not already stored are downloaded. One request every 2–4 s, at most `JAPANDEV_MAX_JOBS` (default 40)
    job pages per fetch, honest User-Agent. Later fetches download only new jobs.
  - Each job page: the schema.org **JobPosting** (title, company, full description, salary in JPY, Tokyo / Japan,
    posting date, who may apply) and Japan Dev's own page data for **Japanese level, English level, visa
    sponsorship, apply from abroad / Japan only, remote level, apply link or apply email**. These go in the job's
    header lines (`Japanese: not required`, `Visa sponsorship: yes`, …) for 041 to show and filter on.
  - Turned on with `sources.japandev: true` (a checkbox on Setup → Job sources). Runs with **Fetch jobs now** and
    the daily `fetch_at`, like the other sources.
- **TokyoDev** (`tokyodev`), read by the extension (the server gets a Cloudflare 403):
  - Only pages you open, never opened, clicked or scrolled by the extension (same rule as Naukri).
  - Job page: JSON-LD JobPosting first, then the page's `h1` / main text as a backup. Job list: each job link
    (`/companies/<company>/jobs/<job>`) is a snippet-only job (`partial`), upgraded when you open the job.
  - Key `td:<hash of company/job>`.
- **Google Jobs in Japan**: a query whose location mentions Japan (`backend engineer | Tokyo, Japan`) is sent with
  `gl=jp`.
- Source names everywhere (Posts badges, popup, `CLAUDE.md` job-site list, extension manifest + README).

### Out (041 and later)
- **(Fixed by 041.)** Until 041, Japan jobs are dropped by the "Outside India" rule. 041 makes the location rules country-aware
  (Japan section in Setup, All / Japan / India switch, badges, job fields). If you want to see Japan jobs before
  041, untick "Outside India" in Setup.
- Japan-specific roles / title keywords (041's Japan section). 040 uses `sources.title_keywords`, else your roles.
- Removing jobs that disappeared from Japan Dev (same as the other boards: not done).
- Japanese documents (042).

## Design
- `server/src/sources/japandev.ts`
  - `parseSitemap(xml)` → job URLs; `slugTitle(url)` → words for the title gate.
  - `parseJapanDevJob(url, html)` → `SourceJob | null`: JSON-LD JobPosting + `__NUXT_DATA__` (Nuxt's flat
    "devalue" array, resolved by a small reader with a depth limit; the job is the object whose `slug` is the page's).
    If the Nuxt data is missing or changes, the job still comes in from the JSON-LD alone, with fewer facts.
  - `fetchJapanDev(opts)` → `{ jobs, found, calls }` with `isKnown(key)`, `keywords`, `maxJobs`, `delayMs` injectable
    (tests run with no delay and a fake fetch).
  - Key `jd:<slug>`. Header lines: Location `Tokyo, Japan`, Salary `¥9,000,000–¥15,000,000 a year`, Japanese,
    English, Visa sponsorship, Apply from abroad, Remote, Type, Level, Apply (link or email).
  - Apply email: when Japan Dev lists one (e.g. `company@japan-dev.com`, Japan Dev's application inbox), it's in the
    text, so the job can get an email draft like any post with an email. You still approve every email.
- `http.ts`: `getText()` next to `getJSON()` (same timeout, User-Agent, errors).
- `sources/index.ts`: `japandev` is a target when switched on; `found` = jobs in the sitemap.
- `lib/profile.ts`: `sources.japandev` boolean (default false). `routes/sources.ts`: writes booleans as booleans.
- `serpapi.ts`: `gl=jp` when the location mentions Japan or a big Japanese city.
- Extension: `selectors.js` (`HL_JOB_SELECTORS.tokyodev`, host), `jobsites.js` (`tokyodev` cards + detail),
  `manifest.json` (match `https://www.tokyodev.com/*`, version 0.5.0), `popup.js` name.
- Server `ingest.ts` `SITES.tokyodev`; `types.ts` sources; `prefilter.ts` + client `JOB_BOARD` / `JOB_SITE` sets.

## Files touched
`server/src/sources/{japandev,http,index,serpapi,types}.ts`, `server/src/lib/profile.ts`,
`server/src/routes/{sources,ingest}.ts`, `server/src/pipeline/prefilter.ts`, `server/.env.example`,
`server/src/config.ts`, `server/test/{sources,jobsites}.test.ts`, `client/src/components/{SourcesCard,PostsPage}.tsx`,
`client/src/lib/api.ts`, `extension/{selectors,jobsites,popup}.js`, `extension/manifest.json`,
`extension/README.md`, `extension/test/jobsites.test.html`, `profile/preferences.example.yaml`, `CLAUDE.md`,
`PLAN.md`, `docs/029`.

## How to test
- `npm test`: Japan Dev sitemap, slug gate, job parsing (JSON-LD + page data, and JSON-LD only), fetch (known jobs
  skipped, cap, title gate, errors), TokyoDev `cleanSiteJob`, `gl=jp`.
- Extension: open `extension/test/jobsites.test.html` (synthetic TokyoDev pages), all green.
- Manual: tick Japan Dev on Setup → Job sources → Fetch jobs now → Japan Dev jobs on Posts with Japanese / visa
  lines in their text. Open a TokyoDev job in Chrome → it appears on Posts.

## Status
Built (2026-12-09) on branch `HL-20`, not committed.

- Built as designed, with these differences:
  - Limits are read from the environment on each use: `JAPANDEV_MAX_JOBS` (default 40) and `JAPANDEV_DELAY_MS`
    (default 3000, ±1 s at random; tests set 0). Not added to `server/.env.example` (no access to that file in
    this session); the defaults apply without it.
  - A Japan Dev job page lists its own job twice in its page data (the full record and a shorter "featured jobs"
    copy); the fullest record is used.
  - A page that fails is retried on the next fetch (it isn't stored). Notes such as "33 more new job(s) next fetch"
    or "1 page(s) failed" show in the last-fetch table's error column; the jobs that came in are kept.
- Tests: `npm test` → 203 pass (9 new in `test/japan-sources.test.ts`, 1 updated in `sources.test.ts`);
  typecheck and build pass. Extension: `test/jobsites.test.html` in headless Chrome → all 19 pass (4 new TokyoDev).
- Real check (2026-12-09, throwaway DB): the sitemap had 280 jobs; 35 fit `backend / full stack / node`; 2 job
  pages downloaded and parsed with location, Japanese level, English level, visa, apply from abroad, remote, type,
  level and apply email.

### Open
- **TokyoDev's selectors are untested on a real page**: TokyoDev blocks every script (Cloudflare), so the parser
  was written for its JSON-LD and its `/companies/<c>/jobs/<j>` links. Open a TokyoDev job in Chrome after
  reloading the extension: if it doesn't show on Posts, save the job page and the job list into
  `extension/test/pages/` and the selectors get fixed from them.
- ~~Japan jobs are still dropped by "Outside India" until 041.~~ Fixed by 041 (`docs/041`).
- Japan Dev lists an apply email (`<company>@japan-dev.com`, its application inbox) for many jobs, so those jobs
  can get an email draft. You approve each one; say if you'd rather they always go to Apply manually.
