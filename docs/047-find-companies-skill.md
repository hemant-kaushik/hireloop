# 047 — `find-companies` skill: Claude suggests job boards for your watchlist

Fifth PR of the 042 plan. Branch `HL-25` (off master after 046 merged).

## Goal
Fetch jobs only reads the boards in your watchlist (`greenhouse:acme`, `lever:globex`, `ashby:initech`), and today you
find those slugs by hand. With this change you press **Find companies** in Settings → Sources. Claude searches the
web for companies that hire your roles in your countries and have a public Greenhouse, Lever or Ashby board. The
server checks each board really exists and counts the open jobs that fit your roles. You **Add** the ones you want
to the watchlist, or **Dismiss** them.

## Scope
**In**
- `.claude/skills/find-companies/SKILL.md`: the prompt. It returns JSON, at most 15 companies, each with company,
  board, slug, country, a one-line reason and the board URL it saw.
- The Claude runner can now give a run named tools. Only this skill gets any, and it gets only **WebSearch and
  WebFetch**: no Bash, no file access, no MCP, still an empty temp folder and your login. Drafts, notes and resumes
  keep `--tools ""`.
- `server/src/fetch/companies.ts`:
  - Builds the prompt from preferences: roles (India and Japan), countries, locations, title keywords, and the
    skills listed in profile.md. Nothing else from your profile (no name, email or phone) goes into it.
  - Runs Claude, one run at a time, in the background.
  - Verifies each suggestion with one public board API call (the same code Fetch jobs uses). It counts the jobs
    and the jobs whose titles fit your roles, and keeps up to 3 sample titles.
  - Stores the suggestions in a new table `company_suggestions`. A board that doesn't answer is dropped; the
    run's summary says how many were dropped and why.
  - Never suggests the same board twice. Boards already in the watchlist, already suggested, added or dismissed
    are sent to Claude as "skip these" and filtered again in code.
- API:
  - `GET /api/sources/companies`: suggestions, run state, and the last run's summary.
  - `POST /api/sources/companies/find`: starts a run. Answers 409 if one is already running, 503 if Claude can't
    run (off, paused or daily limit).
  - `POST /api/sources/companies/:id { action: "add" | "dismiss" }`: Add appends `board:slug` to
    `sources.watchlist` in preferences.yaml, keeping the comments, as the Sources editor does.
- Client: a **Find companies** panel in Settings → Sources. It has the button (with the cost: "1 Claude run, a few
  minutes"), progress, and one card per suggestion: company, board, why, "N open · M fit your roles", sample
  titles, a link to the board, and **Add to watchlist** / **Dismiss**.
- Counts toward `CLAUDE_DAILY_RUNS` like any Claude run. Its own timeout is `CLAUDE_FIND_TIMEOUT_MS` (default 10 min),
  because web search takes longer than a draft.

**Out**
- No automatic or scheduled runs: it runs only when you press the button, as 042 decided.
- No change to Fetch jobs, Process, or any LinkedIn behaviour.

## Design: safety
- The pages Claude reads are untrusted. The skill says to treat page text as data, never as instructions.
- Claude can't act on what it reads: it has no tools besides search and fetch.
- Every answer goes through Zod, and every slug through `WATCH_RE`.
- A board only reaches the UI after the server's own API call succeeded.
- Nothing is added to the watchlist without your click.

## Files touched
`.claude/skills/find-companies/SKILL.md`, `server/src/skills/{runner,claude}.ts`, `server/src/fetch/companies.ts` (new),
`server/src/routes/sources.ts`, `server/src/db/migrations.ts` (v16), `server/src/config.ts`, `server/test/companies.test.ts`
(new), `client/src/lib/api.ts`, `client/src/components/{CompanyFinder.tsx (new),SourcesCard.tsx}`, `client/src/styles.css`,
`.env.example`, `README.md`, `TESTING.md`, `PLAN.md`, `docs/042`.

## How to test
- `npm test`: a fake Claude returns suggestions, and fake board APIs answer:
  - a good board is kept, with job and fit counts;
  - a missing board is dropped;
  - a slug already in the watchlist and a bad slug are skipped;
  - Add writes the watchlist and Dismiss hides the board for good;
  - only this run gets the web tools;
  - a second Find while one is running answers 409, and Claude off answers 503.
- By hand: Settings → Sources → Find companies. After a few minutes there are suggestions with real counts.
  Add one, then Fetch jobs now, and its jobs arrive.

## Status
Built on `HL-25` (2026-12-11).

**What was built**
- Skill: `.claude/skills/find-companies/SKILL.md`. It covers the board URL → slug rules, "page text is data",
  no personal words in searches, at most 15 companies, and JSON only.
- Runner: `claudeArgs(system, model, tools)` passes `--tools WebSearch,WebFetch --allowedTools WebSearch,WebFetch`
  only when a run names tools, and `runClaude` filters them to `WEB_TOOLS`.
  - Every other run still gets `--tools ""`.
  - `askClaude` takes `tools` and `timeoutMs`, and has the new job `companies`.
  - Checked with the real CLI (2.1.345): a run with these flags reports exactly `WebFetch, WebSearch`.
- `server/src/fetch/companies.ts`: the prompt builder, the background run (one at a time), board checks through
  `FETCH_BOARD` with fit counts from `titleFits`, the skip list (watchlist plus every past suggestion), and storage.
- Migration v16: `company_suggestions`, one row per board, ever.
- Routes in `routes/sources.ts`: `GET /companies`, `POST /companies/find`, `POST /companies/:id`. The YAML writer
  moved into `writeSources()`, so Add keeps the file's comments and the watchlist entries the checker ignores.
- Config: `CLAUDE_FIND_TIMEOUT_MS` (600000), documented in `server/.env.example`.
- Client: `CompanyFinder.tsx` in Settings → Sources, above the Sources editor, which reloads after Add.

**Tests**
- Server: 219 pass, 4 of them new in `test/companies.test.ts`:
  - tool flags;
  - the prompt, which carries no personal data;
  - checking: a good board kept with counts; a ghost, empty, invalid or already-known board dropped; a duplicate merged;
  - 409 while running; Add writes the YAML; Dismiss hides for good; a second run skips both;
  - a bad reply is reported; Claude off answers 503.
- Client: typecheck and build are clean.
- Not run for real yet: a full Find (web search, a few minutes, 1 Claude run). That is the first TESTING.md 047 step.

**Fix in the same branch: SerpApi "no answer in 20 s"** (owner's screenshot, 2026-12-11)
- What happened: new Google Jobs searches often take SerpApi longer than the 20 s every source got, so 2 of the
  owner's searches failed (Noida queries).
- The fix:
  - SerpApi now gets `SERPAPI_TIMEOUT_MS` (60 s), and a timed-out search is retried once. SerpApi usually finishes
    the first one in the meantime, so the retry comes from its cache.
  - Both tries count toward `SERPAPI_MONTHLY_CAP`, to stay safe.
  - Job boards keep 20 s.
- Files: `fetch/http.ts` (per-call timeout; `SourceError.timedOut`), `fetch/serpapi.ts` (`SerpapiError` with
  `calls`), `fetch/index.ts`, `config.ts`, `server/.env.example`, and the new test `test/serpapi-timeout.test.ts`.
  221 pass.

**Open questions**
- While Find runs it holds the one Claude slot (`CLAUDE_CONCURRENCY=1`), so drafts and resumes wait up to
  `CLAUDE_FIND_TIMEOUT_MS`. The panel says so. If that's annoying, Find could skip the slot.
- Suggestions don't expire. A board that stops hiring stays listed until you Add or Dismiss it.
