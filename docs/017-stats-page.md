# 017 — Phase 4 (part 3 of 4): Stats page

## Goal
One page that answers "is this working?": how many posts become emails, how many emails get replies and interviews, which resume works best, and how much LLM quota is used. Everything is computed from the local DB; nothing is sent anywhere.

## Scope
**In**

*API: `GET /api/stats?days=7|30|90|0`* (0 = all time; default 30). Days are counted in the send window's time zone (Asia/Kolkata).
- **Funnel**, one cohort: posts **captured** in the range, followed through:
  captured → passed the free pre-filter → job posts → fit your rules → has an email → email drafted → sent → replied → interview.
  Duplicates are left out. Posts still waiting (`new`) are shown on the side.
- **Tiles:**
  - emails sent in the range, reply rate (replied / sent), interviews, bounces
  - follow-ups sent, and replies that came after a follow-up
  - Apply-manually: notes written, marked applied
- **Per day** (the last 7/30/90 days; "All" shows the last 90):
  - posts captured
  - emails sent (first emails and follow-ups, stacked)
  - LLM calls by provider (stacked), plus failed calls
- **Per resume:** emails sent, replies, reply rate, interviews.
- **Why posts were dropped:** top reasons for posts in the range, grouped like `npm run replay` (shared `reasonCategory`).
- **LLM:** calls in the range by task (extract / draft / note), ok vs failed; today's usage vs `LLM_DAILY_BUDGET`.
- Only real sends count as "sent". Dry-run test sends are counted separately and never in the reply rate.

*UI: a new **Stats** tab*
- A range picker (7 / 30 / 90 days / All) in one row at the top.
- Tiles, then a funnel (horizontal bars with values), then three per-day bar charts.
- Every chart has a hover tooltip and a **Table** toggle.
- Then the resume and drop-reason tables.
- Charts are hand-written SVG (no chart library), following the dataviz method:
  - one hue for one-series charts
  - categorical slots 1–2 (blue, orange) for stacked series, validated with the dataviz validator against this app's light and dark card surfaces: all checks pass
  - 2px gaps, rounded data ends, a legend for 2+ series, recessive axes
- Empty states when there's no data yet.

**Out**
- Exporting, sharing, charts over a custom date range.
- Anything sent outside the laptop.

## Files touched
- `server/src/stats.ts`, `server/src/routes/stats.ts`, `server/src/app.ts`, `server/src/scripts/replay.ts` (export only)
- `client/src/components/{StatsPage,BarChart}.tsx`, `client/src/App.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`
- `server/test/stats.test.ts`, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`: seeded posts, drafts, replies and LLM calls → exact funnel, tiles, per-day buckets, per-resume rows, reasons; the range filter; test sends excluded.
2. Open **Stats**, switch ranges, hover the bars, open the tables.

## Status
**Done.** Built as scoped.
- **Funnel:** "reached at least" stages, so it never goes up even after a Re-apply. A post with an email draft counts as having been matched, so a post that was emailed and later dropped by the 7-day filter still counts through "sent".
- **What's counted where:**
  - Tiles count emails by **when they were sent**. The funnel counts posts by **when they were captured**.
  - Replies after a follow-up = first emails whose reply came after their follow-up was sent.
  - Per-day charts cover at most 90 days ("All" shows the last 90). Days are in the send window's time zone.
- `reasonCategory` moved to `server/src/lib/reasons.ts`, shared by replay and Stats.
- **Chart colors:** `--series-1/2/3` (dataviz reference slots blue / orange / aqua). Validated with the dataviz validator: slots 1–2 vs `#ffffff` (light) and `#16202a` (dark), all checks pass.
- **Tests:** `npm test` **112/112**; new `stats.test.ts` (4 tests) checks exact numbers on seeded rows. `npm run typecheck` and `npm run build` pass.
- **Rendered check:** a temporary API + UI on ports 3101/5174, using a scratch **copy** of the owner's DB with a few fake sends added, so the charts had data. Stopped and deleted afterwards. The page reads cleanly in dark mode.
  - The LLM chart includes `openai`: that's real call history from before 011.
  - Port 3001 was still used by OmniSync, so the owner's own HireLoop server wasn't involved.
