# 027 — Auto search runner (searches, scrolls and captures for you)

## Goal
You start the server, open LinkedIn and log in. The extension then searches LinkedIn for each of your search strings, keeps only **Posts**, scrolls through the results like a person would, and captures the posts. The existing pipeline does the rest: filter, score, draft.

## Owner request (2026-11-19)
> "The extension will search the jobs, scroll automatically, extract them and send them to the server. My search strings are an array in preferences. For each search, add the Posts filter and scroll until about 150–200 posts are captured. Keep LinkedIn's policy and ban risk in mind."

Owner chose **Option B (fully automatic)** over A (the extension opens the searches and you scroll). They accept the account risk and asked for every reasonable step to look like normal use.

## Risk, stated plainly
- LinkedIn's User Agreement (8.2) bans bots and automated access. This feature breaks that rule whatever the limits. The limits lower the chance of being noticed. They do not make it allowed.
- The usual escalation is an "unusual activity" checkpoint or captcha, then a temporary restriction, and for repeat offenders a permanent ban.
- One gap can't be closed: scrolling done by a script fires no mouse-wheel or touch events. A site that checks for those can tell. Closing that gap needs tools like the debugger API or input injection, and this project won't use them (see Out).
- This change replaces the old rule "never auto-scroll". The extension still **never clicks**, connects, messages, likes or comments.

## Words used here
- **Query**: one search string from your `search.queries` list, for example `"hiring node developer"`.
- **Run**: one pass through the queue, started by you (or by auto-start). One run does up to `max_queries_per_run` queries, one after another.
- With 10 queries and a limit of 6 per run, run 1 does 6 of them and run 2 does the other 4 plus 2 from the start. The queue rotates, so every query gets its turn.

## Scope
**In**
- `preferences.yaml` → new `search:` block:
  ```yaml
  search:
    queries: ["hiring node developer", "backend developer hiring bangalore"]
    date_posted: past-week        # past-24h | past-week | past-month
    posts_per_query: 150          # stop a query here (hard max 200)
    max_minutes_per_query: 6      # stop a query after this long anyway
    max_queries_per_run: 6
    max_runs_per_day: 2
    min_hours_between_runs: 3
    active_hours: ["09:00", "22:00"]   # never runs outside these, in send.timezone
    auto_scroll: true             # false = open the searches but you scroll (Option A)
    auto_start: false             # true = start a run on its own once you're logged in
  ```
- **Search by URL, not by typing.** Each query opens
  `https://www.linkedin.com/search/results/content/?keywords=<query>&datePosted="<date_posted>"&sortBy="date_posted"`.
  `/content/` is LinkedIn's own **Posts** filter, so nothing is clicked. It's the same URL LinkedIn builds when you search by hand and pick Posts.
- **Human-like scrolling** (`extension/runner.js`):
  - waits 5–15 s after the page loads before the first scroll
  - each scroll goes down a random 250–900 px, with a smooth animation
  - waits a random 2–7 s between scrolls, skewed toward the shorter end (not a flat random, which is itself a pattern)
  - about 1 scroll in 8 is a 10–25 s "reading" pause
  - about 1 in 15 scrolls goes back up a little first
  - the order of the queries is shuffled on every run
