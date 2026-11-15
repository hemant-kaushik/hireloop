# 012 — Phase 3 (parts 1 + 2 of 3): Email drafts + review page

## Goal
For every matched post, have an email ready in the owner's own format. The owner reviews each one, edits it if needed, and approves or rejects it. Sending (Gmail SMTP, queue, dry run) is part 3 (`013-…`). Nothing is sent in this change.

## Owner decisions (2026-11-15)
1. Drafts are made **automatically** for every Matched post at the end of a Process run (1 LLM call each).
2. **Short and direct**, in the owner's own email format (pasted on 2026-11-15): greeting, intro, experience highlights, a "Profile Summary" block, the resume link, a closing line and a signature.
3. Signature from `profile.md`'s Contact section: name, title, phone, LinkedIn, GitHub.
4. Emails go from the address in `profile.md` (checked against `GMAIL_USER` in part 3).
5. Job lists: **one draft for the best role**. Other fitting roles are listed on the card, and the owner can draft one if its address differs.
6. Same HR address already emailed or approved within `send.recontact_after_days` → the draft is **skipped** with "already contacted on <date>". No override.
7. Approve = queued for sending. Sending starts by itself in part 3, with a Pause switch.
8. **No PDF attachment.** The owner has several resumes on Google Drive. Each email contains the link to the resume that best fits the role.
9. (Open: notes for "Apply manually" posts. To be asked again later.)
10. Follow-ups and reply tracking stay in Phase 4.

## Scope
**In**

*Settings: `profile/email.yaml`* (gitignored; `profile/email.example.yaml` committed)
- `title` (for the signature), `resumes` (name, Google Drive `link`, `match` words, optional `relevant_experience`), `subject` and `body` templates with `{{placeholders}}`.
- Placeholders:
  - `hr_name`, `my_name`, `role`, `company`, `relevant_experience`, `resume_link`, `signature`: filled locally, never by the LLM.
  - `intro`, `highlights`: written by the LLM for each job.
- A body line whose placeholder is empty is left out (e.g. no `relevant_experience` for that resume).
- Validated like `preferences.yaml`. It shows on the Setup page and doesn't block Phase 2.

*Drafting (`pipeline/draft-prompt.ts`, `pipeline/drafts.ts`)*
- **Target:**
  - Role: the post's best role (`jobs.best_role`).
  - Recipient: that role's first email (`role_results[best].emails`), or the post's emails for pre-010 rows.
  - No email → no draft.
- **Resume:** the resume whose `match` words appear most in the role's title + stack. On a tie, the first resume in the list.
- **Greeting:** the post author's first name if the author looks like a person (not a company page, not "Pvt Ltd/Solutions/Careers/…"); otherwise "there". It's editable.
- **Skip before any LLM call:**
  - the address is in `contacts` within `recontact_after_days`, or
  - another draft to the same address is approved/sent within that window.
  - The draft is stored as `skipped` with the reason.
- **What the LLM gets:**
  - `profile.md` without the Contact section, with the owner's name replaced by `[MY_NAME]` and any email/phone masked
  - the role's facts (title, company, experience, location, stack) and the post summary
  - the template, so it sees where its text goes
  - an optional hint (Regenerate)
  - It never sees the post text, the author or the HR address.
- **What the LLM returns:** `{ intro, highlights }` (Zod-checked, length-limited, no links or emails). `[MY_NAME]` is filled in locally.
- **Claim check (free, local)**, shown as warnings on the card:
  - a stack term in the draft that isn't in `profile.md`
  - a number in the LLM text that isn't in `profile.md`
  - leftover `[…]`/`{{…}}`
- **Process run:** after the posts, drafts every `matched` post that has none, until the LLM budget runs out. If `email.yaml` isn't ready, drafting is skipped with a note. Re-apply rules never calls the LLM, so it never drafts.

*DB (migration v5)*
- `drafts` (one per post + role)
  - Columns: to, subject, body, status `drafted | approved | rejected | skipped`, skip_reason, resume, hr_name, LLM parts, warnings, edited, provider/model, timestamps; plus `sent_at`, `message_id`, `error` for part 3.
- `contacts` (email PK, last_contacted_at, times_contacted): written by part 3, read here for skipping.
- Every draft action is logged to `events`.

*API (`routes/drafts.ts`)*
- `GET /api/drafts?status=` returns:
  - drafts with the post/job context and the other fitting roles
  - counts per status
  - `pending` (matched posts without a draft)
  - resume names, the From address, and settings problems
- `POST /api/drafts { post_id, role_index? }`: draft one post or role (1 LLM call).
- `POST /api/drafts/run`: draft all pending posts in the background, as part of the Process run state.
- `PUT /api/drafts/:id { to_email?, subject?, body?, resume? }`: save edits. Changing the resume swaps the link.
- `POST /api/drafts/:id/regenerate { hint? }` (1 LLM call), `/approve`, `/reject`, `/reopen`.
  - Approve re-checks the 30-day rule (409 if broken).

