# 045 — Skills: screen-jobs (Gemini, batched), draft-email + tailor-resume (Claude), Ollama removed

Third PR of the 042 plan. Branch `HL-23`.

## Goal
Every model step is a skill file in `.claude/skills/`. Screening posts goes to Gemini → Groq, 10 posts per call.
Email drafts, Apply-manually notes and resume tailoring go to Claude (your Pro login), with no Gemini fallback.

## Scope

### In
- **Skill files** (`.claude/skills/<name>/SKILL.md`, frontmatter + instructions). The server reads them, so the
  text you can run by hand in Claude Code is the same text the server sends:
  - `screen-jobs/SKILL.md`: the extraction rules and the JSON format for one post, plus the batch wrapper.
  - `draft-email/SKILL.md` (email parts) and `draft-email/note.md` (Apply-manually note).
  - `tailor-resume/SKILL.md`.
  - `server/src/skills/load.ts` reads a skill (frontmatter removed) once, and fails loudly if the file is missing.
- **Batched screening** (`process/screen.ts`): the Process run pre-filters every post first (free), then sends
  the survivors to Gemini → Groq in batches of `SCREEN_BATCH_SIZE` (default 10). The reply is
  `{"posts": [{"id": "P1", …}, …]}`. Each post's answer is checked on its own. A post missing from the reply,
  or with an invalid answer, is retried alone once and then marked `error` as before. Re-extract and
  "re-read for draft" are batches of one.
- **Claude for drafts, notes and resumes** (`skills/claude.ts`): one `askClaude()` used by all three, with
  - one shared concurrency limit (`CLAUDE_CONCURRENCY`, default 1);
  - one daily limit for all Claude runs (`CLAUDE_DAILY_RUNS`, default 40; the old `CLAUDE_DAILY_JOBS` still
    works as a fallback name);
  - a 1-hour pause after a usage-limit or login error;
  - every run logged as `claude_run` (`job`: draft / note / resume).
  - **No fallback.** When Claude can't run (off, not installed, paused, daily limit), `ClaudeUnavailableError`
    says why and until when:
    - a Draft / Regenerate / Note click gets a 503 with that message;
    - the Process run stops its drafting step with that message (the accepted posts keep waiting for a draft);
    - the prepare queue leaves resumes **queued** and tries again later, instead of marking them failed.
- **Gemini / Groq only screen.** The gateway's `draft`, `note` and `resume` tasks are gone. **Ollama removed**
  (provider, config, `.env.example`, README).

### Out
- `find-companies` (046) and the UI (047). Setup / Health still show the LLM providers; Claude status is already
  on the resume card.

## Design notes
- The batch prompt numbers posts `P1…Pn` inside the batch. Emails are masked per post as before (`[EMAIL1]` is
  that post's first email), so the email mapping doesn't change.
- `llm_calls.post_id` is the first post of the batch; `events` still get one `llm_extract` per post.
- Gemini's output limit: 10 posts × up to 20 roles can be long. Posts are short in practice; a cut-off reply is
  invalid JSON and the gateway already retries once, then the posts are retried one at a time.

## Files touched
New: `.claude/skills/{screen-jobs,draft-email,tailor-resume}/…`, `server/src/skills/{load.ts,claude.ts}`,
`server/src/process/screen.ts`. Changed: `process/{extract.ts,extract-prompt.ts,process.ts}`,
`prepare/{drafts.ts,notes.ts,prepare.ts,draft-prompt.ts}`, `prepare/resume/tailor.ts`, `skills/runner.ts`,
`llm/providers.ts`, `config.ts`, `routes/{posts.ts,drafts.ts}`, `scripts/{llm-check.ts,claude-check.ts}`,
`client/src/components/Wizard.tsx` (one sentence), tests (`helpers.ts`, new `screen.test.ts`, fakes in 11 files),
`.env.example`, `README.md`, `PLAN.md`.

## How to test
- `npm test`: fake Gemini replies in batches; fake Claude (a test hook in the runner) for drafts and notes; the
  fake `claude` program for resumes; Claude unavailable → 503 / waiting queue; a batch answer missing one post.
- Typecheck and build.
- Live: Process a few real posts (Gemini), accept one (Claude draft + resume).

## Status
Built (2026-12-11) on branch `HL-23`, not committed.

- Built as designed. Skill files: `.claude/skills/screen-jobs/SKILL.md`, `draft-email/SKILL.md` + `draft-email/note.md`,
  `tailor-resume/SKILL.md` (same instructions as before, moved out of the code; the extraction field list moved
  from each user prompt into the screen-jobs skill). Claude Code lists them as skills.
- New: `skills/load.ts`, `skills/claude.ts` (`askClaude`, `claudeBlocker`, `ClaudeUnavailableError` → HTTP 503,
  `ClaudeRunError` → 502), `process/screen.ts` (`screenPosts`, `batches`). `runner.ts` got a test hook
  (`setClaudeForTest`).
- Process run: stage 1 runs on every post first, then batches go out `LLM_CONCURRENCY` at a time. Drafting in the run
  uses `CLAUDE_CONCURRENCY` and stops with "Drafts wait: …" when Claude can't run.
- `CLAUDE_DAILY_RUNS` (default 40) now covers drafts, notes and resumes; `CLAUDE_DAILY_JOBS` still read as the old
  name. Ollama removed from providers, config, `llm:check`, `.env.example`, README, PLAN.
- Tests: `npm test` → 212 pass, 0 fail. New `test/screen.test.ts` (5: skill loading, a batch with a reordered /
  invalid / missing answer, a failed batch, batching, Claude off / paused / daily limit) and one API test in
  `drafts.test.ts` (Claude off → 503, the run's drafting waits, then drafts once back). The two resume tests about
  the Gemini fallback were rewritten: a bad reply or timeout now **fails** the resume; a usage limit, a missing
  command or the daily limit leave it **queued**, and nothing goes to Gemini. Test fakes go through
  `useFakeModel()` in `test/helpers.ts`, which splits a batch back into single posts. One count changed on purpose:
  a post that fails inside a batch is asked once more alone (`pipeline.test.ts`: 6 calls for 5 posts).
- Typecheck, server build and client build pass.
- Live: one real `draft-email` run with your Claude login on a **dummy** profile and job: 3 s, valid JSON, only
  facts from the profile.

### Open
- Not yet run live: a real Process run with Gemini batches on your posts, and a real resume via the queue. Watch
  the first run: if Gemini cuts long batch replies, lower `SCREEN_BATCH_SIZE`.
- Stats still count only gateway calls (screening); Claude runs show on the resume card. The UI work is 047.
- Every draft now uses a Claude run. With ~40 runs a day shared by drafts and resumes, one accepted job costs 2 runs.
