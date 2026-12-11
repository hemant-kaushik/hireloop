# 044 — Remove the auto search runner (capture only while you scroll)

Second PR of the 042 plan. Branch `HL-22` (stacked on `HL-21` / 043).

## Owner request (2026-12-11)
Extension: capture only while you scroll yourself.

## Goal
The extension never scrolls, opens or clicks anything on LinkedIn. It only reads the posts you scroll past, as
before 027. Job-site capture (Naukri, Indeed, Wellfound, Instahyre, TokyoDev) is unchanged.

## Scope

### In
- Extension: delete `runner.js` and `search-url.js`. Remove the runner code from `background.js` (start / stop,
  auto start, the badge during a run, the `hl:search:*` messages), the **Auto search** section of the popup, the
  runner selectors in `selectors.js` (halt pages, logged-in check, end of results), and the counter hook in
  `content.js`. Manifest 0.6.0, description says it never scrolls.
- Server: delete `routes/search.ts`, `lib/search.ts`, `test/search.test.ts`, and the `search:` block in
  `lib/profile.ts`. An old `search:` block in your preferences.yaml gets one warning ("removed in 044, you can
  delete it"), not an error.
- Client: delete `SearchCard.tsx` (Setup → Auto search), `searchApi` and its types, and the card's CSS.
- Docs: `CLAUDE.md` rule (no LinkedIn automation at all), `PLAN.md`, `README.md`, `TESTING.md`,
  `extension/README.md`, `profile/preferences.example.yaml`.

### Out
- Old `search_*` rows in `events` stay (history).
- Posts captured from a LinkedIn search page you open yourself are still stored with `source: "search"`.

## Files touched
`extension/{background.js,content.js,manifest.json,popup.html,popup.js,selectors.js,README.md}`, removed
`extension/{runner.js,search-url.js}`; `server/src/{app.ts,lib/profile.ts,lib/settings-files.ts}`, removed
`server/src/{routes/search.ts,lib/search.ts}`, `server/test/search.test.ts`; `client/src/{App.tsx,lib/api.ts,
styles.css}`, removed `client/src/components/SearchCard.tsx`; `CLAUDE.md`, `PLAN.md`, `README.md`, `TESTING.md`,
`profile/preferences.example.yaml`.

## How to test
- `npm test`, typecheck and build in `server/`; build in `client/`.
- Reload the extension (`chrome://extensions` → ↻), reload LinkedIn, scroll: posts arrive; the popup has no
  Auto search section and the badge only shows the queue.

## Status
Built (2026-12-11) on branch `HL-22`, not committed.

- Built as scoped. `npm test` → 205 pass, 0 fail (212 before, minus the 7 runner tests in the deleted
  `search.test.ts`). Server typecheck and build pass, the client build passes, and `node --check` passes on
  every changed extension script.
- Not yet checked in Chrome (needs you: reload the extension and scroll LinkedIn once).

### Open
- Your real `profile/preferences.yaml` still has a `search:` block. It's ignored with a warning on the Setup
  page; delete it when convenient (I didn't edit your private file).
- Saved run state in the extension's storage (`searchRun`, `searchLast`) is no longer read; it's harmless.
