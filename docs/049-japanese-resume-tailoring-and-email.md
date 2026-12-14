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

## Open questions (ask the owner)
1. `resume_ja.yaml` not ready: send Japan jobs with the English resume only (recommended, with a warning), or hold
   them in To review until it's ready?
2. Should Japan jobs that only have an apply form (no email) also get the PDFs to download? (Recommended: yes.)
3. Soft warning when the 職務経歴書 is longer than 4 pages?

## Status
Planned.
