# 039 — Tailored resume PDF, attached to the email

## Owner request (2026-12-05)
Build with 038. Emails attach the tailored resume PDF, not links (`docs/029`, decisions 15–17). The current resumes are
the three Drive links in `profile/email.yaml`. Include the ERP RAG chatbot bullet.

## Goal
Each accepted job gets a one-page resume tailored to it from facts you checked, and that PDF is what gets sent.

## Scope

### In
- `profile/resume.yaml` (gitignored; `resume.example.yaml` committed): the source of truth, with the three variants.
- Tailoring: the model only chooses and rewords what is in `resume.yaml`; a claim check flags anything new.
- One-page A4 PDF.
- Review: view the PDF, what changed, gaps; Regenerate with a note, Edit, Use base resume, Use it anyway.
- The sender attaches the PDF (emails and their follow-ups). Apply-manually jobs: Download PDF.
- Editing and checking `resume.yaml` on the Setup page, with a preview PDF per variant.

### Out
- Foreign formats and translation (041), referrals (040).

## Design
- **Nothing changes until you tick it.** Attach mode starts only when `profile/resume.yaml` is valid and has
  `checked: true`. Until then drafts link your resume as before.
- Emails already approved or queued are never changed: they send exactly as you approved them. A draft in To review
  that still links the resume can be switched with **Tailor resume** (Back to review first for queued ones).
- New drafts in attach mode leave out the template line with `{{resume_link}}`. The draft waits under **Needs details**
  until its PDF is ready; it can't be approved without it, and never goes out with a link or without the resume.
- Approving freezes the file: the email keeps that PDF even if you re-tailor later. If the file is gone at send time,
  the email goes to Failed and isn't sent.
- Variant: the one with the same name as the draft's resume in `email.yaml`; otherwise the best `match` words.
- Model input: `resume.yaml` without your name and contact details, and the job with emails and phones masked.
- Claim check (plain code): a rewritten bullet may use only numbers of its source bullet; the summary only numbers in
  `resume.yaml`; no tool, skill or capitalised name that `resume.yaml` doesn't contain. Titles, employers, dates and
  skills are always printed from `resume.yaml`, never from the model. It can't catch every overstatement, so the card
  lists each rewrite for you to read.
- PDF: HTML printed by the installed Chrome / Chromium headless (`CHROME_PATH`), instead of adding Playwright. Longer
  than one page → tighter spacing, then the lowest-ranked bullets are left out (and listed).
- Files: `data/resumes/<post>-<role>/<time>/<Your_Name>_Resume.pdf`.

## Data model (migration v14)
`prepare_queue`, `tailored_resumes` (one current row per post + role), `drafts.resume_mode` (`link` | `attach`),
`drafts.attachments` (frozen at approval).

## Files touched
`server/src/resume/{source,tailor,render}.ts`, `server/src/pipeline/{drafts,followups,prepare}.ts`,
`server/src/send/{mailer,sender}.ts`, `server/src/routes/{resumes,drafts,posts,settings}.ts`,
`server/src/lib/settings-files.ts`, `client/src/components/{TailoredResume,DraftsPage,PostsPage,SettingsEditors}.tsx`,
`profile/resume.example.yaml`, `README.md`, `PLAN.md`, `TESTING.md`.

## How to test
`npm test`, `npm run typecheck`, `npm run build`; then the steps in `TESTING.md`.

## Status
Built (2026-12-05), on branch `HL-19`, not committed.

- `profile/resume.yaml` written from your three Drive resumes plus the ERP RAG chatbot bullet, with variants
  *Full stack AI*, *Full stack*, *Backend + AI*. It is `checked: false`: **attach mode is off until you tick it.**
  All three print on one page, with working LinkedIn and GitHub links.
- Also built: **Tailor resumes for N emails in To review** (switches older drafts); the Resume card on Setup.
- `npm test` → 194 pass; typecheck, build pass. Screens checked on a throwaway copy of the database (migration v14
  applied there; the 9 queued emails stayed `link`, unchanged).

### Open
- No real email with an attachment has been sent yet: do a dry run first (`TESTING.md`, part D).
- The claim check is word-based: it catches new numbers, tools and names, not every overstatement in plain words.
- ~~Your email template doesn't mention an attachment.~~ Done (2026-12-08): new placeholder `{{resume_attached}}`
  = "I've attached my resume." when the PDF is attached; empty (line left out) while the email links the resume.
  Added under `**Resume:** {{resume_link}}` in both bodies of `email.yaml` and `email.example.yaml`. **Tailor
  resume** on an older draft turns its link line into that sentence. Tests: 194 pass; typecheck passes.
- `.claude/settings.json` (project permission rules) is committed with this change, by the owner.