*UI*
- New **Drafts** page with tabs To review / Approved / Skipped / Rejected.
- **Card:**
  - Job: title, company, score, summary, post link.
  - Draft fields: editable To, resume picker, subject and body.
  - Warnings; other fitting roles with a "Draft this role" button.
  - Buttons: Save / Approve / Reject / Regenerate (with a hint box).
- A banner "N matched posts have no draft yet → Draft them".
- The Matched card on the Posts page shows the draft's status.
- Setup page: an "Email drafts" row for `email.yaml`. The resume row is relabelled: `resume.pdf` is no longer attached.

**Out (part 3, `013-…`)**
- Gmail SMTP (Nodemailer), the send queue, the daily cap and gaps, dry run, the Pause switch, writing `contacts`, and checking that `GMAIL_USER` equals the profile email.
- PDF attachments: the owner chose Drive links.

## Files touched
- `server/src/db/migrations.ts`
- `server/src/lib/{profile,email-settings}.ts`
- `server/src/pipeline/{draft-prompt,drafts,process}.ts`
- `server/src/routes/{drafts,posts,process}.ts`, `server/src/app.ts`
- `client/src/App.tsx`, `client/src/components/{DraftsPage,PostsPage,ProfileCard,ProcessBar}.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`
- `profile/email.example.yaml`, `profile/README.md`
- `server/test/drafts.test.ts`, `server/test/helpers.ts`
- `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, `npm run typecheck` (dummy data and a fake LLM only).
2. Fill `profile/email.yaml` (resume links). The Setup page shows "Email drafts: ready".
3. Click **Draft them** on the Drafts page (1 call per matched post). Read each draft, edit, change the resume, regenerate with a hint, then approve or reject.
4. Nothing is sent: approved drafts wait for part 3.

## Status
**Done (code). Waiting for the owner's first real drafts.** No real LLM calls were made for this change.

### What was built
As scoped. Details worth knowing:
- **Template:** `profile/email.yaml` was created for the owner from the format they pasted, with their one Drive resume link as "Full stack".
  - `relevant_experience` is left commented out, so the "Total Relevant Experience" line is dropped until it's filled in.
  - Other resumes still need to be added.
- **Greeting:** the author's first name when the author has 2+ name words and no company words; otherwise "Hi there,". The author isn't always the person behind the email address, so check it on each card.
- **Changing the resume:**
  - On an unedited draft, the email is re-rendered.
  - On an edited one, only the link (and the relevant-experience value) is swapped, so the edits are kept.
- **Regenerate** replaces manual edits (the UI asks first).
- **Warnings** are hidden once the owner edits the body; they apply to the LLM text, which the owner has now reviewed.
- **Skipped drafts:** stored without a subject or body. Drafting the post again re-checks the rule: if the address is free now (e.g. the other draft was rejected), it's drafted for real.
- **Job lists:** for another fitting role with the **same** address, the card says "mention it in this email instead" (one email per address).
- **Drafting step:** runs at the end of every Process run, and also via **Draft N matched posts** (`POST /api/drafts/run`, `drafts_only`). It shares the run state with Process, so the two never overlap. Single-draft actions get 409 while a run is going.
- **Missing `email.yaml`:** Process still works; the run notes "Drafts skipped for N matched post(s)". The Setup page shows the file; it doesn't block `ready`.

### Test results (2026-11-15)
- `npm test`: **86/86** (all dummy data, fake LLM). New `drafts.test.ts` (11 tests) covers:
  - greeting, resume choice, template line-dropping, and the claim check
  - `email.yaml` validation and Contact parsing
  - drafting prompt privacy: no post text, author, HR email, phone, or the owner's name or contact
  - Process without `email.yaml`
  - Draft them, the best role and its own email in a list, and other fitting roles
  - the re-contact rule on approve and on drafting (skipped with no LLM call, then drafted after reopen)
  - editing, resume swap with and without edits, regenerate with a hint, drafting another role, reject/reopen, and LLM failure (502, post stays pending)
- `npm run typecheck`, `npm run build`: pass.
- Owner's real files (scratch DB, no LLM): `email.yaml` ok; all Contact fields found. A preview render matches the pasted format. The text sent to the LLM has no name, email or phone.
- The owner's running `npm run dev` reloaded and migrated `data/hireloop.db` to **v5** (adds `drafts` and `contacts` only). `GET /api/drafts` reports 22 matched posts waiting for drafts. Screenshot of the Drafts page checked.

### Owner steps
1. Add your other resumes to `profile/email.yaml`: Drive link with "Anyone with the link → Viewer", `match` words, and `relevant_experience` in quotes.
2. Drafts page → **Draft 22 matched posts** (22 LLM calls; the free tiers handle this, paced by the rate limiter).
3. Review each one: fix the greeting if needed, check the warnings, then Approve or Reject. Nothing is sent.

### Open
- ~~(Q9) A "note to paste" for Apply-manually posts.~~ Built in 013 (on click).
- `resume.pdf` is still required for the profile to count as "ready" (Phase 1 rule), but it's no longer attached. It could become optional in 013.
