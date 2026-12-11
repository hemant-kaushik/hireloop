# 043 — Server module split (move only)

First PR of the 042 plan. Branch `HL-21`.

## Goal
Make the server's parts visible in its folders: capture → fetch → process → prepare → send, plus the Claude
runner and the LLM gateway. Files are moved and imports updated, and nothing else changes.

## Scope

### In
- Move files into module folders (table below) and update every import in `server/src` and `server/test`.
- Split `routes/ingest.ts`: the ingest logic moves to `capture/ingest.ts`, and the router stays in `routes/ingest.ts`.

### Out
- Any behaviour, API or DB change. Removing the search runner (044), skills (045+) and the UI (047).

## Design
| Before | After |
|---|---|
| `routes/ingest.ts` (logic) | `capture/ingest.ts` |
| `sources/*` | `fetch/*` |
| `pipeline/{prefilter,post-age,extract,extract-prompt,rules,process,job-row}.ts` | `process/` |
| `pipeline/{drafts,draft-prompt,notes,prepare}.ts` | `prepare/` |
| `resume/*` | `prepare/resume/` |
| `pipeline/followups.ts` | `send/followups.ts` |
| `replies/{check,inbox}.ts` | `send/replies/` |
| `claude/runner.ts` | `skills/runner.ts` |
| `llm/`, `lib/`, `db/`, `routes/`, `scripts/` | unchanged |

No `index.ts` barrels (see 042: process/ and prepare/ import each other's helpers).

## Files touched
The moved files above, every importer in `server/src` and `server/test`, `PLAN.md` (project structure).

## How to test
`npm test`, `npm run typecheck`, `npm run build` in `server/`: same results as before the move (212 pass).

## Status
Built (2026-12-11) on branch `HL-21`, not committed.

- 27 files moved with `git mv` (history kept); relative imports in `server/src` and `server/test` rewritten by a
  script that resolved each import against the file's old location. Old folders `claude/`, `pipeline/`,
  `replies/`, `resume/`, `sources/` are gone.
- `routes/ingest.ts` is now only the two POST handlers; `capture/ingest.ts` holds `ingestPosts`, `ingestJobs`,
  `ingestSiteJobs` and the cleaners. `fetch/index.ts` imports capture directly instead of a route file.
- `npm test` → 212 pass, 0 fail (same as before the move); `npm run typecheck` and `npm run build` pass.
- `PLAN.md`: project structure updated, Phase 10 added, later referrals renumbered to 048+.

### Open
- `server/dist/` still has the old folders from earlier builds (it's gitignored; deleting it was blocked in this
  session). Run `rm -rf server/dist` once if you use `npm start`.
