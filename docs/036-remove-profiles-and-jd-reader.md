# 036 — Remove multiple profiles and the background full-JD reader

## Owner request (2026-12-05)
Remove all the profile work for now, and remove "Read the full JD of approved jobs" completely. Accept a post first,
then open it by hand to read the full description when needed.

## Goal
HireLoop is single-user again, and nothing opens job pages by itself.

## Scope

### Out of the code
- **030 multiple profiles:** profile registry and request context, `X-Profile`, `/api/profiles`, switcher and Profiles
  card, per-profile env vars (`GMAIL_USER__<ID>`), ingest / fetch fan-out, per-profile databases, shared extraction
  cache, `--profile` on scripts.
- **031 cross-profile parts:** "fits <other>" chips and "Also approve for …".
- **034 + the extension part of 035:** driver, background tabs, login / captcha detection, popup switch, pending /
  failed routes, `jd_fetch`.

### Kept
- `profile/profile.md`, `preferences.yaml`, `email.yaml`, `resume.pdf` (who you are; not the multi-profile feature).
- 031's **To approve** tab and bulk Approve / Reject.
- Accept on Apply-manually jobs, and the 033 "Open to read full JD" link: opening a job yourself still replaces the
  snippet.
- 035's job details on Posts rows, and its fix that reads a constantly changing page within 2.5 s.

### Data
- One database, `data/hireloop.db`. Migration v13 adds `source_runs` (it lived in `data/shared.db`) and copies the old
  rows once, so the SerpApi monthly count survives.
- Nothing of yours is deleted: `profile/avantika/`, `data/profiles/`, `data/shared.db` stay on disk, unused.
- Backup taken before the change: `data/backups/pre-036/`.

## Files touched
`server/src` (profiles/ and routes/profiles.ts deleted; config, db, routes, sources, send, replies, pipeline, scripts),
`server/test`, `client/src`, `extension/`, `CLAUDE.md`, `PLAN.md`, `README.md`, `profile/README.md`,
`extension/README.md`, `server/.env.example`, `.gitignore`, `TESTING.md`, `docs/029`.

## How to test
`npm test`, `npm run typecheck`, `npm run build`, extension test pages, and the app by eye.

## Status
Built (2026-12-05), on branch `HL-17`, not committed.

- Removed as listed above. Extension is now 0.4.0.
- API changes: `/api/profiles`, `/api/ingest/jobs/pending-jd` and `/jd-failed` are gone; `POST /api/posts/decisions`
  takes `{ ids, decision }` and returns `{ done, skipped, drafting, note }`.
- The LLM extraction cache went with profiles (it only existed to share a result between them). Old `shared.db`
  tables (`extract_cache`, `jd_fetch`) aren't copied.
- `npm test` → 181 pass. The 031 To approve / bulk tests moved from `profiles.test.ts` into `jobsites.test.ts`.
- Typecheck and build pass. Extension test pages: parse 31, job sites 15, all pass.
- Migration v13 tried on copies of the backed-up databases: 194 job-source runs copied once; posts, drafts and events
  unchanged. Posts and Setup checked by screenshot on a throwaway copy.

**Not checked:** the 0.4.0 extension in your own Chrome.

**Open question:** delete the now-unused data (`profile/avantika/`, `data/profiles/`, `data/shared.db`, the
`GMAIL_USER__AVANTIKA` lines in `server/.env`)? Left in place until you say.
