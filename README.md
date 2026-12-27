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
On first run, the UI opens a **setup wizard**: LLM keys → profile → preferences → email & resumes → Gmail. You can also open it any time from **Settings → Run setup wizard**.
- The **Setup** page lets you edit `profile.md` and `email.yaml` as text, and `preferences.yaml` as a form. Changes are checked as you type, and the last 10 versions are kept in `profile/.backups/`.
- API keys and the Gmail app password are **never typed in the browser**. They stay in `server/.env`; the wizard shows the lines to add and has free **Test** buttons.

## Job boards and Google Jobs (032)
- **Settings → Sources**: company job boards as `board:slug` (Greenhouse, Lever, Ashby; public APIs, no key), and optional Google Jobs searches (needs `SERPAPI_KEY` in `server/.env`; free plan 250 searches a month, capped by `SERPAPI_MONTHLY_CAP`, default 200).
- **Inbox → Fetch jobs now** (or a daily `sources.fetch_at`) reads them all; nothing is sent to an LLM until you press **Process**. A job's title must match one of your `roles` (or `sources.title_keywords`) to be kept.
- **Find companies** (047, Settings → Sources): one Claude run with **web search only** (no other tools) looks for companies that hire your roles in your countries and have a Greenhouse, Lever or Ashby board. HireLoop calls each board's public API itself before showing it ("N open · M fit your roles"). **Add to watchlist** writes `board:slug` into `sources.watchlist`; **Dismiss** hides it for good. It runs only when you press it and counts toward `CLAUDE_DAILY_RUNS`; `CLAUDE_FIND_TIMEOUT_MS` (default 600000) caps its time. Only your roles, places, title keywords and the Skills list of profile.md go into its prompt.
- Jobs are filtered like posts. The same job found in two sources is stored once, with links to both. Most have no HR email, so they land in **Apply manually** with the apply link.

## Naukri, Indeed, Wellfound, Instahyre, TokyoDev (033, 040)
- Reload the extension (`chrome://extensions` → HireLoop → ↻) once after updating. Then just browse: the extension reads the jobs on search lists and job pages you open on these sites (it never clicks, scrolls or applies).
- They appear in the Inbox (after Process) with the site's badge and go through the same filters. A job read only from a list is "snippet only": open it once and its full description replaces the snippet.
- The same job on two sites (or a site and a job board) is stored once, with links to both.
- **Accept** works on Apply-manually jobs too. For a snippet-only one, use **Open to read full JD**: the extension reads the page you opened.
- **Inbox** (031; 046): every job you can still approve, best score first.

## Japan jobs (040, 041)
- Tick **Japan Dev** on Settings → Sources. **Fetch jobs now** (or the daily fetch) reads its job list and downloads
  only new jobs whose title fits your title keywords / roles: one page every 2–4 s, at most 40 per fetch
  (`JAPANDEV_MAX_JOBS`).
- Each job's text starts with its Japanese level, visa sponsorship, whether you can apply from abroad and the salary in yen.
- **Settings → What jobs I want → Countries**: tick 🇯🇵 Japan. A **Japan jobs** section appears, with the same filters as
  India (roles, locations, experience range, must mention, drop if mentioning, minimum score) plus a minimum salary in
  yen. Jobs that need you to already live in Japan are dropped unless you untick that box.
- **Posts**: the **All / 🇯🇵 Japan / 🇮🇳 India** switch above the tabs narrows every tab and its count. Japan jobs show
  their Japanese level, visa sponsorship and "lives in JP only" as badges. These never drop a job.
- After changing preferences, press **Re-apply rules** in the Inbox.

## Set up your profile (by hand)
```bash
cp profile/profile.example.md profile/profile.md            # then replace every <…> placeholder
cp profile/preferences.example.yaml profile/preferences.yaml  # then edit filters and limits
cp ~/path/to/your-resume.pdf profile/resume.pdf               # optional: emails link your Drive resumes (email.yaml)
cp profile/email.example.yaml profile/email.yaml              # resume Drive links + your email template (Phase 3)
```
The UI's **Setup** view shows what's missing and how to fix it. See [profile/README.md](profile/README.md). These files are gitignored.

