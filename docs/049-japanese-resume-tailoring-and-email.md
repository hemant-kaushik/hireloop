# 049 — Japanese resume: per-job tailoring, attach all three PDFs, bilingual email

> Planned on 2026-12-14 and handed over for building. Read `docs/japan-phase-handover.md` first, then
> `docs/048-japanese-resume-source-and-pdfs.md` (what's already built).

## Goal
For **every Japan job** (`posts.country = 'japan'`) that you accept:
1. Claude tailors the Japanese 履歴書 and 職務経歴書 to the job (one run for both), with an English translation so
   the owner can check it.
2. The Ready card shows both PDFs next to the English resume.
3. The email **attaches all three PDFs** (履歴書 + 職務経歴書 + English resume).
4. The email text has **both a Japanese and an English version** in the same message.

Owner decisions (2026-12-14) this follows: every Japan job (not only jobs that ask), all three attached, both
languages in the email, details edited in `profile/resume_ja.yaml` (no form), 048/049 split.

## Scope
In:
- New skill `.claude/skills/tailor-resume-ja/SKILL.md`, run with Claude (`askClaude`, no tools), `ClaudeJob` gets
  `"resume_ja"`.
- Prompt builder + zod schema + apply + **claim check** for the Japanese texts (`prepare/resume/ja-tailor.ts`).
- Queue state for the Japanese documents, storage of the two PDFs, Ready card section, attachments, Apply-manually
  download links.
- Bilingual email: `email.yaml` gets optional `subject_ja` / `body_ja`; the draft-email run returns Japanese parts too.
- Tests, README, TESTING, PLAN, this doc's Status.

Out:
- A Setup form for the 履歴書 personal data (owner chose editing the YAML).
- Japanese follow-up emails beyond repeating the first email's attachments (follow-ups keep today's behaviour; a
  `followup.body_ja` can come later).
- Referrals (050).

## Design

### 1. What Claude sees and returns
Sent (career facts only): `motivation`, `pr`, `pr_highlights`, `pr_closing`, `licenses[].text`, `languages`, and
from `cv`: `summary`, `highlights`, `projects` (name, duties, results, tech), `personal_projects`, `skills`,
`activities`, `self_pr`; plus the job (title, company, summary, stack) and the job text with contacts masked
(`maskContacts`, like `tailor.ts`).
**Never sent:** `name`, `name_latin`, `furigana`, `birth_date`, `address`, `phone`, `email`, `linkedin`, `photo`,
`education`, `work`. Add a test that asserts none of these values appear in the prompt.
Unfinished fields never reach Claude: tailoring only runs when `resumeJaReady()` is true.
`{{experience}}` stays as a token in what's sent; the renderer fills it.

Returned JSON (zod, lengths capped like `ChoicesSchema`):
```json
{
  "company_line": "貴社の…に共感し、…",            // 1–2 sentences: why this company, from the job text only
  "motivation": "…",                               // full 志望動機 = the file's motivation + company_line, reworded lightly
  "pr": "…",                                       // 履歴書 自己PR, focused on the job
  "pr_highlights": ["…"],                          // chosen / reordered from pr_highlights (+ cv.highlights), max 4
  "summary": "…",                                  // 職務要約
  "highlights": ["…"],                             // 職務経歴書 主な実績, max 4
  "self_pr": [{ "title": "…", "text": "…" }],      // max 3
  "en": { "motivation": "…", "pr": "…", "pr_highlights": ["…"], "summary": "…", "highlights": ["…"],
          "self_pr": [{ "title": "…", "text": "…" }] },   // English translation, for review only (never printed)
  "changes": ["…"],                                // ≤ 6 lines, in English
  "gaps": ["…"]                                    // what the job asks for that the source doesn't show, in English
}
```
These map onto `JaDoc` (`ja-render.ts`). Projects, tables and personal data are printed from the file as they are.

### 2. Claim check (`checkJaClaims`)
On every tailored text (not `en`):
- Numbers: every number (normalise `4,000` → `4000`, full-width digits → ASCII) must be in the source corpus.
  `{{experience}}` is the only way to state the experience length.
