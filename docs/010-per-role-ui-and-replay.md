# 010 — Phase 2 (part 3 of 3): Per-role extraction, review UI, replay

## Goal
Finish Phase 2: every captured post shows the right job fields, and every dropped post has a reason the owner agrees with. Also add a way to measure that (synthetic suite, replay report, "Wrong?" flags) before prompts or rules change again.

## Why (owner's first real run, 2026-11-09, 21 non-duplicate posts)
| Finding | Posts | Cause |
|---|---|---|
| Job-list posts (one post, 5–20 roles) dropped because of **one line** | #20 (one line says "internship" → avoid list), #33 ("sales" → avoid list), #22, #35 (one "(Intern)" line → pre-filter), #2 (judged only on the role the LLM picked: MERN 0–1 yrs) | One extraction per post: a single title/exp/location, and the avoid list and internship rule read the whole text |
| Near-identical posts got different answers | #21 `not_job`, #26 `no_email` score 90 | Both open with "Looking for a new opportunity in #Frontend…"; Groq took #21 for a job seeker |

Correct drops, no change needed: 7 agency reposts (`blocked`), #9 and #25 (6+ yrs; owner accepts 2–4), #34 (no hiring signal), #23 and #32 (internship-only posts), #3 (placement drive aimed at recruiters).

## Owner decisions (2026-11-15)
1. Job lists → **per-role extraction**: each role is checked separately; the post is kept if any role fits.
2. **Tighten the prompt**: recruiter/job-list posts are job posts even when they open with "Looking for a new opportunity?".
3. Card actions: **Re-extract** (one post, one LLM call) and a **"Wrong?" flag** with a note. No manual override.

## Scope
**In**