## LLM keys (Phase 2): screening posts
Since 045, Gemini / Groq only **screen** posts (the `screen-jobs` skill, 10 posts per call); email drafts, Apply-manually notes and resumes are written by Claude (see *Claude skills* below). Add free keys to `server/.env` (no quotes, no leading `#`), then check them:
```
GEMINI_API_KEY=...   # https://aistudio.google.com/apikey (free tier)
GROQ_API_KEY=...     # https://console.groq.com/keys (free tier, fallback)
```
```bash
npm run llm:check -w server             # lists the models your keys can use; sends no prompts
npm run llm:check -w server -- --call   # + one real test call per provider on a dummy post
```
Order and models: `LLM_ORDER` (default `gemini,groq`), `GEMINI_MODEL`, `GROQ_MODEL` in `server/.env` (see `.env.example`). Ollama was removed in 045.
Batches (045): `SCREEN_BATCH_SIZE` posts per call (default 10, max 20). A post missing from the answer, or with an invalid answer, is asked again alone.
Speed (028): a run sends `LLM_CONCURRENCY` screening calls at once (default 4) and sends each call to whichever provider's rate-limit slot is free first, so Gemini and Groq work together. Set `GEMINI_RPM` / `GROQ_RPM` and the daily caps `GEMINI_RPD` / `GROQ_RPD` to your free-tier limits (on Groq the 8K tokens/min limit means `GROQ_RPM=3`). On free tiers that's ~17 calls/min; with batches of 10, 300 posts take about 2 minutes.
Processing is manual: click **Process** in the Inbox. Only post text is sent to the LLM, with emails (`[EMAIL1]`, `[EMAIL2]`…) and phone numbers masked.

