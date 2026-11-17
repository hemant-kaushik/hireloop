# 022 — Phone leads: a pipeline result of their own

## Goal
Posts that pass every filter and have an HR **phone number** are leads to call. They should land in their own **📞 Phone** tab, decided by the pipeline just like Matched and Apply manually, not by a view over other tabs (021 had it as a view).

## Owner request (2026-11-17)
After the pre-filter, the LLM and the rules, a fitting post goes to exactly one tab:

| Post has | Tab |
|---|---|
| email only | **Matched** (email draft) |
| phone only | **📞 Phone** |
| email + phone | **📞 Phone**, and an email draft is **still written** (owner: call *and* email) |
| neither | **Apply manually** (unchanged) |

- Phone-only posts that also have an apply link: Phone tab, and the apply link is shown on the card.

## Scope
**In**
- `rules.ts`:
  - `applyRules` takes `phones` (from `posts.phones`, post-level; the LLM never sees numbers).
  - A fitting post with a phone → status **`phone`**, with a match reason ("HR phone + email: call and email" / "HR phone, no email: call").
  - Otherwise it's matched / no_email as before.
- **Drafting:** "draftable" = `matched`, or `phone` when the best role has an email (`jobs.role_results[best_role].emails`). This applies to:
  - the pending list (Process / Draft run)
  - the Today "needs draft" count
  - `targetFor`
  - the approve / queue check
  - `retireDrafts` (a post moving to `phone` keeps its drafts)
- **Existing posts:** at startup, matched / no_email posts that have a phone are moved to `phone` once, with an event each (`phone_lead`).
- **Re-process / re-apply rules:** `phone` posts are included.
- **Stats funnel:** a phone post counts as "fit"; with an email, as "has an HR email".
- **Today:** a `phoneLeads` count.
- **Posts API:** `phone` is a normal status tab. The 021 `phone=1` / `withPhone` view is removed.
- **UI:**
  - Posts tab **📞 Phone** (best score first), with a badge style and the row decision ("Call HR" / "Call + email …").
  - The card shows the job, the apply link and tap-to-call numbers.
  - A phone post with an email shows its draft like Matched.
- `replay.ts` funnel/labels.

**Out**
- Call tracking ("called", outcome) — can come later.
- Apply-manually notes for phone posts (calls don't need a pasted note).

## Files touched
- Server:
  - `pipeline/rules.ts`, `pipeline/process.ts`, `pipeline/drafts.ts`
  - `routes/posts.ts`, `routes/today.ts`
  - `stats.ts`, `scripts/replay.ts`, `index.ts`
- Client: `components/PostsPage.tsx`, `lib/api.ts`, `styles.css`
- Tests, `PLAN.md`, `README.md`, this doc.

## How to test
- `npm test`:
  - rules routing (email only / phone only / both / neither)
  - a phone + email post gets a draft
  - a phone-only post gets none
  - the startup move
  - the Phone tab list

## Status
**Done.**
- **Rules:**
  - `applyRules` gets `phones`.
  - A fitting post: phone → `phone`, else email → `matched`, else `no_email`.
  - Match reasons: "HR phone + email: call and email" / "HR phone, no email: call".
- **Drafting:**
  - `EMAILABLE = [matched, phone]` and `DRAFTABLE_SQL` (phone only when the best role has an email) in `drafts.ts`.
  - Used by pending, Today `needsDraft`, `targetFor` (`purpose: "email" | "no_email"`) and the approve / queue check.
  - `setStatus` keeps drafts for matched / phone / error.
- **Startup:** `movePhoneLeads()` (called in `index.ts`) moves matched / no_email posts that have a phone to `phone`, logging a `phone_lead` event each.
- **Posts:**
  - `phone` is a real status tab, 📞 Phone, sorted by score. The 021 `phone=1` / `withPhone` view was removed.
  - Rows say "Call +91 … · email to review".
  - The card shows the job, the apply link, and tap-to-call numbers.
- **Elsewhere:**
  - The stats funnel counts phone posts as fit, and as "has an HR email" when they have one.
  - Today has a `phoneLeads` count.
  - `replay.ts` knows the new status.
- **Tests:** `npm test` **129/129**:
  - the routing cases in `rules-extract.test.ts`
  - in `drafts.test.ts`: the Phone tab and its email draft, a phone-only post with no draft (POST /api/drafts → 400), and the startup move (once, logged)
  - `npm run typecheck` and the client build pass.
- **Open:** call tracking (a "Called" tick and an outcome) isn't built. Phone posts can be marked with **Wrong?** only.
