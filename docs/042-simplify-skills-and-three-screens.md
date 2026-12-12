# 042 — Simplify: clear modules, Claude skills instead of Gemini/Groq/SerpApi, three screens

## Owner request (2026-12-11)
- Split the code into clear parts: capture (extension), fetch, process pipeline, prepare, send.
- Turn the LLM steps into Claude Code skills that run on the owner's Claude Pro login (`claude -p`).
  Build the 4 core skills now; `find-referrals` and `reply-help` / `skill-gaps` come later.
- No skills for the extension sites (LinkedIn, Naukri, Indeed, Wellfound, Instahyre, TokyoDev).
- Remove Gemini / Groq wherever possible. Fetching: keep the job-board code, make only Google search a skill.

### Decisions (2026-12-11, after comparing options)
- **Keep SerpApi** for Google Jobs: it returns exact structured jobs from a job index in ~2 s; a Claude web-search
  skill would be slow, costly in Pro quota, less exact, and would have to drop the LinkedIn / Naukri / Indeed listings
  that make up most of Google Jobs. Claude's 4th skill becomes **`find-companies`** instead.
- **Split the models by task:** Gemini (Groq as its fallback) only for **screening** posts (high volume, simple,
  fast, keeps the owner's Pro quota free for coding). **Claude** for everything people read or that needs judgment:
  email drafts, Apply-manually notes, resume tailoring, company research. Ollama is removed.
- Extension: capture only while the owner scrolls (remove the auto search runner).
- UI: three screens **Inbox → Ready → Settings**, far fewer tabs, a simpler Setup, and a small panel for
  Today / Stats / Guide (kept, not removed).

This is an umbrella plan. It is built as 5 PRs (043–047), and each one gets its own doc as the rules require.
It replaces the numbering planned in 029: the Japanese resume, referrals and `/apply-help` etc. move to 048+.

## Goal
The same job loop, easier to follow in the code and in the UI:

```
capture (extension) ─┐
fetch (boards, Japan Dev, SerpApi) ─┴─► ingest ─► process: gate → Gemini screen → rules ─► INBOX
INBOX: you approve ─► prepare: /tailor-resume + /draft-email ─► READY: you review ─► send ─► replies
```

## Scope

### In
1. **Module split** (no behaviour change).
2. **Skills runner + 4 skills** (`screen-jobs` via Gemini, `tailor-resume`, `draft-email`, `find-companies` via
   Claude); Gemini / Groq used only for screening, Ollama removed.
3. **Extension: manual capture only.**
4. **UI: Inbox / Ready / Settings + side panel.**

### Out (later)
- Skills 5–6: `find-referrals`, `reply-help`, `skill-gaps`.
- Japanese resume (was 042 in 029).
- Any change to the extension's job-site capture (stays read-only, pages you open).

## Design

### 1. Module split (server)
```
server/src/
  capture/    ← POST /api/ingest: what the extension sends (dedupe, store)
  fetch/      ← Greenhouse, Lever, Ashby, Japan Dev, SerpApi (all code); schedule
  process/    ← keyword gate → screen (Gemini) → rules + score → Inbox   (today's pipeline/prefilter, extract, rules, process)
  prepare/    ← after Approve: /tailor-resume → PDF, /draft-email (and the Apply-manually note)
  send/       ← mailer, throttled sender, send window, replies + follow-ups
  skills/     ← runner.ts (claude -p), loader (reads .claude/skills/*/SKILL.md), JSON check, daily caps
  llm/        ← the Gemini → Groq gateway, used only by process/ for screening
  routes/     ← thin HTTP layer, one file per screen/resource
  lib/ db/    ← shared (profile, events, text, settings files)
```
One folder per part. The first PR moves files only (imports updated), and all tests must still pass. No `index.ts`
barrels: process/ and prepare/ import each other's helpers, and barrels over that cycle risk load-order bugs.

### 2. Skills
Skill files live in `.claude/skills/<name>/SKILL.md`, so the owner can also run them by hand in Claude Code
(`/screen-jobs`). The server reads the same file and passes it as the system prompt to `claude -p`, keeping the
038 safety flags (empty temp folder, no project settings, no MCP, no API key, your login).

| Skill | Input | Output (Zod-checked JSON) | Tools | Replaces |
|---|---|---|---|---|
| `screen-jobs` (**Gemini → Groq**) | up to 10 posts per call (emails/phones masked as today) | per post: is job, roles[], exp, location, stack, apply… | none | per-post extract calls |
| `tailor-resume` (Claude) | resume.yaml + one job | reorder / cut / reword choices (claim-checked as today) | none | prompt in prepare.ts + Gemini fallback |
| `draft-email` (Claude) | profile + one job (+ hint) | subject + body, or the Apply-manually note | none | Gemini/Groq draft + note |
| `find-companies` (Claude, ~weekly) | your roles, stack, countries | companies with a Greenhouse / Lever / Ashby board → **suggested** for the watchlist; you tick them | **WebSearch, WebFetch only** | new |

`screen-jobs` is a prompt file in the same folder, but the server sends it to Gemini, not Claude.

- `find-companies` reads untrusted pages, so it gets only the two web tools. The server checks each suggested
  board really exists (one call to the board's public API) before showing it. Nothing is added to the watchlist
  without your tick.
- Batching: `screen-jobs` takes 10 posts per call (`SCREEN_BATCH_SIZE`). A typical session (~35 posts after the
  gate) is 4 calls instead of 35.
- Limits in `server/.env`: `CLAUDE_CONCURRENCY` (1), `CLAUDE_DAILY_RUNS` (e.g. 40), `CLAUDE_TIMEOUT_MS`.
- **When Pro hits its limit, Claude work waits**: no fallback for drafts / resumes. The queue shows "Claude paused until 14:30" and continues
  by itself. Nothing is lost; the jobs just stay in Inbox / Ready for longer.

### Where Gemini / Groq can be removed, and where code stays
| Step | Today | After |
|---|---|---|
| Extract / classify posts | Gemini → Groq, 1 call per post | **stays Gemini → Groq**, batched 10 per call (`screen-jobs`) |
| Email draft, Apply-manually note | Gemini → Groq | **removed** → Claude `draft-email` |
| Resume tailoring fallback | Gemini → Groq | **removed** (Claude only, waits on limit) |
| Ollama provider | optional | **removed** |
| Google Jobs | SerpApi (250/month) | **stays** SerpApi |
| Finding new companies | — | **new**: Claude `find-companies` |
| Keyword gate, rules + score, dedupe, email/phone regex | code | **stays code**: free, instant, predictable; no LLM ever |
| Greenhouse / Lever / Ashby / Japan Dev / SerpApi | code | **stays code**: exact JSON, free, no Pro quota |
| Sending, replies, follow-ups, PDF | code | **stays code** |

Removed: the Ollama provider and its settings; the gateway's `draft`, `note` and `resume` tasks. Health / Stats show
Gemini/Groq for screening and "Claude runs today / limit / paused until" for the rest.

The only real downside: no fallback for Claude work while Pro is limited. Since every step already waits for your
approval anyway, a few hours' pause is acceptable.

### 3. Extension: manual capture only
Remove the 027 auto search runner: `extension/runner.js`, `extension/search-url.js`, the runner part of
`background.js` and the popup, `server/src/routes/search.ts`, `server/src/lib/search.ts`,
`client/src/components/SearchCard.tsx` and the `search:` block in preferences. The LinkedIn feed capture and
the job-site capture stay exactly as they are. CLAUDE.md is updated: no LinkedIn automation at all.

### 4. UI: three screens + a small panel
Side menu: **Inbox · Ready · Settings**. A collapsible **panel** (right side, opens from the header) holds compact
**Today** (counts, next send, Claude status), **Stats** (this week's funnel + the bar chart) and **Guide** (the
steps, short).

**Inbox** (replaces Posts' 15 tabs): one list of jobs waiting for you, best score first.
- Filters: **All / Japan / India** and a search box. Nothing else on top.
- What used to be tabs becomes **badges on the row**: 📞 phone, Contract, Apply manually, source, salary.
- Row actions: **Approve / Reject**. Approving sends it to Prepare.
- A **"History"** link at the bottom opens Rejected + Filtered out (with the reason), for when a good job is missing.
- Buttons in the header: **Fetch jobs** and **Process**.

**Ready** (replaces Drafts' 9 tabs): approved jobs with their tailored resume + email (or note / phone).
- Three segments: **To review · Queued · Sent** (Replied, Failed, Bounced show as badges on Sent rows;
  "Needs details" is a badge on To review).
- Each card: job summary, resume PDF preview link, editable subject/body, **Send / Edit / Regenerate / Reject**.
- Apply-manually jobs show the note + Apply link + **Mark applied**; phone jobs show the number + **Mark called**.

**Settings** (simpler Setup): one page, five collapsible sections, only one open at a time.
1. **Profile:** profile.md editor + resume.yaml.
2. **What jobs I want:** the preferences form (roles, experience, locations, countries, minimum score).
3. **Sources:** board watchlist, Google search queries, daily fetch time.
4. **Email:** template, Gmail status, sending window and daily cap.
5. **System:** server, Claude login and runs today, extension last seen.
The first-run wizard stays for new installs.

Server: add `GET /api/inbox` and `GET /api/ready` that map the existing statuses onto these groups, so the DB
statuses don't change (no migration of old rows needed).

## PRs (each with its own doc, branch HL-NN off master)
| Doc | PR | Status |
|---|---|---|
| 043 | Module split (move only, tests unchanged) | ✅ built |
| 044 | Extension: remove the auto search runner | ✅ built |
| 045 | Skill files + `screen-jobs` (Gemini, batched), `tailor-resume`, `draft-email` (Claude); Ollama and the Gemini draft/resume paths removed | ✅ built |
| 046 | UI: Inbox / Ready / Settings + side drawer, one PR (owner, 2026-12-11: UI before find-companies; processing stays manual; Posts and Drafts pages removed) | ✅ built |
| 047 | `find-companies` skill + suggestions in Settings → Sources | ✅ built |

(Swapped on 2026-12-11: the UI went first.) Later phases (Japanese resume, referrals, `reply-help`, `skill-gaps`)
are 048+.

## Files touched (overall)
`server/src/**` (moves, `skills/`, Ollama removed, gateway trimmed), `.claude/skills/*/SKILL.md` (new),
`server/.env.example`, `server/test/**`, `extension/{background.js,popup.*,manifest.json}`, removal of
`extension/{runner.js,search-url.js}`, `client/src/**` (new `InboxPage`, `ReadyPage`, `SettingsPage`, `SidePanel`;
Posts / Drafts / Today / Stats / Guide pages folded in), `PLAN.md`, `CLAUDE.md`, `README.md`, `TESTING.md`.

## How to test
- Every PR: `npm test`, typecheck, build.
- 045/047: the fake `claude` program from 038 covers good reply / bad JSON / timeout / usage limit; a batch of 10
  for screening with a fake Gemini; then one real run of each skill on dummy data.
- 044: load the unpacked extension, scroll LinkedIn, check posts still arrive; popup has no runner controls.
- 046: click through Inbox → Approve → Ready → Send (dry run) → Sent, and the panel.

## Status
Approved (2026-12-11) with the decisions above. 043 started on branch `HL-21`.

### Open questions
- `CLAUDE_DAILY_RUNS` default: 40 is a guess. Pro limits aren't published as numbers, so we tune it after a week.
- Daily scheduled fetch: kept as is (code only, no Pro quota). `find-companies` runs only when you press it.