- Latin-script words (tech and names like `Kafka`, `AWS`): must be in the corpus, or in the job's company name
  (only `company_line` may name the company). Reuse the word logic from `tailor.ts` (`unknownNames`, `TECH`).
- No 【…】 / 要記入 / 要確認 / 作成メモ, no links, emails or phone numbers.
- Known limit: a skill written in katakana (e.g. パイソン) isn't caught. Note it in Status.
Warnings → status `needs_review` (same as the English resume: **Use it anyway**, **Regenerate**, **Use base**).

### 3. Queue and storage
- Migration **v17**: `ALTER TABLE prepare_queue ADD COLUMN ja_state TEXT` (NULL | queued | running | done |
  failed) and `ADD COLUMN ja_error TEXT`. When a Japan job is enqueued (`enqueue()` in `store.ts`) and
  `resumeJaReady()`, set `ja_state = 'queued'`.
- Worker (`prepare.ts`): the English resume runs first (as today); then, for a row with `ja_state = 'queued'`, one
  `askClaude({ job: "resume_ja", … })` run. Same concurrency slot, same daily cap (`CLAUDE_DAILY_RUNS`),
  `ClaudeUnavailableError` → stays queued. Log `resume_ja_tailored` / `resume_ja_failed` events.
- `tailored_resumes` already has `kind` and `UNIQUE(post_id, role_index, kind)`: store **two rows**, kinds
  `rirekisho` and `shokumu`, with the same `choices` JSON (the returned object), the same `status`, and each its own
  `pdf_path`. `variant` = `"ja"`.
