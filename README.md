# HireLoop

Scroll LinkedIn as usual. HireLoop captures the posts on your screen, finds hiring posts that fit you, drafts an email for each, and sends the ones you approve from your Gmail. Runs locally and is free.

See [PLAN.md](PLAN.md) for the architecture and phases, and [docs/](docs/) for the log of every change.

**Status:** Phase 1 (setup, profile, capture) and Phase 2 (pre-filter, LLM gateway, per-role extract + filter + score, review UI, replay; docs 007–010) are built. Phase 3: email drafts, review page (012), Gmail sending and Apply-manually notes (013) are built. Post-age filter (015). Phase 4: reply tracking (014), follow-ups (016), stats (017), and settings in the browser + first-run wizard (018) are built. The UI uses the Slate theme with a Today home page (019).

## Requirements
- Node.js **22.13 or newer** (uses the built-in `node:sqlite`)
- Google Chrome

## Run
```bash
npm install
cp server/.env.example server/.env   # optional; defaults work
npm run dev
```
- UI: http://localhost:5173 (Posts and Setup views)
- API: http://localhost:3001/api/health

## Test it end to end (020)
Open **Guide** in the side menu. It walks through the real test (setup → Gmail → capture → Process → drafts → dry-run email → a real email to your own second address → reply → follow-up → Apply-manually note → go live), and ticks each step when it has really happened.

**Fresh start:** stop `npm run dev`, then `npm run db:reset`. The database moves to `data/backups/` (nothing is erased), and the next `npm run dev` creates an empty one. Profile files and `server/.env` are kept.

## Set up in the browser (018)
On first run, the UI opens a **setup wizard**: LLM keys → profile → preferences → email & resumes → Gmail. You can also open it any time from **Setup → Run setup wizard**.
- The **Setup** page lets you edit `profile.md` and `email.yaml` as text, and `preferences.yaml` as a form. Changes are checked as you type, and the last 10 versions are kept in `profile/.backups/`.
- API keys and the Gmail app password are **never typed in the browser**. They stay in `server/.env`; the wizard shows the lines to add and has free **Test** buttons.

