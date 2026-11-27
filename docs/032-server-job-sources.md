# 032 — Server job sources: company job boards (Greenhouse, Lever, Ashby) + Google Jobs (SerpApi)

Phase 2 of the 029 plan. Branch `HL-15`.

## Goal
Bring in jobs without a browser: the server fetches company job boards and Google Jobs, and every job goes through the
same pipeline as a LinkedIn post (pre-filter → LLM extract → each profile's rules → To approve). One **Fetch jobs now**
button, plus an optional daily fetch.

## Scope

### In
- **Company job boards** (public JSON APIs, no key, made for this):
  - Greenhouse `https://boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true`
  - Lever `https://api.lever.co/v0/postings/<slug>?mode=json`
  - Ashby `https://api.ashbyhq.com/posting-api/job-board/<slug>`
  A `watchlist` of boards in `preferences.yaml`, e.g. `greenhouse:acme`, `lever:globex`, `ashby:initech`
  (the part after `:` is the company's slug in its job board URL).
- **Google Jobs via SerpApi** (optional; `SERPAPI_KEY` in `server/.env`; the free plan has 250 searches a month):
  one search per query, first page of results.
  - A monthly cap (`SERPAPI_MONTHLY_CAP`, default 200) stops fetching before the free quota runs out.
  - Each query can have its own location (`"node developer | Bengaluru, India"`).
- **Title gate before anything is stored.** Big boards list hundreds of jobs (sales, finance…). A job is kept only if
  its title matches a role from any profile's `roles` (whole words, same aliases as the rules), or
  `sources.title_keywords` when set. This keeps LLM calls down; skipped counts are shown.
- **Stored like a capture**, for every profile (as 030's ingest does):
  - key `gh:<slug>:<id>` / `lv:…` / `ab:…` / `sa:<hash>`
  - author = company, headline = "<Board> job board · <location>"
  - text = title, location, team, employment type, apply link and the description as plain text
    (HTML removed, max 20 000 chars)
  - `url` = the posting, `job_url` = the apply link, `source` = `greenhouse | lever | ashby | serpapi`
  - `posted_label` = days since it was published ("3d"), so the post-age filter (015) works.
- **Cross-source duplicates.** The same job seen twice (e.g. on Ashby and in Google Jobs) is stored once.
  - New columns `posts.dedupe_key` = hash of company + normalized title + city, and `posts.source_links` = every
    place it was seen.
  - A second sighting adds its link to the first post instead of a new row.
- **Pre-filter for job-board posts:** the "hiring signal" and "job seeker" checks are skipped (a job posting is
  always a job). Every other rule still applies: blocked authors, post age, non-India, internship, staffing,
  low salary… `non_india` still drops e.g. US-only jobs until the Japan phase (039) makes countries configurable.
- **Fetch jobs now** (Posts page) and **daily fetch** at `sources.fetch_at` (time in the default profile's
  `send.timezone`; empty = button only). One fetch at a time. After a fetch you press Process as usual
  (fetching never spends LLM calls).
- **Setup → Job sources card**: edit the watchlist, SerpApi queries, title keywords and fetch time; see the last
  fetch per source (found / kept / new / errors) and SerpApi searches used this month.
- **Config is per profile and merged** (like 027's search queries): the watchlist, queries and title keywords of
  every profile are combined, and each profile then filters the jobs with its own rules. The fetch time comes from
  the `default` profile.
- **UI:** job-board rows show the source badge (Greenhouse, Lever, Ashby, Google Jobs) and the card links
  "Open job posting" / "Apply" instead of LinkedIn links.
- **Events and logs:**
  - each fetch: `source_fetch_done` in every profile's `events` (source, target, found, kept, new, errors)
  - each stored job: `ingest_inserted` with its source
  - fetch runs are also kept in `data/shared.db` (`source_runs`) for the status card and the SerpApi monthly count.

```yaml
sources:
  watchlist: ["greenhouse:acme", "lever:globex", "ashby:initech"]
  serpapi_queries: ["node developer | Bengaluru, India", "backend engineer remote india"]
  title_keywords: []        # empty = use every profile's `roles`
  fetch_at: "08:30"         # daily fetch time (send.timezone of the default profile); "" = button only
```

### Out
- Naukri, Instahyre, Wellfound (033, extension capture), Japan Dev / TokyoDev (038).
- Using the boards' structured fields instead of the LLM extraction: jobs still go through the normal extraction
  (1 LLM call per kept job, cached across profiles). Can be added later if LLM quota gets tight.
- JSearch (RapidAPI): SerpApi covers the same ground with a bigger free tier.
- Finding a company's slug automatically. You add `board:slug` from the company's careers page URL
  (e.g. `boards.greenhouse.io/acme` → `greenhouse:acme`).

## Design
```
Fetch now / daily timer
  → sources/index.ts fetchAll(): merged config → fetch each board / query (in parallel, 20 s timeout each)
  → normalize to SourceJob { key, company, title, location, url, applyUrl, publishedAt, text, source }
  → title gate → per profile: ingestJobs() (dedupe by key, dedupe_key, then text hash) → events
  → source_runs row per board / query in shared.db
```
- `server/src/sources/{greenhouse,lever,ashby,serpapi}.ts` each turn one API response into `SourceJob[]` (pure,
  tested with recorded fixtures). `http.ts` = fetch with timeout + honest User-Agent; tests swap in a fake fetch.
- `routes/ingest.ts` gets `ingestJobs()` next to `ingestPosts()`, sharing the insert code. The extension's
  validation (LinkedIn keys and links only) is unchanged.
- Migration v12 (profile DBs): `posts.dedupe_key`, `posts.source_links`. Shared v2: `source_runs`.

## Files touched
- new: `server/src/sources/*.ts`, `server/src/routes/sources.ts`, `server/test/sources.test.ts` (API answers recorded
  inline, shaped like each API's docs), `client/src/components/SourcesCard.tsx`
- `server/src/db/migrations.ts`, `server/src/routes/ingest.ts`, `server/src/pipeline/prefilter.ts`,
  `server/src/pipeline/process.ts`, `server/src/lib/profile.ts`, `server/src/app.ts`, `server/src/index.ts`,
  `server/src/config.ts`
- `client/src/lib/api.ts`, `client/src/components/PostsPage.tsx`, `client/src/App.tsx`, `client/src/styles.css`
- `server/.env.example`, `profile/preferences.example.yaml`, `README.md`, `PLAN.md`

## How to test
- `npm test` with fixtures (no network): each board's response → SourceJob fields; title gate; keys stable across
  fetches (no duplicates on refetch); cross-source dedupe adds a link instead of a row; job-board posts skip the
  hiring-signal check but not other rules; posted_label from dates; SerpApi monthly cap and missing key; one fetch at
  a time; a board that errors doesn't stop the others; jobs land in every profile.
- Manual: add one real board to the watchlist, Fetch now, Process, check To approve.

## Status
Built (2026-11-27), on branch `HL-15`.

**What was built**
- `server/src/sources/`: `boards.ts` (Greenhouse, Lever with its EU host after a 404, Ashby), `serpapi.ts`,
  `html.ts` (HTML → text; Greenhouse's escaped HTML), `http.ts` (20 s timeout, honest User-Agent, API key hidden in
  messages), `index.ts` (merged config, title gate, fetch, status, daily timer), `types.ts`.
- `ingestJobs()` next to `ingestPosts()`; migrations v12 (`dedupe_key`, `source_links`) and shared v2 (`source_runs`).
- Pre-filter: job-board posts skip the hiring-signal and job-seeker checks, and the location rules read only the
  header. Without that, US hiring boilerplate in descriptions ("E-Verify", "work authorization") marked India jobs
  as non-India.
- `/api/sources/status|fetch|settings`; Setup → **Job sources** card; Posts → **Fetch jobs now**; source badges,
  "Open job posting" / "Apply" / "Also on …" links on job-board cards.

**Differences from the Design above**
- Boards are fetched first, then Google Jobs, so a job found in both keeps the company's own posting as its link
  (in parallel, whichever answered first won).
- Field names were checked against each API's docs. Where the docs don't promise a field, the code uses it only if
  present: Ashby job `id` (else a hash of the job URL), Lever `createdAt` and Greenhouse `first_published` (else
  `updated_at`) for the post age.
- Google Jobs keys are a hash of company + title + location, not Google's `job_id` (not promised to be stable).

**Tests:** `npm test` → 183 pass (10 new in `sources.test.ts`, fake fetch + fake LLM). Server and client typecheck;
client builds.

**Not checked yet**
- A live fetch against a real board and a real SerpApi key: needs your list of companies and, optionally, your key.
- The Setup card and Posts button by eye.

**Open questions**
- Which companies should go on the watchlist? (Their careers page URL gives the slug.)
- SerpApi needs a free account; without `SERPAPI_KEY`, Google Jobs searches are skipped with a clear message.