## Post age (015)
`max_post_age_days: 7` in `preferences.yaml` keeps only posts LinkedIn labels as less than 7 days old ("6d" passes, "1w" doesn't; posts without a label pass). It's a free pre-filter on the server; **Re-apply rules** applies it to posts you already saved.

## Reviewing decisions
- Job-list posts are split into roles; a post is kept if any role fits, and its card shows a table of every role with its score or the reason it was dropped.
- **Re-extract** on a card re-runs that one post through the LLM (1 call). **Wrong?** flags a decision with a note.
- After editing `preferences.yaml`: preview with `npm run replay`, then click **Re-apply rules** (no LLM calls).
- `npm run replay` prints a read-only report from your local DB: funnel, why posts were dropped, LLM usage, your flags, and what Re-apply would change. It never writes to the DB, never calls an LLM, and sends nothing anywhere. `-- --all` lists every decision; `-- --json` for JSON.

## Email drafts (Phase 3)
- `profile/email.yaml` holds your resumes (Google Drive links, each with `match` words), your signature title, and the subject/body template with `{{placeholders}}`.
- **Nothing is drafted until you Approve the job** (in the Inbox). Approve drafts it right away, for its best role, to that role's own email (1 LLM call). Reject moves it to **Rejected**. If drafting can't run then (no LLM budget, email.yaml not ready), **Draft N accepted posts** on Drafts does it later.
- The LLM writes only two parts of your template: `{{intro}}` and `{{highlights}}`. It sees `profile.md` without your Contact section and with your name replaced by `[MY_NAME]`, plus the job's extracted facts. It never sees the post, the author or any email address.
- The app fills in the greeting (the first name in the HR email address, else "Hi,"), the resume link and `stack` line, and the signature (name, title, phone).
- **Following the post (023).** The same LLM calls also read what the post asks for:
  - **Good-to-have skills.** For example, a MERN role with "good to have: LLM, RAG". These steer the resume choice and get a short mention in the highlights when your profile has them.
  - **How to apply.** When the post gives a subject format, the draft uses it. Instructions the email can't follow (attach a PDF, apply on a form) show as warnings on the card, along with the post's own instructions.
  - **Details asked for** ("share current CTC, expected CTC, notice period"). These are added as `**Label:** value` lines from the `details:` answers in `email.yaml`. Only the labels go to the LLM.
  - A detail with no answer reads `[FILL IN]`. That draft waits in **Ready → To review (Needs details badge)** and can't be approved until you replace it.
  - Posts processed before 023: use **Re-extract** on the post, then **Regenerate** the draft.
- **Resume choice:** the LLM picks the resume that fits the whole post, with the required stack first and the good-to-have skills next. When it can't, the resume whose `match` words fit best is used. A resume you change by hand is kept when you Regenerate.
- Write `**text**` in the template for bold: emails are sent as formatted HTML with a plain-text copy. The LLM may bold 2–3 key phrases.
- **Inbox** shows only jobs you haven't decided on (046: a type badge instead of the old tabs). Approved ones move to **Ready**; their email is queued, sent or skipped (you already emailed that address recently): then they move to **✉ Emailed**. Posts you reject, or whose email you reject on Drafts, are under **Rejected**. Apply-manually posts you mark applied move to **✓ Applied**.
- **Contract** lists fitting contract / C2H / freelance jobs (`disable_rules: [contract]` puts them back in Matched). `min_score` in preferences.yaml sends fitting posts that score below it to Filtered out. Click **Re-apply rules** after changing either.
- In Ready, **Show full post** shows the whole post next to its email.
- Approving a 📞 Phone post that has no email puts it in **Ready → To review → Apply yourself / Call**, with **Mark called**. **Inbox → History → Filtered out** lists every dropped post (pre-filtered, blocked, not a job, or your rules), and each row says why.
- The **📞 Phone** badge in the Inbox marks posts that passed every filter and have an HR phone number (phone only, or phone + email: those still get an email draft). Email-only posts have the ✉ Email badge, with tap-to-call numbers on the post and its draft.
- Words or numbers in the draft that aren't in `profile.md` are flagged on the card.
- **Ready** page (046: To review · Queued · Sent; Needs details, Failed, Replied and Follow-up are badges):
  - Edit the To address, the resume, the subject and the body.
  - **Approve**, **Reject**, or **Regenerate** with an optional hint (1 LLM call).
  - For job lists, **Draft this role** for other fitting roles that use a different address.
- An address already approved or emailed within `send.recontact_after_days` is **skipped**, with no LLM call.
- Approved drafts join the send queue (below).

## Tailored resume, attached (038, 039)
Each accepted job gets a one-page resume tailored to it, and that PDF is attached to the email.

1. **Check `profile/resume.yaml`** (Settings → Profile → Resume source; template: `profile/resume.example.yaml`). It is the only
   source a tailored resume may use. Open the preview of each variant, then set `checked: true`. Until then nothing
   changes: emails keep linking your resume.
2. **Claude** (optional): install Claude Code (`npm install -g @anthropic-ai/claude-code`), run `claude` once and log
   in, then `npm run claude:check -w server -- --call`. No API key. Not on PATH or another login folder: set
   `CLAUDE_BIN` / `CLAUDE_CONFIG_DIR` in `server/.env`. Without Claude, Gemini / Groq tailor the resume.
3. **Approve a job** → the email is drafted and its resume is queued. It waits in **Ready → To review (Needs details badge)** until the
   PDF is ready, then moves to **To review**.
4. **Review:** View PDF, what changed, gaps. **Regenerate…** (with a note), **Use base resume** (no AI), **Edit**.
   Amber warnings mean a rewrite contains something `resume.yaml` doesn't: fix it, or **Use it anyway**.
5. **Approve** freezes that PDF. The email, and its follow-up, attach it. No file → not sent.

- Apply-manually jobs: after Accept, the post's card has **Download PDF**.
- A job-site job with only a snippet waits until you open its page.
- Emails approved before you ticked the file still send with the link. To change one: **Back to review**, then
  **Attach a tailored PDF instead**.
- The model sees `resume.yaml` without your name and contact details, and the job with emails and phones masked.
  Claude gets no tools.
- Limits: `CLAUDE_CONCURRENCY` (1), `CLAUDE_DAILY_RUNS` (40, drafts + notes + resumes together; `CLAUDE_DAILY_JOBS` is the old name). PDFs: `data/resumes/`. Needs Chrome or Chromium.

### Japanese resume: 履歴書 + 職務経歴書 (048)
For Japan jobs. `profile/resume_ja.yaml` (template `profile/resume_ja.example.yaml`, gitignored) holds everything in
Japanese, and `profile/photo.jpg` is the 3 × 4 cm photo. Settings → Profile → **Japanese resume** shows the file's state,
lists **unfinished** fields (any 【…】, 要記入, 要確認 or 作成メモ, marked red in the preview) and opens **Preview 履歴書 /
職務経歴書**. The date, your age (満N歳) and `{{experience}}` (約N年Nか月 since `career_start`) are computed when printed.
Set `checked: true` once both previews look right.

### Japan jobs: tailored 履歴書 + 職務経歴書, three attachments, bilingual email (049)
- Once `resume_ja.yaml` is ready (checked, no unfinished fields, photo there), every Japan job you accept gets one
  more Claude run after its English resume: the `tailor-resume-ja` skill rewrites the 志望動機 (with one line about the
  company), 自己PR, 職務要約 and the order of 主な実績 from your file only, plus an English translation for you to check.
  Claude never sees your name, birth date, address, phone, email, LinkedIn, photo or 学歴 / 職歴 rows.
- A claim check flags any number or English-letter word (tool, name) that isn't in your file; flagged documents wait
  for **Use it anyway**, **Regenerate…** (with a note) or **Use base** (your file as it is, no AI).
- The Ready card shows a **Japanese documents** box under the tailored resume: both PDFs, warnings, the texts with an
  **English** toggle. Apply-manually Japan jobs get **Download** links for all three PDFs.
- A Japan email attaches **履歴書, 職務経歴書 and the English resume** and can be approved only when all three are ready.
  Follow-ups repeat them. If `resume_ja.yaml` wasn't ready, the job goes out with the English resume only.
- Bilingual text: add `subject_ja` and `body_ja` to `profile/email.yaml` (see `email.example.yaml`). The email is then
  the Japanese body, a line `――――――――――――`, then the English body. `{{intro_ja}}` / `{{highlights_ja}}` come from
  the same draft run; `{{my_name_ja}}` is `name` in `resume_ja.yaml`. Without `body_ja`, Japan emails stay English.
- A Japan job costs 3 Claude runs: the email (both languages), the English resume, the Japanese documents.

### English CV and choosing what to attach (050)
- `profile/cv.yaml` (template `profile/cv.example.yaml`, gitignored) is your full English CV: summary, key
  achievements, work history, projects (duties, results, tech), personal projects, skills, education, about me. No page
  limit. Settings → Profile → **English CV** shows its state, lists unfinished fields (`[To fill …]`, `[To confirm …]`,
  TODO, TBD) and opens **Preview CV**. Set `checked: true` once the preview looks right.
- Each accepted job has **tick boxes** for what goes with it, at the top of its documents on the Ready card
  ("Attach:") or the Apply-manually card ("Prepare:"):
  - Japan jobs: **履歴書, 職務経歴書, English resume**, all ticked. (No English CV.)
  - Other jobs: **English resume, English CV**, both ticked.
  - A document whose source file isn't ready is unticked and greyed. At least one stays ticked.
- Only ticked documents are tailored (one Claude run each), on accept. Ticking one later queues it; unticking keeps
  its PDF (or lets a queued run finish) but drops it from the email. You preview them, then **Approve** freezes the ticked PDFs with the email
  (follow-ups repeat them). Approve waits until every ticked document is ready.
- The `tailor-cv` skill rewrites the CV's summary, picks and orders up to 4 key achievements, orders the projects and
  picks up to 3 "about me" points, from `cv.yaml` only. Duties, results and tech are never rewritten. The claim check
  flags new numbers, tech you don't have, unknown names, the hiring company's name and links; flagged CVs wait for
  **Use it anyway**, **Regenerate…** or **Use base**. Claude never sees your name or contact details.
- The email's attachment sentence names what's ticked: "I've attached my resume and CV." / "my CV." /
  `履歴書・職務経歴書・英文レジュメを添付いたします。` Change the ticks while the email is in To review and the sentence is
  replaced; if you edited it yourself, a warning asks you to check it instead.
- A non-Japan job with both ticked costs 3 Claude runs: the email, the English resume, the CV.

### Claude skills (045)
The model instructions are skill files in `.claude/skills/`: `screen-jobs` (sent to Gemini / Groq), `draft-email` (+ `note.md`) and `tailor-resume` (sent to Claude with your Claude Code login, `claude -p`, no tools). Edit a file and restart the server to change a prompt; you can also run them by hand in Claude Code.
**No fallback for Claude:** when it's off, not installed, out of usage (paused 1 h) or past `CLAUDE_DAILY_RUNS`, a Draft click says why (HTTP 503), the Process run stops its drafting step with the reason, and resumes stay queued. Everything continues once Claude is back.

## Sending through Gmail (Phase 3)
1. Create an app password at https://myaccount.google.com/apppasswords (needs 2-step verification) and add it to `server/.env`:
   ```
   GMAIL_USER=you@gmail.com           # must be the Email in profile/profile.md
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```
   Restart `npm run dev`. Settings → System's Gmail line turns green; **Ready → Queued → Send test email** checks the password.
2. **Dry run first** (`send.dry_run: true`, the default): approved emails go to **you** as `[DRY RUN → hr@…]` and land in **Test sent**. **Send for real** queues one for HR once `dry_run: false`.
3. **When emails go out:**
   - one at a time, only on `send.days` between `send.hours` (default Mon–Fri 09:30–18:30, Asia/Kolkata)
   - at most `daily_cap` a day, a random `gap_seconds` apart
   - never to an address emailed within `recontact_after_days`
4. **Pause** stops the queue; it stays paused after a restart. A wrong password or Gmail's daily limit pauses it automatically.
5. If the server stops mid-send, that draft becomes **Failed**: check your Gmail Sent folder before you click Retry.

**Replies (Phase 4):** Ready → Sent → **Check now** reads your Gmail over IMAP: read-only, with the same app password, and only when you click.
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
| `GET /api/health` | API, DB and profile status |
| `GET /api/profile/status` | Profile files: ok / missing / template / invalid, with fixes |
| `POST /api/ingest` | `{ posts: [...] }` from the extension (max 100). Dedupes by key and text hash. |
| `GET /api/posts` | `?status=all\|new\|duplicate…&q=&flagged=1&sort=recent\|score&limit=&offset=` with counts per status |
| `GET /api/sources/status` | 032: job sources, last fetch per board / search, SerpApi usage; `mine` = the `sources:` block |
| `POST /api/sources/fetch` | 032: fetch every job board and Google Jobs search now (background) |
| `PUT /api/sources/settings` | 032: `{ sources: { watchlist, serpapi_queries, title_keywords, fetch_at } }` into preferences.yaml |
| `GET /api/sources/companies` | 047: find-companies suggestions waiting for you, run state, last run summary |
| `POST /api/sources/companies/find` | 047: one Claude run (WebSearch + WebFetch); 409 while running, 503 when Claude can't run |
| `POST /api/sources/companies/:id` | 047: `{ action: "add" \| "dismiss" }`; add appends `board:slug` to `sources.watchlist` |
| `POST /api/ingest/jobs` | 033: `{ jobs: [...] }` from the extension's job-site capture (max 100); checked per site |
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
| `GET /api/resumes/status` · `/preview/:variant` | 038/039: resume.yaml, Claude and queue status; a variant's PDF |
| `GET /api/resumes/ja/status` · `/ja/preview/rirekisho\|shokumu` | 048: resume_ja.yaml state (unfinished fields, photo); the 履歴書 / 職務経歴書 PDF |
| `GET/PUT /api/resumes/:post/:role` · `POST …/tailor` `/base` `/accept` · `GET …/pdf` | Tailored resume of one role: view / edit, queue it, use the base one, accept warnings, the PDF |
| `GET /api/resumes/:post/:role/ja` · `…/ja/rirekisho\|shokumu/pdf` · `POST …/ja/tailor` `/ja/base` `/ja/accept` | 049: a Japan job's 履歴書 + 職務経歴書: view, the PDFs (`?download=1`), regenerate `{ note? }`, use the file as it is, accept warnings |
| `GET /api/resumes/cv/status` · `/cv/preview` | 050: cv.yaml state (unfinished fields); the CV PDF |
| `GET/PUT /api/resumes/:post/:role/ticks` | 050: which documents a job attaches `{ kinds }`; a newly ticked one is queued |
| `GET /api/resumes/:post/:role/cv` · `…/cv/pdf` · `POST …/cv/tailor` `/cv/base` `/cv/accept` | 050: a job's English CV: view, the PDF (`?download=1`, `X-Pages`), regenerate `{ note? }`, use the file as it is, accept warnings |
| `POST /api/drafts/attach-all` · `GET /api/drafts/:id/attachment?i=N` | Switch linking drafts to a tailored PDF / the Nth file frozen with an email (049: a Japan email has three) |
| `GET/PUT /api/settings/files/:name` · `POST …/check` | `profile` / `preferences` / `email` / `resume` / `resume_ja` / `cv`: read (or the example), save (checked, backed up), check without saving |
| `GET/PUT /api/settings/preferences` | Preferences as form values; only changed lines are rewritten |
| `GET /api/settings/secrets` · `POST /api/settings/test/llm` · `/test/gmail` | Which keys are set (never their values); free key test (lists models); Gmail login test |
| `GET /api/today` | Overview drawer (Today) + side-menu counts: what needs you, 7-day funnel, up next, recent activity, send status |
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