- **When a query stops** (whichever comes first): `posts_per_query` new posts captured · `max_minutes_per_query` passed · 5 scrolls in a row with no new post (end of results) · a "Show more results" button appears (it's never clicked).
- **Between queries:** a random 60–180 s wait on the current page, then the next search URL.
- **Limits**, checked in the extension and on the server: `max_runs_per_day`, `min_hours_between_runs`, `active_hours`. Missing or bad values fall back to the defaults above. Hard ceilings: 10 queries per run, 3 runs per day, 200 posts per query.
- **Kill switches:**
  - you scroll, press a key or click on the page → the run **pauses**. The overlay offers Resume / Stop.
  - the tab is hidden or the window loses focus → pause. It resumes 10–30 s after you come back.
  - a checkpoint, captcha or login page → the run **halts at once**. Auto search then stays locked until you unlock it, which is possible only 24 h after the warning. These pages are detected by URL path and page structure, never by body text (a post can say "unusual activity" too).
- **No overlay on LinkedIn's page** (changed while building): anything injected into the page is something LinkedIn can find. Progress shows on the extension badge (`2/6`, or `II` while paused) and in the popup.
- **Popup:** the current search, posts captured / target, minutes used, Pause/Resume, Stop. With no run going: Start run, runs used today, the reason a run can't start and the next allowed time, the last run's result, Unlock.
- **Server:** `GET /api/search/plan` returns the next queries and limits, or why a run can't start now. `POST /api/search/event` records progress. Events logged: `search_run_started`, `search_query_done` (query, captured, minutes, stop reason), `search_run_done`, `search_paused`, `search_halted` (reason).
- Capture is unchanged. The posts go through `content.js` → `/api/ingest` as `source: "search"`, with the same dedupe.
- Settings page: an editor for the `search:` block (the list of queries plus the limits).

**Out (not doing)**
- Any click: no "…more", no "Show more results", no filters, no profiles.
- Logging in for you or storing your LinkedIn password. You always log in yourself.
- Hiding from detection through technical tricks: browser fingerprint spoofing, hiding the extension from LinkedIn, faking wheel or touch events through the debugger API, headless browsers, proxies, more than one account. These are evasion tools, not normal use, and getting caught with them is the surest way to a permanent ban.
- Runs at night or while you're away from the laptop with the screen locked.

## Design
```
popup "Start" / auto_start
  → background.js: GET /api/search/plan  (limits OK? which queries?)
  → background.js: tab → search URL for query 1
  → runner.js (content script): wait → scroll loop → stop condition
        content.js keeps capturing as today; runner counts new keys for this query
  → runner.js → background.js: query done (captured, reason) → POST /api/search/event
  → wait 60–180 s → next query … → run done
  any kill switch → pause / halt → POST /api/search/event
```
- `runner.js` gets its count from the capture code already in `content.js`: a small event fires when a post is sent.
- Run state lives in `chrome.storage.local`, so a page reload in the middle of a query picks up where it left off.
- Checkpoint and end-of-results detection selectors go in `extension/selectors.js`, following the project rule.

## Files touched
- `extension/`: `manifest.json` (add `runner.js`, change the description), `background.js`, `content.js` (capture event), `runner.js` (new), `selectors.js`, `popup.html`, `popup.js`, `README.md`
- `server/src/`: preferences loader (`search:` block with defaults), `routes/search.ts` (new), events
- `client/src/`: Settings → Search section
- `profile/preferences.example.yaml`, `PLAN.md`, `CLAUDE.md`, `README.md`, this doc
- tests: plan limits (runs per day, gap, active hours, queue rotation), preferences defaults and ceilings

## How to test
- `npm test`: `/api/search/plan` refuses outside active hours, after `max_runs_per_day` runs, and within `min_hours_between_runs`. The queue rotates across runs. Bad values fall back to the defaults.
- By hand, with 2 short queries and `posts_per_query: 20`:
  - Start → each search opens on Posts and scrolls with uneven timing
  - each query stops at 20, then the next one opens after the wait
  - scrolling the page yourself pauses the run
  - switching to another tab pauses the run
  - Stats/Events show the run
- Halt check: open `linkedin.com/checkpoint/...` during a run → it halts and locks for 24 h.

## Status
✅ Built (2026-11-19), on branch `HL-12`.

**Server**
- `lib/profile.ts`: `search:` block → `searchPrefs()`. A bad value never makes preferences invalid: it falls back to the default with a warning. Hard ceilings: 200 posts and 10 min per search, 10 searches per run, 3 runs a day, at least 1 h between runs. Queries are trimmed and deduplicated. New `loadPreferences()`.
- `lib/search.ts`: every bit of state is in `events` (no migration):
  - `searchStatus()` checks, in order: no queries, halt lock, runs today, gap since the last run, active hours. It returns the reason and the next allowed time.
  - `startRun()` picks the next N queries (rotating, then shuffled) and logs `search_run_started` with the cursor.
  - `recordRunEvent()` logs `search_query_done`, `search_run_done`, `search_paused` and `search_halted`. Unknown runs get 404, and fields are clipped.
  - `unlock()` is refused for 24 h after a halt.
- `routes/search.ts`: `GET /status`, `POST /start`, `POST /event`, `POST /unlock`, `PUT /settings`. The last one writes the `search:` block through the YAML Document API, so other keys and comments are kept and the save is checked and backed up.

**Extension (0.2.0)**
- `search-url.js`: `/search/results/content/?keywords=…&datePosted="past-week"&sortBy="date_posted"`.
- `runner.js`:
  - waits 5–15 s first
  - eased scroll steps of 250–900 px over 0.45–1.1 s
  - skewed 2–7 s gaps, a 10–25 s pause about 1 in 8, a glance back up about 1 in 15
  - stops a search at the target, the time limit, "Show more results" in view, "No results found", or 6 scrolls with no new post
  - waits 60–180 s, then opens the next search by URL
  - only un-paused, in-focus time counts toward the minutes
  - pauses on your wheel, touch, key or mouse-down events, and waits while the tab is hidden or out of focus (plus 10–30 s after you come back)
  - halts on halt paths or elements
  - if you navigate away mid-run, it pauses; Resume takes you back to the search
- `content.js` exposes its counters (`__hlStats`); the runner counts a search's posts from them. Capture itself is unchanged.
- `background.js`:
  - start: checks the LinkedIn tab, `/start`, turns capture back on if it was paused, then opens the first URL
  - stop
  - stops the run if its tab is closed
  - auto start: at most one check per 10 min, and only with `auto_start: true` and every limit OK
  - badge
  - a local copy of the halt lock, in case the halt report never reached the server
- `selectors.js`: halt paths and elements, logged-in hooks, end-of-results texts.

**Web app**
- Setup → **Auto search** card: searches (one per line), the limits, the two switches, a status or lock line with Unlock, and the last 5 runs with posts, minutes and stop reason per search.

**Tests**
- 159 server tests pass, 7 of them new in `test/search.test.ts`:
  - defaults, fallbacks and ceilings
  - rotation
  - gap and daily cap
  - active hours
  - no queries
  - the API flow including halt → 24 h lock → unlock
  - settings save
- Server and client typecheck clean; the client build is clean.
- `node --check` passes on every extension file. The URL builder and halt paths were checked in Node.

**Not tested yet (needs you, on live LinkedIn)**
- The runner has only been checked for syntax; it hasn't run on a real LinkedIn page. Do the hand test above with 2 searches and `posts_per_query: 20` first.
- Whether the search page scrolls the window or an inner box: `scroller()` handles both, but it's untested on the live page.
- The "Show more results" text: it isn't in the saved search page, so for now the 6-scrolls-without-new-posts rule ends a search.

**Open questions**
- A halt report is lost if the server is down at that moment. The extension's local lock still blocks new runs.
- A page reload in the middle of a search counts the posts already captured twice in the per-search number. The server's dedupe is unaffected.

**Fix after the first live run (2026-11-19)**
- What happened: the run started at 12:22. No search finished in 6 minutes. Then a click paused it at 12:29 (`search_paused`, mousedown).
- Cause: the runner treated "page not focused" as "you're away". After Start, the popup holds the focus, and the search page doesn't get it back until you click it. That click counts as "you used the page", so it paused.
- Fixes:
  - only a hidden tab makes the runner wait; focus no longer matters
  - the scroll box is re-found before every step, starting from the posts and going up. LinkedIn's 2026 search page scrolls `<main id="workspace">`, not the window. If the box doesn't move, the window is scrolled instead.
  - a failing step is retried. After 3 failures in a row the run pauses with the error, instead of the loop dying silently.
  - the popup shows what the runner is doing now ("looking at the page", "scrolling", "reading pause", "waiting: the LinkedIn tab isn't in front", "waiting before the next search").
