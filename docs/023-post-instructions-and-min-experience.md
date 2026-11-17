# 023 — Read the post's instructions; minimum experience

## Goal
Drafts should follow what each post actually asks for, and the experience filter should drop posts that are meant for people with less experience than you.

## Owner request (2026-11-17)
1. Read the post properly before choosing the resume and writing the email:
   - **a) Good-to-have skills.** Example: a Full Stack (MERN) post that lists AI/LLM under "good to have". Take this into account when choosing the resume and writing the email.
   - **b) How to apply.** When the post says how to apply or what format the email should have (for example a subject line), the draft follows that format.
   - **c) Details asked for.** When the post says "please include these details", the draft includes them. If a value isn't known, the draft goes to a separate tab so the owner can fill it in by hand.
2. With `accept_exp_range: [2, 4]`, posts asking for "1+ yrs" or "0–2 yrs" must not show up. Today a post is kept when its range only *overlaps* yours.

## Scope
**In**

*Extraction (the same single LLM call; the post text is still masked)*
- New per-role field `nice_to_have[]`: technologies the post lists as good to have, preferred, a plus or a bonus. `tech_stack` keeps only the required ones.
- New post-level `apply` object:
  - `instructions`: how to apply, in short and in the post's own words (null if none)
  - `subject_format`: the exact subject the post asks for (null if none)
  - `details_requested[]`: the details the post asks applicants to include, as short labels in the post's order (for example "Current CTC", "Notice period")
- Stored in `jobs.apply_info` (migration v10). New rows get `extract_version = 3`. v2 rows still read fine, just without these fields (**Re-extract** on a post fills them in).

*Drafting (the same single LLM call per draft)*
- The draft prompt also gets:
  - the role's good-to-have skills
  - the post's instructions, subject format and requested details
  - the resume names with their match words
  - only the **labels** of the owner's own answers (new `details:` map in `email.yaml`); the values never go to the LLM
- The LLM also returns:
  - `resume`: the resume that fits the whole post (required stack first, then good to have; a resume that covers both wins)
  - `subject`: only when the post gives a subject format, filled from the profile
  - `details[]`: for each requested detail, either the label of one of the owner's answers, or a value written in the profile / post, or nothing; plus a flag when the template already states it
  - `post_notes[]`: instructions the app can't follow (for example "attach the resume as a PDF" or "apply on the form instead"). These are shown as warnings.
- The highlights mention the good-to-have skills the profile really has.
- The app checks everything:
  - the resume name must exist, otherwise the local pick is used (which now also counts good-to-have words at half weight)
  - the subject is one line of at most 200 characters
  - an owner answer is filled in by the app
  - an unknown detail becomes `[FILL IN]`
  - the claim check also covers detail values
- New placeholder `{{details}}`, rendered as `**Label:** value` lines. If the template doesn't use it, the block goes right after the `{{highlights}}` line.
- **Needs details tab:** a draft in To review whose subject or body still has `[FILL IN]` is listed under **Needs details** instead of To review. Approve is refused until every `[FILL IN]` is replaced. After you fill them in and Save, the draft moves back to To review.
- The draft card shows the post's instructions and the requested details. Emails in the instructions are shown unmasked to you.

*Experience rule*
- A role is kept only when the **minimum** experience it asks for is inside `accept_exp_range`: `accMin ≤ exp_min ≤ accMax`. When the minimum is missing it counts as 0 (for example "up to 3 yrs").
  - With `[2, 4]`: "1+" ✗, "0–2" ✗, "1–3" ✗, "2–5" ✓, "3+" ✓, "5+" ✗. If no experience is stated, the post is kept, as before.
- The reasons say why, for example "Asks for 1+ yrs: below your minimum of 2 yrs".
- Labels are updated in `preferences.example.yaml`, in the Setup form and in PLAN.md.

**Out**
- Attaching a PDF resume when a post asks for one (still a link; shown as a warning).
- Filling in Google Forms or other application links.
- Re-extracting existing posts automatically: use **Re-extract** on a post, then **Regenerate** its draft.

## Design notes
- Privacy stays the same: the extraction LLM sees only the masked post. The draft LLM sees the masked profile, the extracted facts, the post's instructions (masked) and the *labels* of your answers. CTC and similar values are filled in locally.
- `[FILL IN]` is a plain marker in the text, so the tab, the approve block and your own edits all use the same thing. There is no extra state to keep in sync.

## Files touched
- Server:
  - `pipeline/extract-prompt.ts`, `pipeline/job-row.ts`, `pipeline/process.ts`
  - `pipeline/draft-prompt.ts`, `pipeline/drafts.ts`, `pipeline/rules.ts`
  - `lib/email-settings.ts`, `db/migrations.ts`, `routes/drafts.ts`
- Client: `components/DraftsPage.tsx`, `components/PreferencesForm.tsx`, `lib/api.ts`
- Profile templates: `email.example.yaml`, `preferences.example.yaml`
- Tests, `PLAN.md`, this doc.

## How to test
- `npm test`:
  - experience rule cases
  - extraction schema with `nice_to_have` and `apply`
  - draft composition with details (an owner answer, a profile value, unknown → `[FILL IN]`), subject format and resume choice
  - Needs details tab and the approve block
- By hand:
  - Re-extract a post that has a "good to have" section or "share these details" and Regenerate its draft.
  - Then click **Re-apply rules** on Posts so the new experience rule applies to existing posts.

## Status
✅ Built (2026-11-17), on branch `HL-10`.

