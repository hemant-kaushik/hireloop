# 025 — Accept / Reject posts, Contract tab, minimum score, full post on drafts, wider table

## Goal
You decide which matched posts get an email: nothing is drafted until you **Accept** a post. Contract jobs and low-score posts stop cluttering Matched, and a post you've finished with (emailed, or rejected) leaves Matched.

## Owner request (2026-11-18)
1. Posts with a score below 75 go to Filtered out, not Matched.
2. Posts that say "contract" (or something like it) go to a new **Contract** tab.
3. On Drafts, a way to see the whole post.
4. When a post's email is sent or rejected, the post moves from Matched to a different tab.
5. **Accept** / **Reject** buttons on posts. Only accepted posts move to Drafts and get an email drafted.
6. A better Posts table: wider, easier to read.

## Scope
**In**

*1. Minimum score*
- New optional preference `min_score` (0–100, default 0 = off). The owner's file gets `75`.
- A role that fits every rule but scores below `min_score` doesn't fit. The reason reads "Score 62: below your minimum score of 75".
- It's part of the rules, so **Re-apply rules** applies it to existing posts without LLM calls.
- Added to the Settings form and `preferences.example.yaml`.

*2. Contract*
- New post status `contract`. It's set by the rules when a post fits but its best role is a contract role:
  - the role's `employment_type` is `contract` or `freelance`, or its title says contract, or
  - the post text says contract basis / contractual / C2H / contract-to-hire / freelance / an "N months contract". "Smart contract" (blockchain) doesn't count.
- Contract wins over Phone / Matched / Apply manually.
- The check can be switched off with `disable_rules: [contract]`.
- A contract post with an email can still be accepted and emailed, like Matched.

*4 + 5. Accept / Reject (new `posts.decision` column, migration v11)*
- Rows in Matched, 📞 Phone and Contract get **Accept** and **Reject** buttons. Apply-manually rows get **Reject**.
- **Accept** sets the post's decision to `accepted` and drafts its email right away (1 LLM call, 2 for a post extracted before 023). If drafting fails (no LLM budget, email.yaml not ready), the post stays accepted and **Draft N accepted posts** on Drafts picks it up later.
- **Reject** sets the decision to `rejected`, and its unsent drafts move to Rejected on Drafts.
- **Undo** clears the decision. Each decision is logged to `events`.
- Drafting only happens for accepted posts: the Process run and **Draft N accepted posts** skip every other post. Drafting another role from the Drafts page counts as accepting.
- Rejecting a post's email on Drafts (and leaving no other live email for it) marks the post rejected. **Reopen** on that draft marks it accepted again.
- Posts tabs (views over status + decision + drafts):
  - **Matched**, **📞 Phone**, **Contract**: not decided yet.
  - **Accepted** (new): accepted, email not queued or sent yet (it's in Drafts).
  - **✉ Emailed** (024): its email is queued, sent or skipped as already contacted.
  - **Rejected** (new): you rejected the post or its email.
  - **Apply manually** / **✓ Applied**: as in 024, minus rejected posts.
- Migration: existing posts that already have an email draft get the decision `accepted`. If all their email drafts were rejected, they get `rejected`. That way nothing already drafted disappears.

*3. Full post on Drafts*
- The draft card gets **Show full post**, which expands the complete post text (no 1500-character cut).

*6. Posts table*
- The page uses the full width of the window: the 1100px cap is lifted for Posts.
- The columns are wider: post text gets more room, the decision column shows the buttons, and the text is a little larger.

**Out**
- Bulk Accept / Reject.
- Automatically accepting posts above some score.

## Files touched
- Server:
  - `db/migrations.ts`, `lib/profile.ts`, `pipeline/prefilter.ts` (rule id), `pipeline/rules.ts`, `pipeline/process.ts`
  - `pipeline/drafts.ts`, `routes/posts.ts`, `routes/drafts.ts`
- Client: `components/PostsPage.tsx`, `components/DraftsPage.tsx`, `components/PreferencesForm.tsx`, `lib/api.ts`, `styles.css`
- `profile/preferences.example.yaml`, tests, `PLAN.md`, `README.md`, this doc.

## How to test
- `npm test`:
  - the min-score rule and the contract rule
  - Process no longer drafts by itself
  - Accept drafts the post and moves it to Accepted
  - Reject moves it to Rejected and rejects its unsent draft
  - rejecting an email marks the post rejected
- By hand: Re-apply rules on Posts, then Accept a matched post and find its draft on Drafts.

## Status
✅ Built (2026-11-18), on branch `HL-11` (with 024, uncommitted).

**What was built:** everything in Scope.
- `min_score` is in `lib/profile.ts`, `settings-files.ts` (form save) and `rules.ts`. The owner's `preferences.yaml` (gitignored) has `min_score: 75`.
- `contract` status:
  - `isContract` in `rules.ts`: the employment type, the title, or contract phrases in the post
  - `contract` added to `RULE_IDS`, so it can be switched off
  - `EMAILABLE` / `EMAILABLE_SQL` include contract posts that have an email
- `posts.decision`, `decided_at` (migration v11):
  - `setDecision` in `drafts.ts` logs `post_accepted` / `post_rejected` / `post_undecided`
  - `DRAFTABLE_SQL` now requires `decision = 'accepted'`
  - `createDraft` marks the post accepted
  - `rejectDraft` marks it rejected when no other email of the post is alive
  - `reopenDraft` marks it accepted again
- `POST /api/posts/:id/decision`. The Posts tab views are `matched` / `phone` / `contract` / `accepted` / `emailed` / `rejected` / `no_email` / `applied`. Each post is in exactly one of them (the test checks the counts add up to All).
- UI:
  - Accept / Reject buttons in each row and in the expanded card, or "✓ Accepted / ✕ Rejected · Undo"
  - new tabs Contract, Accepted, Rejected
  - the row is now a focusable div (a button can't hold buttons)
  - the Posts page is full width, with wider post and decision columns
  - **Show full post** on draft cards (the API now sends the full text)
  - Today: "N matches to accept or reject"
  - copy updated on Drafts / Guide / Wizard

**Tests:**
- `npm test`: 150 pass, including the new `test/decisions.test.ts` (8 tests: min score, contract words, Process drafts nothing, Accept → draft + Accepted tab, contract accept, Reject / Undo, reject email ↔ post, Draft N accepted).
- Older tests now accept posts before drafting (`processAcceptDraft` in `test/helpers.ts`).
- Typecheck and the client build are clean.

**On the owner's DB:**
- Migration v11 ran on the running server. 30 posts that already had drafts became Accepted; 5 whose emails were all rejected became Rejected. Matched is now 0, Emailed 11.
- `npm run replay` (read-only) says **Re-apply rules** would move 42 posts:
  - 38 to Filtered out (score below 75: Java / .NET / Data Engineer posts, and so on)
  - 4 to Contract (all "Employment Type: Contract-to-Hire (C2H)")
- Re-apply also moves the unsent drafts of newly filtered posts to Rejected. So it's left for the owner to click.

**Open questions:**
- Should Accept on a phone-only post (no email) do anything besides mark it? Today it only moves to Accepted.
- Bulk Accept (for example, every post scoring 90+) isn't built.
