# 030 — Profiles: more than one job seeker in one HireLoop

Phase 1 of the 029 plan. Branch `HL-13`.

## Goal
The owner and a friend both use one HireLoop on one laptop. Each has their own profile, resume, filters, Gmail,
drafts and sends. Posts are captured once by the extension and LLM extraction is paid for once. A copy with a single
profile works exactly as before, with no files to move.

## Scope

### In
- **Profiles on disk.** The existing files in `profile/` are the `default` profile (left where they are). Each extra
  profile is a folder `profile/<id>/` with the same files (`profile.md`, `preferences.yaml`, `email.yaml`,
  `resume.pdf`). `<id>` = lowercase letters, digits and dashes, 1–32 chars, not `default`. The profile's display name
  is the `# Name` heading of its `profile.md`, else the id.
- **One database per profile.** `default` keeps `data/hireloop.db`; profile `<id>` uses `data/profiles/<id>.db`.
  Each gets the same migrations. Everything that depends on the person stays in their own DB: post status and score
  (filters differ per person), Accept / Reject, drafts, notes, contacts (recontact rule), replies, follow-ups, flags,
  send pause, stats, events.
- **Shared database** `data/shared.db` for work that doesn't depend on the person. In 030 that's the **LLM extraction
  cache**: the extract call depends only on the post text, so it's stored by a hash of (extract version + prompt) and
  reused by every profile. A second profile processing the same post makes no LLM call. Later phases put company
  research and people (036) here.
- **Capture goes to every profile.** `POST /api/ingest` from the extension stores the batch in each profile's DB.
- **Which profile a request is for.** The UI sends `X-Profile: <id>` on every call (the switcher stores the choice in
  the browser). Requests without the header (the extension, curl, scripts) use `default`. An unknown id → 404.
- **Secrets per profile** in `server/.env`. `default` keeps `GMAIL_USER` / `GMAIL_APP_PASSWORD`. Profile `<id>` uses
  `GMAIL_USER__<ID>` / `GMAIL_APP_PASSWORD__<ID>` (`<ID>` = id uppercased, `-` → `_`). A profile **never** falls back
  to another profile's Gmail, so nobody's email goes out from the wrong account.
- **Background work runs per profile:** the send queue and follow-up creation loop over all profiles (each with its
  own send window, cap, gap and pause); Process runs, reply checks and their "already running" guards are per profile.
- **LLM daily budget stays global.** `LLM_DAILY_BUDGET` and per-provider `*_RPD` count calls across all profiles,
  because the API keys are shared.
- **Auto search runner (027) belongs to the browser**, not to a person: its status, runs, limits and lock live in the
  `default` profile, and a run's queries are the union of every profile's `search.queries` (limits from `default`).
  Each person still edits their own queries on their Setup page.
- **API:** `GET /api/profiles` (id, name, ready, current), `POST /api/profiles { id }` creates the folder (the wizard
  then fills it in).
- **UI:** a profile switcher at the top of the sidebar (shown once there are two profiles, or via "Add profile" on
  Setup). Switching reloads the page in the other profile. The first-run wizard is remembered per profile.
- **Scripts:** `npm run replay -- --profile <id>` and `npm run db:reset -- --profile <id>`.

### Out
- "fits: you / friend / both" across profiles on the approve list (031).
- Per-profile Claude Code login (`CLAUDE_CONFIG_DIR__<ID>`, 034) and Hunter keys (041).
- Deleting or renaming a profile from the UI (delete the folder and its DB file by hand).
- Any login / access control between profiles: it's one laptop, used by people who trust each other.

## Design
```
request ──► origin guard ──► json ──► profile middleware ─────────► routes (unchanged)
                                       X-Profile header, default    │
                                       AsyncLocalStorage.run(id)    ▼
                                                              config.profileDir  → profile/ or profile/<id>/
                                                              config.gmail       → GMAIL_* or GMAIL_*__<ID>
                                                              db.prepare(...)    → that profile's connection
```
- `server/src/profiles/context.ts`: an `AsyncLocalStorage` holding the current profile id, `withProfile(id, fn)`,
  and `perProfile(init)` for in-memory state (run state, sender gap timer, "check running" flags).
