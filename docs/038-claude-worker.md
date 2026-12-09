# 038 — Claude worker: the Prepare queue

## Owner request (2026-12-05)
Build 038 and 039 together (plan in `docs/029`).

## Goal
When a job is accepted, prepare its resume in the background with Claude Code in headless mode, within limits, and fall
back to Gemini when Claude can't do it.

## Scope

### In
- A runner that calls the installed `claude` command (`claude -p`), prompt on stdin, JSON reply checked with Zod.
- A **Prepare queue** in SQLite: waiting for the full JD → queued → running → done / failed.
- Limits: `CLAUDE_CONCURRENCY` (default 1), `CLAUDE_DAILY_JOBS` (default 15), a timeout per run.
- Fallback to the existing LLM gateway (Gemini → Groq) when Claude is missing, logged out, out of usage, too slow,
  gives a bad reply, or the daily limit is reached.
- Every run logged to `events` (`claude_run`: job, seconds, ok / error).
- Status on the Setup page, and `npm run claude:check -w server`.

### Out
- Company research, search for people, web access (040). **Claude gets no tools at all here**: tailoring needs none,
  and the job post is untrusted text.

## Design
- `server/src/claude/runner.ts` runs
  `claude -p --output-format json --tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands
  --no-session-persistence --system-prompt … [--model $CLAUDE_MODEL]` in an empty temp folder.
- Environment: `ANTHROPIC_API_KEY` is removed (your Claude Code login is used, never an API key), and so are the
  variables of a surrounding Claude Code session.
- `server/.env`: `CLAUDE_ENABLED` (default on), `CLAUDE_BIN` (default `claude`), `CLAUDE_MODEL` (default `sonnet`),
  `CLAUDE_CONCURRENCY`, `CLAUDE_DAILY_JOBS`, `CLAUDE_TIMEOUT_MS` (default 180000), `CLAUDE_CONFIG_DIR` (only if your
  login lives elsewhere).
- A usage-limit or login error pauses Claude for 1 hour; jobs use the fallback meanwhile.
- Queue (`prepare_queue`, one row per post + role): the server works on it every 15 s and right after you accept.
  A run interrupted by a restart goes back to queued.
- A job-site job with only the search snippet waits as **needs full JD** until you open its page.

## Files touched
`server/src/claude/runner.ts`, `server/src/pipeline/prepare.ts`, `server/src/config.ts`,
`server/src/db/migrations.ts`, `server/src/routes/resumes.ts`, `server/src/scripts/claude-check.ts`,
`server/test/resume.test.ts`, `server/.env.example`.

## How to test
`npm test` (a fake `claude` program: good reply, failure, timeout, limits, waiting for the JD, fallback), then
`npm run claude:check -w server` with the real command.

## Status
Built (2026-12-05), on branch `HL-19`, not committed.

- Built as designed. Differences from `docs/029`: **no tools** (web access comes with 040), no `--max-turns` (not in
  the installed CLI's help, and without tools a run is one turn), prompt on stdin.
- `npm test` → 194 pass (14 new in `test/resume.test.ts`, with a stand-in `claude` program); typecheck, build pass.
- One real run with Claude Code 2.1.336 (the binary inside the VS Code extension) on **dummy** resume data: 7 s,
  valid reply, no claim warnings, and it ignored an instruction planted in the job text.

### Open
- The `claude` command isn't on this computer's PATH: install it, or set `CLAUDE_BIN`. Until then Gemini / Groq
  tailor the resumes.
- No run yet on your real resume with a real job.