**What was built:** everything in Scope.
- Extraction: `nice_to_have` per role and the `apply` object. Stored in `jobs.apply_info` (migration v10). New rows get `extract_version` 3. The "Re-extract older posts" offer still targets only pre-010 rows (`PER_ROLE_VERSION = 2`), so posts from 010–022 are not re-run in bulk.
- Drafting:
  - the LLM picks the resume (falls back to `pickResume`, which now weighs required words ×2 and good-to-have words ×1)
  - the subject follows the post's format
  - the details block comes from `{{details}}` (auto-inserted after `{{highlights}}` when the template lacks it)
  - `[FILL IN]` for unknown details, plus "The post says: …" warnings
  - numbers the LLM wrote into details or the subject are checked against profile.md and the post
- Regenerate keeps a resume you picked by hand. Otherwise it takes the LLM's new pick.
- Drafts API and UI:
  - `needs_details` listing and count (To review excludes those drafts)
  - Approve refused while a `[FILL IN]` remains (server, and the button is disabled in the UI)
  - the card shows good-to-have chips and "How the post asks you to apply", with emails unmasked
- Experience: minimum years must be inside `accept_exp_range`.
- The owner's `profile/email.yaml` (gitignored) got a `details:` block, prefilled from the template (total experience, company, role, notice period), plus commented TODOs for CTC / expected CTC / location / relocation. It also got `{{details}}` in the Profile Summary. The owner's `preferences.yaml` comment was updated.

**Tests:**
- `npm test`: 137 pass, including the new `test/post-instructions.test.ts`:
  - experience cases
  - extraction schema and leniency
  - resume weighting
  - detail lines and the `{{details}}` slot
  - prompt content and privacy (saved values and emails never reach the LLM)
  - end to end: AI resume + post subject + details + Needs details + approve block, and regenerate keeping a hand-picked resume
- `npm run typecheck` and the client build are clean.
- `npm run replay` (read-only) on the owner's DB: the new experience rule would move 3 posts (two "0–2 yrs", one "1+ yrs") from Phone to Filtered out after **Re-apply rules**.

**Follow-up (same day): invented names.**
- **What happened:** on a real draft, Gemini Flash-Lite wrote "I'm Shaurya Sharma, …" instead of copying `[MY_NAME]`. The name was in no post, job or profile file; the model made it up.
- **The check:** `fixInventedName` (in `draft-prompt.ts`) runs on intro + highlights in `compose`. If the name after "I'm" / "I am" / "My name is" isn't `[MY_NAME]` or your real name, every occurrence of it is replaced with `[MY_NAME]` (so your name goes in), and the card shows a warning.
- **What it leaves alone:** your own name or first name, and roles ("I'm Full Stack Developer, …", via a list of role words).
- **System prompt:** it now says the model doesn't know the name and must never write another one.
- **Tests:** 138 pass.

**Follow-up 2 (same day): a draft that didn't follow its post (Xebo.ai, post #77).**
- **Cause:** the post was extracted at 10:58 by the pre-023 code (`extract_version` 2, no `apply_info`, no `nice_to_have`). Regenerate re-ran only the drafting step, on that old extraction. The manual "Re-extract, then Regenerate" step wasn't obvious.
- **Fix 1: re-read old posts automatically.** `refreshForDraft` (in `process.ts`) re-extracts a post whose `extract_version` is below 3 (1 LLM call) before Regenerate, before Draft (another role) and in the "Draft N matched posts" run. If the post no longer gets an email (e.g. the new experience rule), the request fails with the reason and the unsent draft moves to Rejected. The card's Regenerate button says "Re-read the post + regenerate (2 LLM calls)" for such posts (`job.stale`).
- **Live check:** the new extraction prompt on post #77 with `gemini-3.5-flash-lite` returned:
  - `subject_format`: "Full Stack Developer – MERN"
  - `nice_to_have`: [AI, LLM, Microservices, SaaS, AWS, Azure]
  - The draft call used the subject and mentioned the AI/RAG work.
- **Fix 2: a fixed rule for the resume.** In two live runs the LLM picked "Full stack AI" once and "Full stack" once. `pickCombinedResume` now decides first, in code:
  - a job with good-to-have skills gets the resume whose NAME covers the job title and whose name or `match` words cover the most good-to-have skills
  - AI-family terms (LLM, RAG, GenAI…) also count as "AI"
  - otherwise the LLM's pick, then `pickResume`
  - On the owner's email.yaml: Xebo → "Full stack AI"; no good to have → "Full stack"; Backend + LLM → "Backend + AI".
  - `parts.resume` now stores the app's pick, so a hand pick is still recognised.
- **Fix 3: noise notes.** Post notes that only repeat "send your resume to …" or the subject are no longer shown as warnings.
- **Fix 4: good-to-have skills must appear in the email.** In a live regenerate, the highlights skipped the AI work because the prompt only said "if".
  - `niceInProfile` (plain code) now lists the good-to-have skills profile.md really has. "AI/LLM" counts when the profile has LLM, RAG…
  - When the list isn't empty, the prompt requires one sentence on them.
  - The card warns when the email still doesn't mention any.
- **Live result on draft #2** (regenerated through the running API; it had no hand edits):
  - resume "Full stack AI"
  - subject "Full Stack Developer – MERN"
  - the highlights mention the two production RAG assistants
  - no warnings
- **Tests:** 141 pass.

**Not verified:** a full live end-to-end run on many real posts. The prompts were tested only with a fake LLM.

**Open questions:**
- Should a post that asks for "up to N yrs" without a minimum count as minimum 0 (dropped now), or as "not stated"?
- Should good-to-have skills also add to the match score? They don't today.
