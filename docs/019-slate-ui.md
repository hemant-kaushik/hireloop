# 019 — Slate UI: new look and a friendlier layout

## Goal
Make the app easier and nicer to use every day. The owner picked the **Slate** direction from the UI redesign mock-up (2026-11-16): calm, light, a blue accent. Apply it to the whole client in one change, with the layout improvements from that mock-up.

## Owner decisions (2026-11-16)
- **Slate theme** for the whole app (light: background `#F5F6F8`, surface white, ink `#111827`, accent `#2F5BEA`). Implement it everywhere in one go.

## Scope
**In**

*Look*
- **Theme tokens:** Slate, light only. The automatic dark mode goes away, because the owner chose a light theme.
  - Soft tinted pills replace the outlined badges, and cards get 16 px corners.
  - Primary buttons are at least 44 px tall.
  - All text pairs pass 4.5:1.
  - Chart colors stay the validated dataviz slots (light values).
- **Fonts:** Inter (body) and Space Grotesk (headings), **bundled locally** with `@fontsource` so the app makes no request to Google Fonts. It's still local-first.
- **Job blocks** lose the colored left border; a tinted background marks them instead.

*Layout*
- **App shell:** a **side menu** (Today, Posts, Drafts, Stats, Setup) with icons and live counts (new posts, drafts to review), plus a dry-run notice. On phones it stacks above the content. The old top bar goes.
- **Today** becomes the home page (`#/today`, and the default):
  - a greeting and the send-window status, with a **Process N new posts** button
  - four action cards: drafts to review, replies (last 7 days), new posts, queued emails
  - **This week, from post to interview**: the 7-day funnel
  - **Up next to review**: the 4 best drafts
  - **Recent activity**: replies, sends, follow-ups, bounces, failures, pauses, in plain words
- **Drafts:** a **two-pane review**. The list of the current tab is on the left; the selected draft opens on the right with all its existing actions.
  - Keyboard: **J/K** next/previous, **A** approve, **R** reject. They're ignored while typing in a field.
  - The sending panel, the replies check and the tabs stay above the panes.
- **Posts:** **compact rows** (author, post title/snippet, how old it is, decision and reason, score, email status). Click a row to expand it into the full card, with every existing action (role table, re-extract, Wrong?, notes, log). Tabs and search stay.
- **Stats, Setup, Wizard:** restyled through the shared tokens and classes; their content is unchanged.

*Server*
- `GET /api/today`: one call for the Today page and the side-menu counts.
  - Counts: new posts, drafts to review, queued, replies in the last 7 days, matched posts waiting for a draft.
  - The 7-day funnel (reuses `buildStats`).
  - The top 4 drafts to review.
  - The last 8 meaningful events turned into short sentences.
  - The send status (dry run, window open or next opening).
  - Read-only.

**Out**
- Theme switching (one theme, Slate).
- New features: the layout and look change, behaviour doesn't.

## Files touched
- `client/package.json` (`@fontsource/inter`, `@fontsource/space-grotesk`)
- `client/src/main.tsx`, `client/src/styles.css`, `client/src/App.tsx`
- `client/src/components/{Sidebar,TodayPage,DraftsPage,PostsPage}.tsx`, `client/src/lib/api.ts`
- `server/src/routes/today.ts`, `server/src/app.ts`
- `server/test/today.test.ts`, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, `npm run typecheck`, `npm run build`.
2. Open the app: it lands on Today; the side menu shows counts.
3. Drafts: click a draft, then use J/K/A/R.
4. Posts: click a row to expand it.
5. Stats and Setup look consistent.

## Status
**Done.** Built as scoped.
- **Theme:** the Slate tokens in `styles.css` (light only; the old `prefers-color-scheme` dark block is gone). Shared classes (`card`, `btn`, `tab`, `badge`, `chip`, `score`, `job`, `reason`, `flag`, tables) were restyled in place, so Stats, Setup and the Wizard changed without code changes.
- **Fonts:** `@fontsource/inter` and `@fontsource/space-grotesk` are imported in `main.tsx`, bundled by Vite. `npm audit`: 0 vulnerabilities.
- **Shell:** `Sidebar.tsx`. One `GET /api/today` call every 10 s feeds the counts and the Today page.
- **Activity sentences:** only person-relevant events (replies, sends, failures, skips, follow-ups, outcomes, applied, pause/resume); LLM and filter noise is left out.
- **Drafts:**
  - The selection stays when the list reloads.
  - **A/R** click the editor's own Approve/Reject buttons, so unsaved edits are saved first.
  - Keys are ignored while typing or with Ctrl/Cmd/Alt.
- **Posts:** rows show the author, title (the job title or the first line), summary, age (amber when "Posted … ago" dropped it), decision with a short note, and score. Clicking a row expands the existing full card underneath.
- **Tests:** `npm test` **121/121** (new `today.test.ts`); `npm run typecheck` and `npm run build` pass.
- **Rendered check:** a temporary API + UI on scratch copies of the owner's DB and profile (stopped and deleted afterwards). Screenshots of Today, Drafts, Posts, and Today at phone width (the menu wraps and the cards stack).
  - Fixed after looking: long titles overlapping in the drafts list, "1 more matches" wording, and a stray "·" in the job line.