*Extraction (`server/src/pipeline/extract-prompt.ts`)*
- New schema: post-level `is_job_post`, `is_job_seeker`, `company`, `apply_url`, `summary`, plus `roles[]` (max 20). Each role has `title`, `company`, `exp_min`, `exp_max`, `location`, `work_mode`, `employment_type`, `tech_stack`, `apply_url`, `email_refs`. Roles are ordered most relevant to a software/web developer first.
- Emails are masked as **numbered** placeholders `[EMAIL1]`, `[EMAIL2]`… (numbered in the order of the server's email regex), so the LLM can say which email goes with which role without ever seeing an address. `email_refs` are mapped back to real emails on the server. Phones stay `[PHONE]`.
- Lenient: a reply in the old flat shape (`title`, `exp_min`… at the top level, no `roles`) becomes one role. Old DB rows are read the same way.
- Each role's `apply_url` is kept only if it appears in the post text (same rule as before).
- Prompt rule + example: a recruiter, company or job-list post that offers openings is a job post even if it opens with "Looking for a new opportunity?"; `is_job_seeker` is only for authors seeking work themselves.

*Pre-filter (`prefilter.ts`)*
- `internship` rule: **skipped for job-list posts** (3+ list items such as `1️⃣`, `•`, `-`, `1.`, `→` lines). Internship roles in a list are then dropped **per role** after extraction. Single-role internship posts are still dropped for free, as before.

*Rules (`rules.ts`)*
- `applyRules` evaluates **each role**: avoid, role, experience, location, must-have, score. These are the same rules and weights as 008, with two differences for multi-role posts:
  - Text fallbacks (role/location/must-have/avoid words found anywhere in the post) apply **only to single-role posts**. In a list, the post text belongs to every role, so it would make every role pass. A list role checks only its own title, stack and location.
  - A list role with no stack stated passes must-have as "stack not stated" instead of being dropped.
- New per-role check (when the `internship` rule is on): a role whose `employment_type` is internship, or whose title says intern/trainee/apprentice, is dropped with "Internship role".
- Role emails: the role's `email_refs`. If no role references any email, all post emails apply to every role. A role with no email of its own, in a post where other roles have one → no email.
- Post outcome: **best role** = the highest-scoring role that fits. If it has an email → `matched`, else `no_email`. If no role fits → `filtered_out`, with reasons: for one role, its reasons as today; for a list, "None of N roles fit:" followed by up to 5 `title — reason` lines.
- `jobs` keeps the best role in its flat columns (title, exp, location, stack, score, reasons) so existing queries and Phase 3 keep working. The full list is in new columns.

*DB (migration v4)*
- `jobs.roles` (JSON: extracted roles) and `jobs.role_results` (JSON: per role status, score, reasons, emails). Re-apply rules recomputes `role_results` from `roles` without the LLM.
- `flags` table: `post_id UNIQUE`, `note`, `status` and `reason` at flag time, `created_at`. Flagging and unflagging are logged to `events`.

*API*
- `POST /api/posts/:id/reextract` → runs the full pipeline on one post (pre-filter → LLM → rules); 409 while a Process run is going.
- `PUT /api/posts/:id/flag` `{ note }` / `DELETE /api/posts/:id/flag`.
- `GET /api/posts`: `sort=score` (best first), `flagged=1`. Each post includes `job.roles` merged with results, and `flag`.
- `POST /api/process { reextract_legacy: true }` → also re-runs posts extracted before 010 (single-role rows). `GET /api/process/status` reports the `legacy` count.

*UI*
- Fixed tabs: All · New · Matched · Apply manually · Filtered out · Not a job · Flagged; others (Pre-filtered, Blocked, Errors…) appear when they have posts. Matched and Apply manually are sorted by score.
- Job card: summary sentence, employment type, the provider/model that extracted it, and for lists **a role table** (title, company, exp, location, score or the reason it was dropped, apply link, email), with the best role first and highlighted.
- Dropped posts show their reason prominently (pre-filter, rules or LLM).
- Card actions: **Re-extract** (hidden for blocked / pre-filtered / duplicate) and **Wrong?** → a note box → shown as "Flagged: …" with Remove.
- Process bar: "Re-extract N older posts" button when there are pre-010 rows.

*Replay (`npm run replay`, `server/src/scripts/replay.ts`)*
- Opens `data/hireloop.db` **read-only** with its own connection (no migrations, no writes), never calls an LLM, sends nothing anywhere, and only prints to the terminal.
- Report: funnel (captured → duplicates → blocked → pre-filtered → LLM → not a job / filtered out / matched / apply manually / errors / new); reasons grouped by rule; LLM calls by provider (ok / failed, last 7 days); **what-if**: pre-filter + rules re-run in memory with the current `preferences.yaml`, listing every post whose status would change; flagged posts with their notes; count of pre-010 extractions. `--json` for machine output.

*Tests (dummy data only)*
- `server/test/fixtures/synthetic-posts.ts`: about 32 synthetic posts, each with the fake LLM's reply and the expected status + reason. They cover every pre-filter rule and its exception, every rules check, not-stated handling, job lists (one role fits, none fit, internship line, per-role emails), the old flat LLM reply, and LLM failure.
- `server/test/synthetic-suite.test.ts` runs them through ingest → Process with a fake LLM and prints a table of mismatches.
- Updated unit tests for the new schema, masking and per-role rules; API tests for re-extract, flags and sort; a replay test that it works on a copy of the test DB and doesn't change the file.

**Out**
- Manual "keep anyway" override (owner declined).
- Using the email-to-role mapping to draft emails (Phase 3 will read `role_results[].emails`).
- Emails or roles that appear only in images or comments.

## Files touched
`server/src/pipeline/{extract-prompt,prefilter,rules,process}.ts`, `server/src/db/migrations.ts`, `server/src/routes/{posts,process}.ts`, `server/src/scripts/{replay,llm-check}.ts`, `server/package.json`, `package.json`, `client/src/components/{PostsPage,ProcessBar}.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`, `server/test/*`, `README.md`, `PLAN.md`, this doc.

## How to test
1. `npm test` and `npm run typecheck`.
2. `npm run replay`: the what-if section should show the job-list posts (#2, #20, #22, #33, #35) and #21 changing once the new code is in.
3. In the UI: Re-apply rules → the posts the pre-filter now lets through go to New → Process. Then "Re-extract older posts" (about 7 LLM calls). Check the role tables and reasons; flag anything wrong; `npm run replay` lists the flags.

## Status
**Done (code). Waiting for the owner's live run and review.** No real LLM calls were made for this change.

### What was built
As scoped. Details worth knowing:
- **Best role** = the highest-scoring fitting role **that has an email**, else the highest-scoring fit. A slightly lower-scored role you can email beats one you can't.
- A list role fails a check only on its own fields. If its stack is empty, must-have passes as "not stated" (half stack credit). Single-role posts behave exactly as in 008.
- A role is dropped as "Internship role" if its `employment_type` is internship or its title says intern/trainee/apprentice. `disable_rules: [internship]` switches this off too.
- Job-list detection (`isJobList`): any one marker type on 3+ lines: keycap numbers (1️⃣), bullets (•), numbered lines (`1.`, `🔹 2.`), 📍 lines, or `Apply` lines. Single-role posts that use 🔹 for section headings are not lists. Checked on the owner's 21 real posts: the 8 list posts are detected, the single-role ones are not.
- Pre-010 rows are read through the old flat shape: main role plus `other_titles` as roles sharing its fields. Re-apply works on them; "Re-extract older posts" gives the real per-role result.
- Replay reads `posts`/`jobs`/`flags`/`llm_calls` through its own `readOnly` connection, and `jobs`-row parsing moved to the pure `pipeline/job-row.ts` for this.
- `jobs.apply_url` stays post-level; each role keeps its own link in `roles`.

### Test results (2026-11-15)
- `npm test`: **75/75** pass (all dummy data). New: `synthetic-suite.test.ts` with 34 synthetic posts. All end in the expected status and reason, only the 25 that pass the free pre-filter reach the LLM, and every drop has a reason. There's also `review-api.test.ts` (score sort, roles in responses, flags, re-extract, replay leaves the DB byte-for-byte unchanged and its what-if follows preference edits), plus per-role cases in `rules-extract.test.ts` (lists, avoid per role, "none of N fit" summary, per-role emails, `isJobList`, numbered masking, flat-reply conversion, prompt rule).
- `npm run typecheck` and `npm run build`: pass.
- `npm run replay` on the owner's real DB: DB files unchanged (sha256 before/after). What-if with the new code: #1, #3, #22, #35 pass the pre-filter now and go back to New; #20 → matched and #33 → Apply manually (approximate until re-extracted); 7 pre-010 extractions.
- UI screenshot against the live dev server: tabs, drop reasons on top, "Re-extract 7 older posts", Wrong?/Re-extract actions.

### Note
The owner's running `npm run dev` (tsx watch) reloaded with this code and migrated `data/hireloop.db` to **v4** (adds columns and the `flags` table only). Post statuses and the LLM call log were unchanged afterwards.

### Owner steps (≈ 11 LLM calls on the free tiers)
1. `npm run replay` to see what will change.
2. **Re-apply rules**: 4 list posts go back to New.
3. **Process 4 posts**, then **Re-extract 7 older posts**.
4. Read every Filtered out / Not a job / Pre-filtered card; click **Wrong?** on any you disagree with; `npm run replay` lists your flags.

### Open
- #3 (a placement drive aimed at recruiters) and #1 (an internship + fresher alert list) now reach the LLM: one call each, expected to end as `not_job` / filtered.
- Phase 3 should send to the best role's own email (`role_results[best_role].emails`) and may offer the other fitting roles in a list as separate drafts.
- The 7 agency reposts are still blocked by `block_authors`; nothing changes there.