- `server/src/db/index.ts`: `db` keeps its API (`prepare`, `exec`), but each statement is a small wrapper that
  prepares the SQL lazily **on the current profile's connection** (cached per connection). That keeps every
  existing module-level `const q = { … db.prepare(…) }` working without edits. Connections open on first use and
  run the migrations then. `sharedDb` is a separate connection with its own migrations.
- `config.profileDir` and `config.gmail` become getters that read the current profile.
- Why one DB per profile instead of a `profile_id` column on every table: almost every query in the server reads
  post status, drafts or contacts, and a missed `WHERE profile_id = ?` would leak one person's data into the
  other's view or recontact rule. Separate files make that impossible, keep a single-profile copy identical, and
  keep migrations unchanged. The cost is that a captured post is stored once per profile (a few KB).

## Files touched
- new: `server/src/profiles/context.ts`, `server/src/profiles/index.ts`, `server/src/routes/profiles.ts`,
  `server/test/profiles.test.ts`
- `server/src/config.ts`, `server/src/db/index.ts`, `server/src/app.ts`, `server/src/index.ts`
- `server/src/lib/profile.ts`, `server/src/lib/settings-files.ts`, `server/src/lib/email-settings.ts`
- `server/src/pipeline/extract.ts` (shared cache), `server/src/pipeline/process.ts` (per-profile run state)
- `server/src/llm/gateway.ts` (budget across profiles)
- `server/src/send/sender.ts`, `server/src/send/mailer.ts`, `server/src/replies/check.ts`
- `server/src/routes/ingest.ts` (fan-out), `server/src/routes/search.ts` (default profile, union of queries)
- `server/src/scripts/replay.ts`, `server/src/scripts/reset-db.ts`
- `client/src/lib/api.ts`, `client/src/components/Sidebar.tsx`, `client/src/App.tsx`, `client/src/components/Wizard.tsx`
- `server/.env.example`, `profile/README.md`, `README.md`, `PLAN.md`

## How to test
- `npm test` (existing suite unchanged: it runs in the `default` profile).
- `profiles.test.ts`: two profiles with different preferences; one ingest lands in both; Process in both makes
  **one** extract LLM call; the same post is matched for one and filtered for the other; drafts / contacts / pause
  are separate; each profile's Gmail comes from its own env vars and never falls back; unknown profile → 404;
  `POST /api/profiles` validates ids; search runs use the default profile and the union of queries.
- Manual: `npm run dev`, Setup → Add profile `friend`, finish the wizard for it, switch back and forth, scroll
  LinkedIn, Process in both.

## Status
Built (2026-11-27), on branch `HL-13`.

**What was built**
- `server/src/profiles/` (context + registry), `db` wrapper with per-profile connections and lazy statements,
  `data/shared.db` with `extract_cache`, profile middleware, `GET/POST /api/profiles`, ingest fan-out, per-profile
  run / sender / reply-check state, one sender timer over all profiles, Gmail transports cached per login, LLM
  budget counted across profiles, search runner pinned to `default` with the union of queries, `--profile` for
  `replay` and `db:reset`.
- Messages name the right file and env var for the profile (`profile/friend/preferences.yaml`,
  `GMAIL_USER__FRIEND`), on the server and in the UI.
- Client: `X-Profile` on every call; sidebar switcher (2+ profiles); Setup → **Profiles** card (list, switch,
  add); first-run wizard remembered per profile; an unknown stored profile falls back to `default`.

**Differences from the Design above**
- The extraction cache is used **only when there are 2+ profiles**. With one profile there's nothing to share, and
  behaviour (including LLM call counts) stays exactly as before.
- **Re-extract** (one post) skips the cache and stores the fresh answer.
- `test/send.test.ts`: one test changed `config.gmail.user` in place; it now sets `GMAIL_USER` (config reads the
  env on each use).

**Tests:** `npm test` → 171 pass (162 existing + 9 in `profiles.test.ts`). Server and client typecheck; client
builds. Smoke run on a scratch DB/profile folder (port 3011): profile created, health per profile, one capture
stored in both DBs, unknown profile → 404.

**Not checked yet:** the UI by eye (switcher, Profiles card, wizard for a new profile) with `npm run dev`.

**Open questions**
- Stats → "LLM usage today" now counts both profiles' calls (the budget is shared). Per-person LLM counts are
  still in each profile's own `llm_calls`.
- Removing a profile is by hand (delete `profile/<id>/` and `data/profiles/<id>.db*`).