- PDFs: `data/resumes/<post>-<role>/<ts>/履歴書_<name_latin>.pdf` and `職務経歴書_<name_latin>.pdf` (fall back to
  `Rirekisho.pdf` / `Shokumu_Keirekisho.pdf` if there's no `name_latin`). Use `renderJa(kind, s, doc)`.
- Base version (no Claude): `baseJaDoc(s)` → **Use base** button, like the English one.

### 4. Attaching
- `resumeBlock()` / `readyAttachment()` (`store.ts`) → for a Japan post with `resumeJaReady()`: the draft can be
  approved only when the English resume **and** both Japanese PDFs are ready; `filesFor()` (`drafts.ts`) freezes
  **three** attachments, Japanese first: 履歴書, 職務経歴書, English resume. Follow-ups repeat them (already how
  `attachments` works).
- If `resume_ja.yaml` isn't ready, a Japan job gets the English resume only and the Ready card says
  "Japanese resume not ready: Settings → Profile" (open question 1).

### 5. Bilingual email
- `email.yaml` (+ `email.example.yaml`, `lib/email-settings.ts` schema): optional `subject_ja` and `body_ja`,
  same placeholders as `body`, plus `{{intro_ja}}`, `{{highlights_ja}}`, `{{my_name_ja}}` (from
  `resume_ja.yaml` `name`).
- For a Japan job **with** `body_ja`: body = `body_ja` filled in, then a line `――――――――――――`, then `body` filled in
  (Japanese first). Subject = `subject_ja` if set, else `subject`.
  Example `subject_ja`: `{{role}}への応募（{{my_name_ja}} / {{my_name}}）`.
- The `draft-email` run for a Japan job also returns `intro_ja` and `highlights_ja` (same run, no extra quota):
  extend the schema with optional fields and add one rule to `.claude/skills/draft-email/SKILL.md` ("when asked for
  Japanese, write 丁寧語, no facts beyond the profile"). The existing claim / placeholder checks run on both.
- `{{resume_attached}}` Japanese wording: `履歴書・職務経歴書・英文レジュメを添付いたします。`

### 6. UI
- Ready card (`TailoredResume.tsx`, or a new `TailoredResumeJa.tsx` under it): **履歴書 PDF**, **職務経歴書 PDF**,
  the Japanese texts with an **English** toggle (from `en`), changes, gaps, warnings, **Regenerate** (with note),
  **Use base**, **Use it anyway**. Japan badge on the card.
- Apply-manually Japan jobs: **Download** links for all three PDFs.
- Routes in `routes/resumes.ts` (register **before** `/:post/:role`): `GET /:post/:role/ja` (view),
  `GET /:post/:role/ja/:kind/pdf`, `POST /:post/:role/ja/tailor`, `POST …/ja/base`, `POST …/ja/accept`.

### Cost
A Japan job is 3 Claude runs: draft (with Japanese parts), English resume, Japanese documents.

## Files touched (expected)
- `.claude/skills/tailor-resume-ja/SKILL.md` (new), `.claude/skills/draft-email/SKILL.md`
- `server/src/prepare/resume/ja-tailor.ts` (new), `ja-render.ts` (filenames helper), `store.ts`, `prepare.ts`,
  `prepare/drafts.ts`, `prepare/draft-prompt.ts`, `lib/email-settings.ts`, `skills/claude.ts` (`ClaudeJob`),
  `db/migrations.ts` (v17), `routes/resumes.ts`
- `profile/email.example.yaml` (`subject_ja`, `body_ja`)
- `client/src/components/TailoredResume.tsx` (+ maybe `TailoredResumeJa.tsx`), `ReadyPage.tsx`, `lib/api.ts`
- `server/test/resume-ja-tailor.test.ts` (new): prompt has no personal data; schema; claim check (number, tech,
  marker, link); worker stores two rows; three attachments frozen at approval; bilingual body; English-only fallback
- `README.md`, `TESTING.md`, `PLAN.md`, this doc

## How to test
- `cd server && npm test` (fake `claude` like `test/resume.test.ts`; never call the real one in tests).
- Real app, **Dry run on**: set `checked: true` in `resume_ja.yaml` once it has no unfinished fields → accept one
  Japan job → Ready: three PDFs, English toggle, warnings → Approve → the dry-run email in your inbox has both
  languages and three attachments.

## Open questions — answered by the owner (2026-12-15)
1. `resume_ja.yaml` not ready → **send Japan jobs with the English resume only**, with a warning on the Ready card
   ("Japanese resume not ready: Settings → Profile"). Not held in To review.
2. Japan jobs that only have an apply form (no email) → **yes**: the Japanese documents are tailored for them too,
   and Apply manually shows **Download** links for all three PDFs.
3. 職務経歴書 longer than 4 pages → **no warning**.

## Status
✅ Built on 2026-12-15 (branch `HL-27`). Server suite: **250 pass** (23 new). Client type-checks and builds. UI checked in
a throwaway sandbox (scratch DB + example profiles, Claude off, fake model replies, real Chrome printing).

### What was built
- **Skill** `.claude/skills/tailor-resume-ja/SKILL.md`; `ClaudeJob` gets `"resume_ja"`.
- **`prepare/resume/ja-tailor.ts`**: `jaSourceForLlm` (career facts only), `buildJaPrompt`, `JaChoicesSchema` (lists
  capped; `en` optional), `baseJaChoices`, `applyJaChoices` (an empty text keeps the file's), `checkJaClaims`.
- **Claim check** (Japanese texts only, never `en`): numbers (NFKC, `4,000` → `4000`, `{{experience}}` removed first),
  every Latin-script word (any position in a sentence) must be in what Claude saw, the company's name only in the
  志望動機, unfinished markers, links / emails / placeholders. A number glued to letters (the 5 of `JLPT N5`) isn't a
  reusable number, so `5年の経験` is still flagged. Known limit: skills in katakana (パイソン) aren't caught.
- **Migration v17**: `prepare_queue.ja_state`, `ja_error` and **`ja_note`** (added: your Regenerate note for the
  Japanese documents, kept apart from the English one).
- **Queue** (`store.ts`): the first `enqueue()` of a Japan job with `resumeJaReady()` sets `ja_state = 'queued'`;
  Regenerate on the English resume doesn't redo them. `enqueueJa()` (re)makes only the Japanese ones. English **Use
  base** / **Edit** keep the row while Japanese work is pending (before, the row was deleted).
- **Worker** (`prepare.ts`): one row can be picked for its English resume, its Japanese documents, or both (same
  slot, English first). `ja_state = 'running'` is the run's claim: Regenerate or Use base meanwhile drops its result.
  Snippet-only jobs wait for both; `ClaudeUnavailableError` → stays queued; other errors → `failed` +
  `resume_ja_failed`. Events: `resume_ja_queued`, `resume_ja_tailored`, `resume_ja_failed`, `resume_ja_accepted`.
- **Storage**: two `tailored_resumes` rows (`rirekisho`, `shokumu`, `variant = 'ja'`, same choices / status /
  warnings), PDFs `履歴書_<name_latin>.pdf` / `職務経歴書_<name_latin>.pdf` (`jaFileName`). `useBaseResumeJa`,
  `acceptResumeJa`.
- **Attaching**: `resumeBlock()` = English block, then the Japanese one (queued / running / failed / flagged / file
  missing). `readyAttachments()` → 履歴書, 職務経歴書, English. The Japanese documents are attached when they were
  wanted (queued, or made with Use base); a Japan job queued while `resume_ja.yaml` wasn't ready → English only.
  Drafts → Needs details includes Japan emails waiting on their Japanese documents.
- **Bilingual email**: `email.yaml` `subject_ja` / `body_ja` (checked like `body`); placeholders `{{intro_ja}}`,
  `{{highlights_ja}}`, `{{my_name_ja}}`. The `draft-email` run returns `intro_ja` / `highlights_ja` for a Japan job when
  `body_ja` is set (same run). Body = Japanese, `――――――――――――`, English. Japanese parts are claim-checked
  (warnings start "Japanese:"); missing parts → a warning, not a failed draft. `{{resume_attached}}` in Japanese:
  `履歴書・職務経歴書・英文レジュメを添付いたします。` (three PDFs) or `英文レジュメを添付いたします。` (English only).
  In English, a Japan email with three PDFs says "I've attached my resume, along with my 履歴書 (rirekisho) and
  職務経歴書 (shokumu keirekisho) in Japanese." Follow-ups stay English and repeat all three files.
- **Routes**: `GET …/ja`, `GET …/ja/:kind/pdf` (`?download=1`), `POST …/ja/tailor` `{ note? }`, `…/ja/base`,
  `…/ja/accept`; `GET /api/drafts/:id/attachment?i=N`. `lib/content-disposition.ts`: UTF-8 file names with an ASCII
  fallback (`Rirekisho_…`, `Shokumu_Keirekisho_…`); Node refuses raw non-ASCII header values.
- **UI**: `TailoredResumeJa.tsx` under the English resume box (Ready card and Apply-manually jobs): Japan badge, both
  PDFs + page counts (Download on Apply-manually), warnings, the tailored texts with an **English** toggle
  (`{{experience}}` filled in as printed), changes, gaps, **Use it anyway**, **Regenerate…**, **Use base**, and
  "Japanese resume not ready …" when it applies. Sent emails and follow-ups link every attached file.

### Owner answers (open questions, 2026-12-15)
1. Not ready → English resume only, with the warning. 2. Apply-manually Japan jobs → yes, download links for all
three. 3. No page warning for the 職務経歴書.

### Tests
- `server/test/resume-ja-tailor.test.ts` (9): skill loads; no personal data in the prompt, contacts masked; schema caps;
  apply fallback; base and a faithful reply pass; numbers (full-width, commas, `N5`, experience); tools / names / the
  company; markers / links; `en` never checked.
- `server/test/resume-ja-prepare.test.ts` (14): Japan job → English + two Japanese rows from one run, nothing personal
  sent; India job; file not ready; flagged → Use it anyway; Regenerate English doesn't redo them; regenerate with a
  note; bad reply; usage limit waits; Apply-manually job; three attachments frozen, sent, repeated by the follow-up;
  approve blocked while queued / flagged; attachment route by index; bilingual body and subject; India stays English;
  Japanese claim warnings; `email.yaml` checks; the five routes.

### Not done / open
- Not run against the real Claude or a real Gmail send. Before using it: add `subject_ja` / `body_ja` to your
  `profile/email.yaml` (copy from `email.example.yaml`), set `checked: true` in `resume_ja.yaml` once it has no
  unfinished fields, then follow **How to test** with Dry run on.
- A Japan job drafted before `resume_ja.yaml` was ready stays English-only until you press **Make Japanese
  documents…** on its card; its email text keeps the English-only wording (Regenerate the email to update it).
- Japanese follow-up text (`followup.body_ja`) is still out of scope.
