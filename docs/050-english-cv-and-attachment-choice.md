# 050 — English CV (tailored per job) and choosing the attachments of each email

> Planned on 2026-12-15/16 with the owner, after 049 (committed on HL-27). Branch HL-28.

## Goal
1. A new document, the **English CV**: a full, multi-page English career document (every project with duties,
   results and tech, personal projects, skills, self-PR), tailored to each accepted job like the other documents.
2. **Fixed document set per job type, with a tick box per document** on the Ready card:
   - **Japan jobs:** English resume, 履歴書, 職務経歴書 (no English CV).
   - **Other jobs:** English resume, English CV.
   All of them are ticked by default. You can untick one (at least one stays ticked).
3. **Tailored when you accept**, as today (038/049): the ticked documents are tailored in the background, you
   preview the PDFs on the card, then approve the email, which queues it for sending with the ticked PDFs.

Owner decisions (2026-12-15/16):
- **CV source:** a new `profile/cv.yaml`, not the one-page `resume.yaml`.
- **Document sets:** Japan = English resume + 履歴書 + 職務経歴書; others = English resume + English CV. The English
  CV is not offered on Japan jobs.
- **When:** tailored on accept (every time, for the ticked documents), previewed, then approved and queued.
- **CV page limit:** none. One CV for every job type (it's only used on non-Japan jobs anyway).

## Scope
In:
- `profile/cv.example.yaml` (committed) and the owner's `profile/cv.yaml` (gitignored), with a status check and a
  preview in Settings → Profile, like `resume.yaml` and `resume_ja.yaml`.
- New skill `.claude/skills/tailor-cv/SKILL.md`; `ClaudeJob` gets `"cv"`; prompt, zod schema, apply and claim check
  in `prepare/resume/cv-tailor.ts`; HTML and PDF in `prepare/resume/cv-render.ts`.
- Per job (post + role) ticks; queue state for the CV; Ready card tick boxes and CV box; attachments and the
  email's attachment line follow the ticks.
- Apply-manually jobs: the same documents, tailored on accept, with Download links.
- Tests, README, TESTING, PLAN, this doc's Status.

Out:
- A form to edit `cv.yaml` (edit the YAML, like the other sources).
- An English CV for Japan jobs.
- Changing what follow-ups attach (they repeat the first email's attachments, as today).

## Design

### 1. The source: `profile/cv.yaml`
Same shape as the `cv` part of `resume_ja.yaml`, in English, plus contact details:
```yaml
checked: false
name: Your Name
contact: { email: …, phone: …, linkedin: …, github: …, location: Hisar, India }   # never sent to Claude
career_start: 2024-07            # for {{experience}} ("2 years 5 months")
summary: |
highlights: []
companies: [{ period, name, role }]
company_note:                     # optional
projects: [{ id, name, period, team, role, duties: [], results: [], tech: [] }]
personal_projects: []
skills: [{ label, items: [] }]
education: [{ period, text }]
activities: []
self_pr: [{ title, text }]
```
- Unfinished markers `[To fill…]`, `[To confirm…]`, `TODO`, `TBD` mark the file not ready (same rule as 048).
- `cvReady()` = parses, no unfinished fields, `checked: true`. Not ready → on non-Japan jobs the CV tick is shown
  disabled with "English CV not ready: Settings → Profile", and the email goes out with the resume only.
- I draft the owner's `cv.yaml` from the English check copy and the 2026-12-15 answers (same facts as
  `resume_ja.yaml`); the owner checks it and sets `checked: true`.

### 2. What Claude sees and returns
Sent: summary, highlights, companies (period, role), projects, personal projects, skills, activities, self-PR, plus
the job (title, company, summary, stack) and the job text with contacts masked. **Never sent:** name, contact.

Returned (one JSON object, zod-checked):
`summary`, `highlights` (max 4), `project_order` (ids from the file), `self_pr` (max 3, `{title, text}`),
`changes` (max 6), `gaps` (max 8). Duties, results and tech are **never rewritten**: they're printed from the file,
only reordered. An empty field keeps the file's text.

### 3. Claim check
Reuse the English resume's checker (`TECH`, `words`, `forms` from `tailor.ts`): every number and every tech or
Latin word in the tailored texts must be in `cv.yaml`; unknown ids in `project_order` are dropped. A failed check →
`needs_review` with warnings (Use it anyway / Regenerate / Use base), as for the other documents.

### 4. Ticks
- New table (migration **v18**): `attach_choice (post_id, role_index, kinds TEXT /* JSON list */, updated_at,
  PRIMARY KEY (post_id, role_index))`. Kinds: `resume_en`, `cv_en`, `rirekisho`, `shokumu`.
- No row → all of the job type's documents whose source is ready:
  Japan → `resume_en`, `rirekisho`, `shokumu` (the Japanese two only if `resume_ja.yaml` is ready);
  others → `resume_en`, `cv_en` (the CV only if `cv.yaml` is ready).
- Allowed kinds per job type are fixed (`cv_en` is refused on a Japan job; `rirekisho`/`shokumu` on others).
  At least one must stay ticked.
- `POST /api/resumes/:post/:role/choice { kinds }` saves the ticks. Ticking a document that has no tailored PDF
  for this job queues it; unticking keeps the PDF (re-ticking reuses it, no new run).

### 5. When tailoring happens: on accept
- `enqueue(post, role)` (called where it is today: when the draft is written, when an Apply-manually job is
  accepted, "attach all") queues the job's ticked kinds: English resume, Japanese (one run for both, 049), CV.
- The worker tailors them in the background; the card shows each one's progress, then the PDFs to preview.
- **Approve** is possible once every ticked document is ready (as 049 does for its three). Approving freezes the
  ticked PDFs as attachments and queues the email for sending (Dry run and daily limits apply as today).

### 6. Queue and storage
- Migration v18 also adds `prepare_queue.cv_state`, `cv_error`, `cv_note` (same states as `ja_state`).
- Worker (`prepare.ts`): one more `askClaude({ job: "cv" })` run per row with `cv_state = 'queued'`; same slot,
  daily cap and usage-limit handling. Events `cv_queued`, `cv_tailored`, `cv_failed`.
- Stored in `tailored_resumes` as kind `cv_en`, PDF `CV_<Name>.pdf`.
- Regenerate English resume no longer re-runs anything else (049 already works this way for the Japanese ones).

### 7. Attachments and the email text
- `resumeBlock()` / `readyAttachments()` look at the ticked kinds only, in this order: 履歴書, 職務経歴書, English
  resume (Japan jobs); English resume, English CV (others).
- The attachment line follows the ticks:
  - Japanese: `履歴書・職務経歴書・英文レジュメを添付いたします。` (only the ticked names, joined with ・).
  - English: "I've attached my resume and CV." / "my resume" / "my CV"; for Japan jobs it names the ticked
    Japanese documents too.
- If the ticks change after the draft is written, the attachment line in the body is replaced when it's still
  there word for word; if you edited it, the draft gets a warning "Check the attachment line" instead.

### 8. UI
- Ready card, above the documents: **Attach:** tick boxes, each with its state (preparing, ready, needs review,
  failed, source not ready in Settings).
- New **English CV** box (`TailoredCv.tsx`, non-Japan jobs): PDF link with page count, summary and highlights,
  changes, gaps, warnings, Regenerate (with note), Use base, Use it anyway.
- Apply-manually jobs: the same tick boxes; **Download** links for every ready, ticked document.
- Settings → Profile: `cv.yaml` status and a **Preview CV** button.

### Cost
Per accepted job: 1 run for the email, plus 1 per ticked document set: a Japan job is 1 + 2 (English resume,
Japanese documents in one run), another job 1 + 2 (English resume, English CV). That's the same as 049 for Japan
jobs and one more run than today for other jobs. Unticking the CV before it starts saves that run; Use base costs
none.

## Files touched (expected)
- `.claude/skills/tailor-cv/SKILL.md` (new)
- `server/src/prepare/resume/cv-source.ts`, `cv-tailor.ts`, `cv-render.ts` (new), `store.ts`, `prepare.ts`,
  `prepare/drafts.ts`, `lib/email-settings.ts`, `skills/claude.ts`, `db/migrations.ts` (v18), `routes/resumes.ts`,
  the 048 profile/preview route
- `profile/cv.example.yaml` (new)
- `client/src/components/TailoredResume.tsx`, `TailoredCv.tsx` (new), `AttachChoice.tsx` (new), `ReadyPage.tsx`,
  the Settings → Profile page, `lib/api.ts`, `styles.css`
- `server/test/cv-tailor.test.ts`, `server/test/attach-choice.test.ts` (new)
- `README.md`, `TESTING.md`, `PLAN.md`, this doc

## How to test
- `cd server && npm test` (fake Claude and fake printer, as in 049).
- Tests: no personal data in the CV prompt; schema; claim check (number, tech, unknown project id); default ticks
  per job type and when a source isn't ready; `cv_en` refused on a Japan job and `rirekisho` on others; accept
  queues exactly the ticked kinds; ticking later queues only the new kind, unticking keeps the PDF; approve blocked
  until every ticked document is ready; attachments frozen in order; attachment line in both languages; the line
  replaced or a warning when edited; at least one tick.
- Browser, sandbox as in 049: one Japan job and one Indian job; change ticks; check the PDFs and the email.

## Open questions — answered by the owner
1. (12-15) CV page limit: none.
2. (12-15) One CV for every job type.
3. (12-16) Japan jobs: English resume + 履歴書 + 職務経歴書, no English CV. Other jobs: English resume + English CV.
   All ticked by default, tailored on accept, previewed, then approved and queued.

## Status
Planned (2026-12-16). In progress.

### Step 1 — source, PDF and preview (built 2026-12-16)
- `server/src/prepare/resume/cv-source.ts`: zod schema, `cvContentStatus` / `checkCv` / `loadCv` / `cvReady`,
  unfinished fields by project name, repeated ids refused, `experienceTextEn` ("2 years 5 months").
- `server/src/prepare/resume/cv-render.ts`: `CvDoc` (summary, highlights, project_order, self_pr), `baseCvDoc`,
  `orderProjects`, `cvHtml`, `cvFileName` (`CV_<Name>.pdf`), `renderCv`. Projects may split across pages (headings
  stay with their first lines); the owner's draft prints on 4 pages.
- `profile/cv.example.yaml` (fictional data). `cv.yaml` is covered by the existing `profile/*` ignore rule.
- Routes `GET /api/resumes/cv/status`, `GET /api/resumes/cv/preview`; `cv` added to the settings editor's files.
- Client: `CvSetup.tsx` on Settings → Profile (status, unfinished list, Preview link, YAML editor); `resumeApi.cvStatus`,
  `cvPreviewUrl`, type `CvStatus`.
- Tests: `server/test/cv.test.ts`, 8 tests. Full suite 258/258; server and client `tsc` pass.
- The owner's `cv.yaml` was drafted in the scratchpad from the English check copy and the 2026-12-15 answers.

### Step 2 — tailoring and claim check (built 2026-12-16)
- `.claude/skills/tailor-cv/SKILL.md`: only facts from the source; changes summary, highlights, project order and
  self-PR; duties, results and tech are never rewritten; keeps `{{experience}}`; no company name, no links.
- `server/src/prepare/resume/cv-tailor.ts`: `CvChoicesSchema` (trims, caps, tolerates nulls), `CV_SYSTEM_PROMPT`,
  `cvSourceForLlm` (no name or contact), `buildCvPrompt` (job contacts masked), `baseCvChoices`, `applyCvChoices`
  (empty → the file's text; unknown project ids dropped), `cvCorpusOf`, `checkCvClaims`: numbers not in cv.yaml
  (a number inside a name like JLPT N5 doesn't count), stuffed tech and unknown names, the hiring company named,
  unfinished markers, links.
- `tailor.ts`: `unknownNames` is now exported (reused).
- Tests: `server/test/cv-tailor.test.ts`, 6 tests. Full suite 264/264; `tsc` passes. The owner's unchanged
  `cv.yaml` gets no warnings from its own claim check.

### Step 3 — ticks, queue, worker and routes (built 2026-12-16)
- Migration **v18**: table `attach_choice (post_id, role_index, kinds, updated_at)`; `prepare_queue.cv_state`,
  `cv_error`, `cv_note`. `ClaudeJob` gets `"cv"`.
- `store.ts`: `DocKind`, `DOC_ORDER` (履歴書, 職務経歴書, English resume, English CV), `allowedKinds`, `sourceReady`,
  `defaultKinds`, `tickedKinds`, `setTicks` (validates, saves, queues newly ticked documents), `addTicks`.
  - Ticks are frozen the first time a job is queued, so finishing a source file later doesn't change an old job.
  - A job prepared before 050 (no ticks saved) keeps what 049 attached.
  - `enqueueDocs` queues every ticked document that isn't made or on its way: called when a draft is written, an
    Apply-manually job is accepted and in "attach all" (replaces the 038 `enqueue` there). `enqueue` now only
    (re)makes the English resume; `enqueueCv` / `dequeueCv` / `tailoredCvRow` / `cvWanted` added.
  - `resumeBlock` and `readyAttachments` look at the ticked documents only, in `DOC_ORDER`.
- `prepare.ts`: `buildCv` / `runCv` in the same slot after the English resume and the Japanese pair; usage limit →
  stays queued; `useBaseCv`, `acceptCv`, `cvView`. Use base (Japanese or CV) ticks that document.
- Routes: `GET/PUT /api/resumes/:post/:role/ticks`; `GET …/cv`, `GET …/cv/pdf`, `POST …/cv/tailor`, `…/cv/base`,
  `…/cv/accept` (refused on Japan jobs, and while cv.yaml isn't ready).
- Tests: `server/test/cv-prepare.test.ts`, 8 tests (defaults per job type, CV run, prompt has nothing personal,
  frozen ticks, ticking later queues only the CV, untick keeps the PDF, an unticked resume isn't tailored, bad
  ticks refused, flagged CV blocks approval, regenerate with a note, Use base, routes). Full suite 272/272.

### Step 4 — the attachment sentence follows the ticks (built 2026-12-16)
- `drafts.ts`: `attachedLineEn(kinds)` / `attachedLineJa(kinds)` build `{{resume_attached}}` from the ticked documents
  ("I've attached my resume and CV." / "my CV." / "my resume, along with my 履歴書 … in Japanese.";
  `履歴書・職務経歴書・英文レジュメを添付いたします。`). They give exactly 049's sentences for 049's cases. The fixed
  `RESUME_ATTACHED*` constants are gone; `attachInstead` and follow-ups use the builder too.
- `retextAttachLine`: when the ticks change (`setTicks`, or Regenerate / Use base adding a document), the job's email
  in To review (attach mode) gets the new sentence in place of the old one, in both languages. If you edited the
  sentence, it's left alone and the draft gets a warning "Check the attachment sentence (you edited it): it should
  now say …"; the warning only appears when the template uses `{{resume_attached}}`, and goes away on the next
  successful replace. `store.ts` calls it through `onTicksChanged` (no import cycle).
- Tests: 3 more in `server/test/cv-prepare.test.ts` (sentences, emails per ticks, rewrite / warning / clear).
  Full suite 275/275; server and client `tsc` pass.

### Step 5 — UI (built 2026-12-16)
- `AttachChoice.tsx`: tick boxes at the top of the job's documents ("Attach:" on the Ready card, "Prepare:" on an
  Apply-manually card). The last tick can't be removed; a document whose source isn't ready is greyed "(not ready)".
  A change reloads every box on the card and the draft (its attachment sentence changed).
- `TailoredCv.tsx`: the English CV box (non-Japan jobs): status, CV PDF link + pages (+ Download on Apply-manually),
  warnings, tailored texts, what changed, gaps; Use it anyway / Regenerate… (note) / Use base. Hidden when the CV is
  unticked and was never made.
- `TailoredResume.tsx`: holds the ticks, shows the English resume box while it's ticked or made ("Not attached
  (unticked)" when off), then the Japanese box (049) and the CV box. `api.ts`: `DocKind`, `TicksView`, `CvView`,
  `resumeApi.ticks.*`, `resumeApi.cv.*`.
- Fix found in the browser: the draft editor (`ReadyPage.tsx`) treated any server-side change to the text as your
  edit and kept the old text, so the new attachment sentence didn't show. It now compares against the text it last
  showed; unsaved edits are still kept. An old Approve error now clears when you act on the documents.
- Browser check (scratch DB + profile, Claude faked, no Gmail): Japan job untick/re-tick 職務経歴書 → both sentences
  change in the editor; unsaved edit kept across a tick change; India job with a flagged CV → Approve refused with
  "Check the CV's warnings first…", Use it anyway → ready; untick the resume → "I've attached my CV.", approve →
  attached `CV_<name>.pdf` only. CV PDF served with X-Pages. Not checked in the browser: the Apply-manually card's
  CV Download link (no such job in the sandbox).
- Known limit: if you tick while you have unsaved edits in the email, your text (with the old sentence) is kept; Save
  then stores the old sentence. Check the sentence before saving.
- Client `tsc` passes; server suite 275/275.

### Step 6 — docs (2026-12-16)
- README: new section "English CV and choosing what to attach (050)" + the ticks / CV routes; settings files list
  now names `resume_ja` and `cv`. TESTING: a 050 checklist. PLAN: Phase 11 gets the 050 line with the owner's
  decisions; referrals renumbered to 051.

## Final status (2026-12-16)
Built in six steps (above). Server suite **275/275**, server and client `tsc` pass, client build passes, browser
check in a scratch sandbox (step 5). Not committed yet (branch HL-28).

Open questions:
- **Unticking a queued document doesn't cancel it.** It isn't attached, but its Claude run still happens. Cancelling a
  queued (not yet running) run on untick would save that run.
- **Ticking while you have unsaved edits** keeps your text with the old sentence; Save stores it. Check the line.
- The owner still has to check **Preview CV** and both Japanese previews and set `checked: true` in `cv.yaml` and
  `resume_ja.yaml` before real jobs get these documents.
- Not checked in the browser: the CV Download link on an Apply-manually card.
