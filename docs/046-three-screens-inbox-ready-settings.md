# 046 — Three screens: Inbox → Ready → Settings, and a side panel for Today / Stats / Guide

Fourth PR of the 042 plan (the owner moved it before `find-companies`, which becomes 047, on 2026-12-11). Branch `HL-24` (on `HL-23`).

## Owner decisions (2026-12-11)
- UI before `find-companies` (now 047).
- Processing stays **manual** (a Process button in the Inbox).
- The old Posts and Drafts pages are **removed**. Rejected / Filtered out / Flagged / Errors live behind **History**.
- Today / Stats / Guide go into a **right-side drawer**, closed by default.
- **One PR** for all of it.

## Goal
Fewer screens and almost no tabs. You only ever do three things: approve jobs (Inbox), check and send what's prepared
(Ready), and change settings (Settings).

## Scope

### In

**Side menu:** Inbox (count: jobs to approve) · Ready (count: emails to review) · Settings · an **Overview** button that
opens the drawer. Below it, the sending note as today.

**Inbox** (`#/inbox`, the start page; replaces Posts' 15 tabs)
- Header: **Fetch jobs** and **Process N new posts** (plus Re-apply rules), with progress as today.
- All / Japan / India switch and a search box. Nothing else on top.
- One list: every job you can still approve, best score first (the existing `to_approve` view: matched, phone,
  contract and Apply-manually jobs, undecided).
- Each row shows the job and a **type badge** instead of a tab: ✉ Email · 📞 Phone · Contract · Apply yourself.
- Row buttons **Approve** / **Reject** (were Accept / Reject). A row opens into the full card as today.
- At the bottom: **History · N rejected · N filtered out · N flagged · N errors** → the same list for one of those,
  with the reason on each row, Undo / Re-extract / the event log, and ← Inbox.

**Ready** (`#/ready`; replaces Drafts' 9 tabs and Posts' Accepted / Mobile / Emailed / Applied tabs)
- Three segments: **To review · Queued · Sent**, with counts.
- **To review**
  - Emails to review: the two-pane review as today (edit, resume, Approve, Reject, Regenerate, other roles,
    keyboard J/K/A/R). "Needs details" and follow-ups are badges, not tabs.
  - "N approved jobs waiting for a draft → Draft them" when Claude hasn't drafted some yet.
  - **Apply yourself / Call**: approved jobs with no email to send (Apply-manually and phone-only), each with its
    note, apply link or phone number, resume PDF and **Mark done**.
- **Queued**: approved, sending and failed emails (Failed is a badge with Retry), with the sending panel
  (dry run / live, window, Pause, test email) on top.
- **Sent**: sent, test-sent and skipped emails (Replied / Interview as badges, **Check replies** on top), plus the
  jobs you applied to or called yourself.
- Rejected emails aren't listed here: rejecting an email rejects its job, which is in Inbox → History.

**Settings** (`#/settings`; replaces Setup)
- Five sections, one open at a time: **Profile** (status, profile.md, resume.yaml) · **What jobs I want**
  (preferences form) · **Sources** (job boards, Google Jobs, fetch time) · **Email** (template + resumes,
  email.yaml) · **System** (server, keys, Claude, Gmail status; Run setup wizard).
- The first-run wizard stays at `#/welcome`.

**Drawer** (opens from Overview; closes with Esc, × or a click outside; a Today / Stats / Guide switch on top)
- **Today**: what needs you (counts that link to Inbox / Ready), the send window, recent activity.
- **Stats**: the range switch, tiles and the post-to-interview funnel; the full tables stay below them.
- **Guide**: the end-to-end steps with their ticks, links updated to the new screens.

**Server** (no schema change, no new statuses)
- `GET /api/posts` views: `ready_manual` (approved, no email to send, not done yet) and `done_manual` (marked
  done: applied or called), `history_error` (status `error`).
- `GET /api/drafts?status=review|queue|done` groups (To review / Queued / Sent) with their counts.
- Mark done works for phone-only jobs too (**Mark called**, the same marker as Mark applied).
- Approving a job again whose email you rejected reopens that email in To review (rejected emails have no list of their own now).
- Messages that name old pages ("on Drafts", "📱 Mobile"…) now name Inbox / Ready.

**Old links** `#/posts`, `#/drafts`, `#/setup`, `#/today`, `#/stats`, `#/guide` still open the right new place.

### Out
- Automatic processing (owner: manual).
- Any change to what the pipeline does: same statuses, decisions, drafts, queue and sending.

## Design notes
- Reuse, don't rewrite: the row, card, decision, note, draft editor, read-only draft, replies and send panels move
  as they are into the new pages; only the page shells, tab lists and labels change.
- `PostsPage.tsx` → `InboxPage.tsx` (+ `PostParts.tsx` for the row/card pieces Ready also uses);
  `DraftsPage.tsx` → `ReadyPage.tsx`; new `SettingsPage.tsx`, `Drawer.tsx`, `TodayPanel.tsx`.
  `TodayPage.tsx` is removed; `StatsPage` / `GuidePage` render inside the drawer.

## Files touched
`client/src/App.tsx`, `client/src/components/*` (new Inbox / Ready / Settings / Drawer / TodayPanel / PostParts;
removed Posts / Drafts / Today pages; Sidebar, Stats, Guide, Wizard, ProcessBar, SourcesCard, PreferencesForm text),
`client/src/lib/api.ts`, `client/src/styles.css`, `server/src/routes/{posts.ts,drafts.ts}`, `server/src/prepare/notes.ts`,
tests, `README.md`, `TESTING.md`, `PLAN.md`.

## How to test
- `npm test` (server: the new views and draft groups), typecheck, client build.
- In the browser: Inbox → Approve one email job and one Apply-yourself job → Ready → To review shows both →
  approve the email (dry run) → Queued → Sent; Mark done on the other → Sent. Reject one in Inbox → History →
  Undo. Settings: each section opens and saves. Overview drawer: Today, Stats, Guide. Old `#/posts` link → Inbox.

## Status
Built on `HL-24` (2026-12-11).

**What was built**
- Server:
  - `GET /api/posts` views `ready_manual` and `done_manual`.
  - `GET /api/drafts?status=review|queue|done` with `counts.review|queue|done`.
  - Approving a job whose email was rejected reopens that email (no new Claude run).
  - API notes now name Inbox / Ready.
  - No schema change. History → Errors uses the existing `error` status.
- Client:
  - `PostsPage.tsx` → `PostParts.tsx`: the row, card and decision pieces, now exported. Labels changed: Accept → Approve, "Apply manually" → "Apply yourself", Matched → "✉ Email". **Mark called** was added for phone-only jobs.
  - New `InboxPage.tsx`, holding the Inbox and History.
  - `DraftsPage.tsx` → `ReadyPage.tsx` with three segments. It has badges for Needs details, Failed, Sending, Test sent, Skipped, Follow-up and Replied/outcome, plus the Apply yourself / Call and Applied / called lists.
  - New `SettingsPage.tsx`: an accordion where the open section is remembered.
  - `TodayPage.tsx` → `TodayPanel.tsx`, plus a new `Drawer.tsx`. StatsPage lost its page header, and GuidePage uses an h2 and new links.
  - `Sidebar.tsx`, `App.tsx` (old hash links redirect), `Wizard.tsx`, `PreferencesForm.tsx` and `SourcesCard.tsx` text; `styles.css` (segments, drawer, accordion).
- `README.md` and `TESTING.md` (new 046 checklist) now use the new screen names.

**Tests**
- Server: 213 pass. New tests cover:
  - the Ready segments;
  - `ready_manual` / `done_manual` with Mark done and Undo;
  - re-approving a job after its email was rejected.
- Client: typecheck and build are clean. There is no lint script.
- Not yet clicked through in a browser: the owner runs the TESTING.md 046 checklist.

**Differences from the plan**
- The Overview button sits in the side menu rather than a top bar.
- The drawer shows one section at a time (Today / Stats / Guide switch) instead of one long scroll, because Stats and Guide are long.

**Follow-up (owner: "I can't find which posts are latest or which to apply now")**
- Inbox has two tabs over the same jobs, both with Approve / Reject. **New** lists them newest first, grouped Today / Yesterday / date. **Matched** lists them best match first. The last choice is remembered.
- Rows found in the last 24 hours (and not decided yet) show **New ·** next to the posted age.
- Fetch jobs and Process share one bar on top, and the explanation line is gone.
- Server: `status=to_approve&sort=recent` sorts by capture time; the default is still best score. New test; 214 pass.

**Follow-up 2 (owner: "the previous UI is better; show new posts and the matched ones, with a filter for emails, phones, apply manually")**
- The Inbox has two big tabs with counts: **New posts → Matched**.
  - **New posts** lists the captured posts waiting for Process, with Process / Re-apply / Fetch jobs on top.
  - **Matched** lists the jobs you can accept.
- Matched has filter chips with counts: **All · ✉ Has email · 📞 Has phone · 🔗 Apply manually**. It also has a sort, **Newest first** (with day headers) or **Best match first**.
- The tab, filter and sort are remembered.
- The job button is **Accept** again, as in the old UI; **Approve** stays for emails in Ready. The badge says "Apply manually" again.
- Server: `GET /api/posts?has=email|phone|apply` and `has_counts`. New test; 215 pass.
- This replaces follow-up 1's New / Matched order switch.

**Open questions**
- Old `#/today`, `#/stats` and `#/guide` bookmarks open the drawer over the Inbox.
- Skipped drafts are listed under Sent, with a badge.
