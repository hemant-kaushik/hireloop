# 031 — Jobs to approve: one list, bulk approve, "fits you / friend / both"

Phase 1 of the 029 plan, after 030 (profiles). Branch `HL-13`.

## Goal
Approve many jobs at once from one list, and see at a glance whether each job also suits the other profile, so a
job that fits both of you can be approved for both with one click.

## Scope

### In
- **To approve** view on Posts: every job you can still approve (matched + 📞 phone + contract, not decided, no email
  sent yet), from every source, best score first. It overlaps the Matched / Phone / Contract tabs on purpose, so its
  count is returned separately (`views.to_approve`) and the tab counts still add up to All.
- **Bulk Approve / Reject**: a checkbox on each undecided row in To approve, Matched, Phone and Contract; "Select all
  on this page"; Approve N / Reject N.
  - Each post is checked exactly like a single Accept / Reject (025); the ones that can't take it are skipped
    with the same reason.
  - Approve doesn't wait for the drafts: a background "drafts only" run (the existing "Draft accepted posts")
    writes them, and the result says so.
- **Also approve for <other profile>**: the same jobs are accepted in the other person's profile too, found by
  the post's key. That happens only where the job fits them (their own rules) and they haven't decided yet: it never
  overrides their decision, and **rejections are never copied**. Their drafts are written by their own run, with
  their own profile.md and email.yaml.
- **Fit chips** on every row: the source (LinkedIn for now; job boards join in 032) and, per other profile,
  `✓ Avantika` (fits them, with their decision if any) or `✕ Avantika` (doesn't fit them; hover shows why).
- API: `POST /api/posts/decisions { ids, decision, also_for? }` (max 200 ids); `GET /api/posts` adds `others[]`
  per post and `views`.

### Out
- Approving from the other profile's side without switching (you switch profile to see their list).
- A Today-page count for To approve.

## Design
- `fitsElsewhere(urns)`: one `SELECT urn, status, decision … WHERE urn IN (…)` per other profile, run with
  `withProfile`. A capture has the same key in every profile (030 stores the same batch in each).
- "Fits" = status matched, phone, contract or no_email (Apply manually fits, it just has no email to send).
- Bulk decisions run in one transaction per profile, reuse 025's checks (`cannotDecide`) and effects
  (`applyDecision`: a rejection moves the post's unsent emails to Rejected), and log `post_accepted` /
  `post_rejected` with `why: "you (bulk)"` or `"<profile> (bulk, for both)"`.
- `also_for` with undo (`decision: null`) is refused: undoing someone else's decision isn't yours to do.

## Files touched
- `server/src/routes/posts.ts` (view, `others`, bulk route, shared decision helpers)
- `server/test/profiles.test.ts` (2 tests)
- `client/src/lib/api.ts`, `client/src/components/PostsPage.tsx`, `client/src/styles.css`
- `README.md`, `PLAN.md`, `docs/029-…`

## How to test
- `npm test`: To approve lists only undecided fitting jobs, best score first, with `others`; bulk decisions skip
  what can't take them, never override the other profile's decision, refuse unknown profiles and undo-for-others,
  and To approve's count stays out of the All sum (existing 025 invariant test).
- Manual: two profiles, capture a few posts, Process in both, Posts → To approve → tick → "Also approve for …" →
  Approve; switch profile and check Accepted / Drafts there.

## Status
Built (2026-11-27).
- `npm test` → 173 pass (2 new). Server and client typecheck; client builds.
- One fix while testing: To approve's count first went into `counts` and broke the "tabs add up to All" rule
  (025's test caught it); it's in `views` now.
- The doc was written after the code this time, not before as CLAUDE.md asks.
- Not checked yet: the page by eye with `npm run dev`.