## Two job seekers, one HireLoop (030)
- **Setup → Profiles → Add profile** creates `profile/<id>/` for a second person. The setup wizard then runs for that profile.
- Switch profiles at the top of the side menu. Each profile has its own files, database (`data/profiles/<id>.db`), filters, Accept / Reject, drafts, send limits and Gmail (`GMAIL_USER__<ID>` / `GMAIL_APP_PASSWORD__<ID>` in `server/.env`, never another profile's).
- The extension's captures go to **every** profile; each one filters them with its own preferences. With two profiles, the LLM extraction of a post is cached in `data/shared.db`, so the second profile pays no extra call. The LLM daily budget counts both.
- The auto search runner is one per browser: its limits come from the default profile, and each run searches every profile's queries.
- Scripts: `npm run replay -- --profile <id>` and `npm run db:reset -- --profile <id>`.
- Separate copies on separate laptops also work: a copy with only the default profile behaves exactly as before.
- **Posts → To approve** (031): every job you can still approve, best score first. Tick several and Approve / Reject them at once (emails are drafted in the background). Each row shows whether the job also fits the other profile; tick "Also approve for …" to accept it in their profile too (only where it fits them and they haven't decided; rejections are never copied).

## Job boards and Google Jobs (032)
- **Setup → Job sources**: company job boards as `board:slug` (Greenhouse, Lever, Ashby; public APIs, no key), and optional Google Jobs searches (needs `SERPAPI_KEY` in `server/.env`; free plan 250 searches a month, capped by `SERPAPI_MONTHLY_CAP`, default 200).
- **Posts → Fetch jobs now** (or a daily `sources.fetch_at`) reads them all; nothing is sent to an LLM until you press **Process**. A job's title must match one of your `roles` (or `sources.title_keywords`) to be kept.
- Jobs are stored for every profile and filtered like posts. The same job found in two sources is stored once, with links to both. Most have no HR email, so they land in **Apply manually** with the apply link.

## Naukri, Indeed, Wellfound, Instahyre (033)
- Reload the extension (`chrome://extensions` → HireLoop → ↻) once after updating. Then just browse: the extension reads the jobs on search lists and job pages you open on these sites (it never clicks, scrolls or applies).
- They appear on Posts with the site's badge and go through the same filters. A job read only from a list is "snippet only": open it once and its full description replaces the snippet.
- The same job on two sites (or a site and a job board) is stored once, with links to both.
- **Approve a snippet-only job and its full JD is read for you** (034): next time you're on that site, the extension opens it in a background tab, reads it and closes the tab (max 10 per visit, 30 per site per day, stops on a login / captcha page; switch in the popup). Accept now works on Apply-manually jobs too, and To approve lists them.

## Set up your profile (by hand)
```bash
cp profile/profile.example.md profile/profile.md            # then replace every <…> placeholder
cp profile/preferences.example.yaml profile/preferences.yaml  # then edit filters and limits
cp ~/path/to/your-resume.pdf profile/resume.pdf               # optional: emails link your Drive resumes (email.yaml)
cp profile/email.example.yaml profile/email.yaml              # resume Drive links + your email template (Phase 3)
```
The UI's **Setup** view shows what's missing and how to fix it. See [profile/README.md](profile/README.md). These files are gitignored.

## LLM keys (Phase 2)
Add free keys to `server/.env` (no quotes, no leading `#`), then check them:
```
GEMINI_API_KEY=...   # https://aistudio.google.com/apikey (free tier)
GROQ_API_KEY=...     # https://console.groq.com/keys (free tier, fallback)
```
```bash
npm run llm:check -w server             # lists the models your keys can use; sends no prompts
npm run llm:check -w server -- --call   # + one real test call per provider on a dummy post
```
Order and models: `LLM_ORDER` (default `gemini,groq,ollama`), `GEMINI_MODEL`, `GROQ_MODEL`, `OLLAMA_MODEL` in `server/.env` (see `.env.example`).
Speed (028): a run processes `LLM_CONCURRENCY` posts at once (default 4) and sends each call to whichever provider's rate-limit slot is free first, so Gemini and Groq work together. Set `GEMINI_RPM` / `GROQ_RPM` and the daily caps `GEMINI_RPD` / `GROQ_RPD` to your free-tier limits (on Groq the 8K tokens/min limit means `GROQ_RPM=3`). On free tiers that's ~17 LLM calls/min, about 12 min for 300 posts.
Processing is manual: click **Process** on the Posts page. Only post text is sent to the LLM, with emails (`[EMAIL1]`, `[EMAIL2]`…) and phone numbers masked.

## Post age (015)
`max_post_age_days: 7` in `preferences.yaml` keeps only posts LinkedIn labels as less than 7 days old ("6d" passes, "1w" doesn't; posts without a label pass). It's a free pre-filter on the server; **Re-apply rules** applies it to posts you already saved.

## Reviewing decisions
- Job-list posts are split into roles; a post is kept if any role fits, and its card shows a table of every role with its score or the reason it was dropped.
- **Re-extract** on a card re-runs that one post through the LLM (1 call). **Wrong?** flags a decision with a note.
- After editing `preferences.yaml`: preview with `npm run replay`, then click **Re-apply rules** (no LLM calls).
- `npm run replay` prints a read-only report from your local DB: funnel, why posts were dropped, LLM usage, your flags, and what Re-apply would change. It never writes to the DB, never calls an LLM, and sends nothing anywhere. `-- --all` lists every decision; `-- --json` for JSON.

## Email drafts (Phase 3)
- `profile/email.yaml` holds your resumes (Google Drive links, each with `match` words), your signature title, and the subject/body template with `{{placeholders}}`.
- **Nothing is drafted until you Accept the post** (Posts → Matched / 📞 Phone / Contract). Accept drafts it right away, for its best role, to that role's own email (1 LLM call). Reject moves it to **Rejected**. If drafting can't run then (no LLM budget, email.yaml not ready), **Draft N accepted posts** on Drafts does it later.
- The LLM writes only two parts of your template: `{{intro}}` and `{{highlights}}`. It sees `profile.md` without your Contact section and with your name replaced by `[MY_NAME]`, plus the job's extracted facts. It never sees the post, the author or any email address.
- The app fills in the greeting (the first name in the HR email address, else "Hi,"), the resume link and `stack` line, and the signature (name, title, phone).
- **Following the post (023).** The same LLM calls also read what the post asks for:
  - **Good-to-have skills.** For example, a MERN role with "good to have: LLM, RAG". These steer the resume choice and get a short mention in the highlights when your profile has them.
  - **How to apply.** When the post gives a subject format, the draft uses it. Instructions the email can't follow (attach a PDF, apply on a form) show as warnings on the card, along with the post's own instructions.
  - **Details asked for** ("share current CTC, expected CTC, notice period"). These are added as `**Label:** value` lines from the `details:` answers in `email.yaml`. Only the labels go to the LLM.
  - A detail with no answer reads `[FILL IN]`. That draft waits in **Drafts → Needs details** and can't be approved until you replace it.
  - Posts processed before 023: use **Re-extract** on the post, then **Regenerate** the draft.
- **Resume choice:** the LLM picks the resume that fits the whole post, with the required stack first and the good-to-have skills next. When it can't, the resume whose `match` words fit best is used. A resume you change by hand is kept when you Regenerate.
- Write `**text**` in the template for bold: emails are sent as formatted HTML with a plain-text copy. The LLM may bold 2–3 key phrases.
- **Posts → Matched / 📞 Phone / Contract** show only posts you haven't decided on. Accepted ones are under **Accepted** until their email is queued, sent or skipped (you already emailed that address recently): then they move to **✉ Emailed**. Posts you reject, or whose email you reject on Drafts, are under **Rejected**. Apply-manually posts you mark applied move to **✓ Applied**.
- **Contract** lists fitting contract / C2H / freelance jobs (`disable_rules: [contract]` puts them back in Matched). `min_score` in preferences.yaml sends fitting posts that score below it to Filtered out. Click **Re-apply rules** after changing either.
- On Drafts, **Show full post** shows the whole post next to its email.
- Accepting a 📞 Phone post that has no email puts it in **📱 Mobile**, your call list. **Filtered out** lists every dropped post (pre-filtered, blocked, not a job, or your rules), and each row says why.
- **Posts → 📞 Phone** lists posts that passed every filter and have an HR phone number (phone only, or phone + email: those still get an email draft). Email-only posts stay in Matched, with tap-to-call numbers on the post and its draft.
- Words or numbers in the draft that aren't in `profile.md` are flagged on the card.
- **Drafts** page:
  - Edit the To address, the resume, the subject and the body.
  - **Approve**, **Reject**, or **Regenerate** with an optional hint (1 LLM call).
  - For job lists, **Draft this role** for other fitting roles that use a different address.
- An address already approved or emailed within `send.recontact_after_days` is **skipped**, with no LLM call.
- Approved drafts join the send queue (below).

## Sending through Gmail (Phase 3)
1. Create an app password at https://myaccount.google.com/apppasswords (needs 2-step verification) and add it to `server/.env`:
   ```
   GMAIL_USER=you@gmail.com           # must be the Email in profile/profile.md
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```
   Restart `npm run dev`. The Setup page's Gmail line turns green; **Drafts → Send test email** checks the password.
2. **Dry run first** (`send.dry_run: true`, the default): approved emails go to **you** as `[DRY RUN → hr@…]` and land in **Test sent**. **Send for real** queues one for HR once `dry_run: false`.
3. **When emails go out:**
   - one at a time, only on `send.days` between `send.hours` (default Mon–Fri 09:30–18:30, Asia/Kolkata)
   - at most `daily_cap` a day, a random `gap_seconds` apart
   - never to an address emailed within `recontact_after_days`
4. **Pause** stops the queue; it stays paused after a restart. A wrong password or Gmail's daily limit pauses it automatically.
5. If the server stops mid-send, that draft becomes **Failed**: check your Gmail Sent folder before you click Retry.

**Replies (Phase 4):** Drafts → **Check now** reads your Gmail over IMAP: read-only, with the same app password, and only when you click.
- It looks at the Gmail thread of each email HireLoop sent, plus messages from those HR addresses.
- Replies move the email to the **Replied** tab, with a short snippet. Auto-replies and bounces are labelled.
- You tag the outcome: interview / rejected / other / bounced.
- Nothing from your inbox is sent to an LLM.

**Follow-ups (Phase 4):** 5 working days after a real email with no reply (and no outcome tag), a follow-up from your `followup:` template in `email.yaml` appears in **To review** (no LLM). Approve it and it goes out as `Re: …` in the same Gmail thread, through the same queue. Right before sending, HireLoop reads only that thread and that HR address for a reply. If there is one, the follow-up is cancelled; if Gmail can't be read, it waits. One follow-up per email.

**Stats (Phase 4):** the **Stats** tab shows, for 7 / 30 / 90 days or all time:
- emails sent, reply rate, interviews, follow-ups
- a funnel from captured post to interview
- per-day charts of emails, posts and LLM calls
- replies per resume, why posts were dropped, and LLM usage

It's computed from your local database; nothing is sent anywhere.

**Apply manually** posts (no email): **Write note** (1 LLM call) gives a 3–4 line note with your best-fit resume link to paste into the form or a LinkedIn message. Then **Mark applied**.

## Load the Chrome extension
1. `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick the `extension/` folder.
2. Reload any open LinkedIn tab, then scroll your feed or a search for posts.
3. Captured posts appear in the UI's **Posts** view within a few seconds. The extension popup shows counts and a pause switch.
4. Optional, **auto search** (027): add your search strings in Setup → Auto search, open LinkedIn, then press **Start run** in the popup. It opens each search as a Posts search and scrolls it for you within daily limits. This breaks LinkedIn's no-bots rule; see `docs/027-auto-search-runner.md` for the risks and guards.

Details and troubleshooting: [extension/README.md](extension/README.md).

## Scripts
| Command | What it does |
|---|---|
| `npm run dev` | Starts the API (auto-reloads) and the UI together |
| `npm test` | Server tests on a throwaway DB and dummy data (ingest, matching, pre-filter, rules/score, LLM gateway, full pipeline with a fake LLM, 34-post synthetic suite) |
| `npm run replay` | Read-only report on your local DB (see above) |
| `npm run llm:check -w server` | Checks your LLM keys and configured models |
| `npm run typecheck` | Type-checks server (including tests) and client |
| `npm run build` | Builds server (`server/dist`) and client (`client/dist`) |

Extension parser tests: open `extension/test/parse.test.html` in Chrome.

## API
| Route | Purpose |
|---|---|
| `GET /api/health` | API, DB and profile status (for the profile in `X-Profile`) |
| `GET /api/profiles` | Profiles (030): id, name, ready, and the current one. `POST { id }` adds one. Every route reads `X-Profile` (default: `default`) |
| `GET /api/profile/status` | Profile files: ok / missing / template / invalid, with fixes |
| `POST /api/ingest` | `{ posts: [...] }` from the extension (max 100). Dedupes by key and text hash. Without `X-Profile` it's stored for every profile |
| `GET /api/posts` | `?status=all\|new\|duplicate…&q=&flagged=1&sort=recent\|score&limit=&offset=` with counts per status |
| `GET /api/sources/status` | 032: job sources (every profile merged), last fetch per board / search, SerpApi usage; `mine` = this profile's block |
| `POST /api/sources/fetch` | 032: fetch every job board and Google Jobs search now (background) |
| `PUT /api/sources/settings` | 032: `{ sources: { watchlist, serpapi_queries, title_keywords, fetch_at } }` into this profile's preferences.yaml |
| `POST /api/ingest/jobs` | 033: `{ jobs: [...] }` from the extension's job-site capture (max 100); checked per site, stored for every profile |
| `GET /api/ingest/jobs/pending-jd?site=` | 034: approved snippet-only jobs of a site (every profile) waiting for their full JD |
| `POST /api/ingest/jobs/jd-failed` | 034: `{ key, reason }` a failed read (3 tries, 30 min apart, then skipped) |
| `POST /api/posts/decisions` | 031: `{ ids, decision: accepted\|rejected\|null, also_for?: [profile] }`: one decision for up to 200 posts; drafts are written by a background run |
| `GET /api/posts/:id` | One post with its extracted job (roles included), flag and event log |
| `POST /api/posts/:id/reextract` | Pre-filter → LLM → rules on one post (1 LLM call) |
| `PUT /api/posts/:id/flag` / `DELETE` | `{ note }`: mark a decision as wrong / remove the flag |
| `POST /api/process` | Process `new` + `error` posts in the background (pre-filter → LLM → rules); `{ reextract_legacy: true }` also re-runs posts extracted before 010 |
| `POST /api/process/reapply` | Re-run pre-filter + rules on processed posts, no LLM calls |
| `GET /api/process/status` | Progress of the current/last run, and the count of pre-010 extractions |
| `GET /api/drafts` | `?status=drafted\|approved\|skipped\|rejected\|all`: drafts with their job, other fitting roles, counts, `pending`, resumes, From address |
| `POST /api/drafts` | `{ post_id, role_index? }`: draft one post or one role of a list (1 LLM call; none if skipped) |
| `POST /api/drafts/run` | Draft every accepted post without a draft, in the background (uses the Process run state) |
| `PUT /api/drafts/:id` | `{ to_email?, subject?, body?, resume? }`: save edits; a resume change swaps the link |
| `POST /api/drafts/:id/regenerate` | `{ hint? }`: new intro + highlights (1 LLM call); replaces edits |
| `POST /api/drafts/:id/approve` · `/reject` · `/reopen` | Approve = queue for sending (re-checks the re-contact rule) / reject / back to review |
| `POST /api/drafts/:id/retry` · `/send-real` | Failed → queue again / Test sent → queue for HR |
| `GET /api/send/status` | Gmail set up?, From check, paused, dry run, send window, sent today / cap, queued, why it's waiting |
| `POST /api/send/pause` · `/resume` · `/test` | Pause / resume the queue; send one test email to yourself |
| `POST /api/posts/:id/note` · `PUT` | `{ hint? }` write the Apply-manually note (1 LLM call) / `{ body }` save edits |
| `POST /api/replies/check` · `GET /api/replies/status` | Check Gmail for replies to sent emails (read-only) / the last check's result |
| `GET /api/stats` | `?days=7\|30\|90\|0`: funnel, tiles, per-day series, per-resume rows, drop reasons, LLM usage |
| `GET/PUT /api/settings/files/:name` · `POST …/check` | `profile` / `preferences` / `email`: read (or the example), save (checked, backed up), check without saving |
| `GET/PUT /api/settings/preferences` | Preferences as form values; only changed lines are rewritten |
| `GET /api/settings/secrets` · `POST /api/settings/test/llm` · `/test/gmail` | Which keys are set (never their values); free key test (lists models); Gmail login test |
| `GET /api/search/status` · `POST /api/search/start` · `/event` · `/unlock` · `PUT /api/search/settings` | Auto search runner (027): limits and why a run can't start, start a run (rotating queries), progress from the extension, unlock 24 h after a halt, edit the `search:` block |
| `GET /api/today` | Today page + side-menu counts: what needs you, 7-day funnel, up next, recent activity, send status |
| `PUT /api/drafts/:id/outcome` | `{ outcome: interview\|rejected\|other\|bounced\|null }` |
| `POST /api/posts/:id/applied` | `{ applied: true\|false }` mark that you applied |
| `POST /api/posts/:id/decision` | `{ decision: "accepted"\|"rejected"\|null }`: Accept drafts the email (1 LLM call); Reject rejects its unsent emails |

The API listens on 127.0.0.1 only and rejects browser requests from origins other than the extension and localhost.

## Layout
```
server/     Express + TypeScript API, SQLite (data/hireloop.db)
client/     React + TypeScript UI (Vite)
extension/  Chrome MV3 extension (load unpacked)
profile/    your profile, preferences and resume (templates committed, real files ignored)
docs/       one file per change: NNN-short-description.md
```
