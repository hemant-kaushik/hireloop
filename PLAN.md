# HireLoop — Plan & Architecture

## 1. What it does

You scroll LinkedIn as usual. A Chrome extension reads the posts on your screen and sends them to a server running on your laptop. The server finds the hiring posts that fit you, writes a summary and an email draft for each, and sends only the emails you approve, from your own Gmail. Everything is local and costs ₹0.

```
Scroll feed → Extension captures → Server filters → Summary + draft → You approve → Gmail sends
```

### The user flow

1. **One time:** fill in `profile/profile.md` (who you are), `profile/preferences.yaml` (filters + sending limits), and `profile/email.yaml` (your resume Drive links + email template). The first-run wizard in the UI walks through this (018).
2. Run `npm run dev` (starts the Express API and the React UI).
3. Open LinkedIn. The extension captures every post that appears on screen and sends it to the server.
4. The server keeps only hiring posts, then only the ones that match your filters.
5. For each match it extracts a summary (title, experience, tech stack, HR email, location…) and writes an email draft.
6. You review the summary and draft in the React app, then edit, approve or reject.
7. Approved emails are sent to the email address found in the post, with a link to the resume that fits the role (no attachment; owner's choice in 012).

---

## 2. Architecture

```
┌──────────── YOUR CHROME ────────────┐   ┌──────────── LOCAL (your laptop) ─────────────────────────────┐   ┌──── FREE EXTERNAL ────┐
│                                     │   │  Express API :3001                         React UI :5173    │   │                       │
│  LinkedIn feed tab (you scroll)     │   │                                                              │   │  Gemini API (primary) │
│        │                            │   │  POST /api/ingest ── dedupe (URN + text hash)                │   │  Groq API (fallback)  │
│        ▼                            │   │        │                                                     │   │  Claude Code (drafts, │
│  Content script                     │   │        ▼                                                     │   │   resumes; 045)       │
│   MutationObserver → parse posts    │   │  1. Keyword gate      (regex, free)                          │   │        ▲              │
│        │                            │   │        ▼                                                     │   │        │              │
│        ▼                            │   │  2. Screen (10 posts per LLM call, 045) ──► LLM gateway ─────┼───┼────────┘              │
│  Background service worker ─────────┼──►│        ▼                                                     │   │                       │
│   batches, retries, counters        │   │  3. Filter + score    (your rules, free)                     │   │                       │
│                                     │   │        ▼                                                     │   │                       │
│  React review tab  ◄────────────────┼──►│  4. Draft email       (LLM + profile.md) ──► LLM gateway     │   │                       │
│   approve / edit / reject           │   │        ▼                                                     │   │                       │
│                                     │   │  Sender queue (throttled, daily cap) ────────────────────────┼──►│  Gmail SMTP ──► HR    │
└─────────────────────────────────────┘   │                                                              │   └───────────────────────┘
                                          │  SQLite (data/hireloop.db): posts · jobs · drafts ·          │
                                          │                             contacts · events                │
                                          │  profile/: profile.md · preferences.yaml · resume.pdf        │
                                          └──────────────────────────────────────────────────────────────┘
```

### Why this architecture

| Decision | Reason |
|---|---|
| **Extension, not a scraper bot** | A headless bot that logs in and scrolls is the fastest way to get your LinkedIn account restricted. The extension runs in your real, logged-in browser. It never clicks, connects or messages. (027 added an opt-in auto-scroll runner; 044 removed it again: capture happens only while you scroll yourself.) |
| **Local-first** | No hosting cost. Gmail app password, resume and API keys stay on your laptop. The extension talks to `localhost`, so there is no public endpoint to secure. |
| **Cheap filters before LLM calls** | Most feed posts aren't hiring posts. A regex gate drops about 80% of them for free, and rule filtering is plain code. Only what's left uses LLM quota, so you stay inside free tiers. (Same idea as interview-helper's detector → answer.) |
| **Human approval before any send** | One bad email (wrong name, invented skill) to an HR inbox costs more than it gains. Nothing leaves without your click. |
| **Express API + React UI** | Express owns the pipeline, DB and secrets. React is only the UI and never sees a key. The extension, the UI and scripts all use the same API. `npm run dev` starts both. |
| **SQLite (built-in `node:sqlite`)** | Unique keys (never process a post twice, never email the same HR twice) and status queries like "drafts waiting". One file, and nothing native to compile, because it ships with Node ≥ 22.13. |
| **Swappable LLM providers** | Free tiers change without notice. A gateway with Gemini → Groq fallback means a quota cut never stops screening. Since 045 it only screens posts; drafts, notes and resumes are written by Claude (your Claude Code login) and simply wait while Claude is unavailable. |

### The filtering funnel (illustrative numbers for one scroll session)

| Stage | Posts left | Cost |
|---|---|---|
| Captured by extension | 200 | free |
| New (not seen before) | 180 | free |
| Pass keyword gate | 35 | free |
| LLM confirms real job post + extracts fields | 18 | **LLM** |
| Match your role / experience / location rules | 8 | free |
| Email drafted (has an email address) | 5 | **LLM** |
| You approve → sent | 4 | you |

That's about 23 LLM calls per session, well within free quotas. Matching posts with no email go to an **Apply manually** list with the link.

---

## 3. Components

| Component | What it does | Why it exists |
|---|---|---|
| **Content script** (`extension/content.js` + `parse.js`) | A `MutationObserver` finds posts as they load; an `IntersectionObserver` captures each one once it is actually on screen. `parse.js` extracts key, text, author, headline, time label and job-card link. Re-sends a post if its text grows (you clicked "…more"). Emails are extracted on the server. | LinkedIn loads posts as you scroll. Observers catch each one when it appears, with no polling and no automation. |
| **Selectors** (`extension/selectors.js`) | All LinkedIn DOM selectors in one file, for both DOM generations (see below), with backups (attributes, then longest text block, then raw `innerText`). | LinkedIn changes its HTML often. One file to fix, and the backups keep capture working meanwhile. |
| **Background worker** (`extension/background.js`) | Receives batches, POSTs to `localhost:3001/api/ingest`, queues failed batches in storage and retries every minute. Keeps counters. | Requests from a content script to localhost get blocked by CORS; the worker has host permissions. If the server is down, nothing is lost. |
| **Popup** (`extension/popup.html`) | Shows server status, captured / delivered / queued counts, a pause switch. | So you can see capture is working without opening anything. |
| **Ingest API** (`POST /api/ingest`) | Stores posts by key (URN or `ck:` hash). Same key with longer text → update. Same text + same author under a new key → ignored. Same text, different author → `duplicate`. Every decision goes to `events`. Returns right away. | The extension never waits on an LLM. Accept fast, process later. |
| **Stage 1 · Keyword gate** | Regex for hiring signals (hiring, opening, vacancy, JD, send your CV, DM me, email address…). | Free and instant. Keeps you on the free tier. |
| **Stage 2 · Classify + extract** | One LLM call → JSON: `is_job_post, is_job_seeker, company, summary, roles[]`; each role has `title, exp_min, exp_max, location, work_mode, tech_stack[], nice_to_have[], apply_url, email_refs` (job lists have many roles, 010), plus the post's `apply` instructions (023). Zod-validated. | One call instead of two halves quota use. **Safety rule:** emails come only from the server's regex; the LLM sees numbered `[EMAILn]` placeholders and links are kept only if they appear in the post. |
| **Stage 3 · Filter + score** | Plain code reads `preferences.yaml`: roles, years vs. required range, locations, must-have / avoid keywords. Score = stack overlap with your skills, plus reasons. | Predictable, free, and you can see exactly why a post was dropped. |
| **Stage 4 · Draft email** | Prompt = `profile.md` + extracted job + style rules (under 150 words, plain text, name 2–3 matching skills, one clear ask, no invented experience). | Runs only on the few posts worth sending, so it can use the better model. |
| **LLM gateway** | `generateJSON(prompt, schema)`: each call goes to the provider whose rate-limit slot is free soonest, then falls back to the others (028); rate limiter and optional daily cap per provider, one retry on invalid JSON. A Process run works on several posts at once (`LLM_CONCURRENCY`). | Providers are interchangeable, so a quota cut never stops the job search. |
| **Review UI** (React) | Cards: original post + link, summary, match reasons, editable subject/body. Approve / Reject / Regenerate. Tabs: Apply manually, Sent, Rejected. | Where you spend your time. Ten cards should take about 5 minutes. |
| **Sender queue** | Nodemailer + Gmail SMTP, resume attached, 60–120 s gap with jitter, daily cap of about 25, skips contacts emailed in the last 30 days. Stores message ID / error. | Bursts of near-identical emails land in spam or get your Gmail flagged. |
| **SQLite + event log** | `data/hireloop.db`. Every decision is logged in `events`. | When a good post gets dropped, you can see which stage dropped it. |
| **Profile files** | `profile.md`, `preferences.yaml`, `resume.pdf`. | LLMs read Markdown better than a PDF dump, and you can edit it in seconds. |

### LinkedIn's two DOM generations (found in 004)
LinkedIn now serves a server-driven UI with **hashed class names, no `data-urn`, and no post permalinks** (seen on search results, April 2026). The classic markup (`data-urn="urn:li:activity:…"`) may still appear. The extension supports both and uses only stable hooks (`role`, `data-testid`, `componentkey`, `aria-label`, `href`):
- Post key: the URN when present, else `ck:<hash>` from the container's `componentkey="<prefix><hash>FeedType_…"` (the prefix changes between releases: `expanded` in April 2026, `update-card-focus` in November 2026; see doc 005), else the server derives `tx:<hash of author+text>` and upgrades it to the real key when one is seen later.
- No permalink in the new DOM: the UI links the job card, the author, and a LinkedIn content search for the post's opening words.
- The full post text is normally in the DOM even behind "…more", so no expanding is needed.

---

## 4. Tech stack (all free)

| Layer | Tool | Cost | Why |
|---|---|---|---|
| Extension | Chrome Manifest V3, plain JS, no build step | free | Load unpacked from a folder. |
| Backend | Node.js + Express + TypeScript (`tsx` in dev) | free | Chosen stack. Owns API, pipeline, secrets, sender. |
| Frontend | React + TypeScript + Vite | free | Chosen stack. Vite proxies `/api` to Express. |
| Database | SQLite via built-in `node:sqlite` | free | Ships with Node ≥ 22.13, nothing native to compile. |
| Config parsing | `yaml` | free | Reads `preferences.yaml` and `email.yaml`. |
| Validation | Zod | free | Rejects malformed LLM JSON (phase 2). |
| LLM primary | Google Gemini API (one Flash-Lite model extracts and drafts) | free tier | Native JSON output. AI Studio key, no card needed. |
| LLM fallback | Groq (`openai/gpt-oss-120b`, an open-weights model hosted by Groq) | free tier | Fast, separate quota. |
| LLM offline | (Ollama, removed in 045) | — | — |
| Email | Nodemailer + Gmail SMTP + App Password | free | Sends from your real address. Needs 2-step verification. |

> Free-tier limits change. Before relying on any number, check the official pages: https://ai.google.dev/gemini-api/docs/rate-limits and https://console.groq.com/docs/rate-limits. Google may use free-tier prompts to improve its models, and your profile is in those prompts.

---

## 5. Project structure

```
hireloop/
├── PLAN.md                  ← this file
├── CLAUDE.md                ← project rules for AI assistants
├── README.md                ← how to run
├── docs/                    ← one file per change: NNN-short-description.md
├── package.json             ← npm workspaces + `npm run dev`
├── server/                  ← Express + TypeScript API
│   ├── .env.example
│   └── src/
│       ├── index.ts         ← app bootstrap
│       ├── config.ts        ← env + paths
│       ├── db/              ← schema + node:sqlite connection
│       ├── app.ts           ← Express app (routes, origin guard); index.ts listens
│       ├── routes/          ← one router per resource (ingest, posts, health…), thin HTTP layer
│       ├── capture/         ← store + dedupe what the extension and sources deliver (043)
│       ├── fetch/           ← job boards, Japan Dev, SerpApi; daily schedule
│       ├── process/         ← keyword gate → extract → rules + score
│       ├── prepare/         ← drafts, notes, prepare queue; resume/ (tailor, PDF)
│       ├── send/            ← mailer, sender, send window, follow-ups; replies/
│       ├── skills/          ← Claude Code runner (`claude -p`)
│       ├── llm/             ← Gemini → Groq gateway
│       └── lib/             ← profile loader, event log, text utils
├── client/                  ← React + TypeScript + Vite UI
│   └── src/
├── extension/               ← Chrome MV3 extension (load unpacked)
│   ├── manifest.json
│   ├── selectors.js · parse.js · content.js · background.js
│   ├── popup.html · popup.js
│   └── test/parse.test.html
├── profile/                 ← YOUR data (real files gitignored, *.example committed)
└── data/                    ← hireloop.db (gitignored)
```

---

## 6. Data model

```
posts     id, urn UNIQUE (URN | ck:<hash> | tx:<hash>), text_hash, author,
          author_headline, author_url, text, raw_text, url, emails(json),
          posted_label, page_url, parse_quality, status, reject_reason, seen_at,
          job_url, source (feed|search|profile|other)            ← v2

jobs      post_id UNIQUE, is_job_post, title, company, exp_min, exp_max,
          location, work_mode, tech_stack(json), emails(json), apply_url,
          summary, score (0–100), match_reasons(json), filter_reasons(json),
          provider, model, extracted_at                          ← phase 2
          roles(json), role_results(json), best_role, extract_version
                                     ← v4 (010): the flat fields hold the best role
          apply_info(json: instructions, subject_format, details_requested)
                                     ← v10 (023); roles[] also carry nice_to_have; extract_version 3

flags     post_id UNIQUE, note, status, reason, created_at       ← v4: "Wrong?" flags

replies   draft_id, post_id, msg_key UNIQUE, from_email, from_name, subject,
          snippet, kind (reply|auto|bounce), received_at, matched_by  ← v7 (014)
          + drafts.thread_id, replied_at, outcome, outcome_at
          drafts.kind (email|followup), parent_id                ← v8 (016; table rebuilt)

drafts    id, post_id + role_index UNIQUE, role_title, to_email, subject, body,
          status (drafted|approved|rejected|skipped; 013 adds sending states),
          skip_reason, resume, hr_name, parts(json: LLM intro/highlights),
          warnings(json), edited, hint, provider, model, created_at,
          updated_at, approved_at, sent_at, message_id, error    ← v5 (012)

contacts  email PK, last_contacted_at, times_contacted           ← v5; written by the sender (013)
          drafts.attempts, drafts.retry_at                       ← v6 (013)

notes     post_id PK, body, resume, parts, warnings, hint,
          provider, model, created_at, updated_at, applied_at    ← v6: Apply-manually notes

app_state key PK, value                                          ← v6: send pause flag

events    id, at, post_id, type, data(json)
```

**Post status lifecycle**

```
new ─┬─► duplicate                 (same text, other author)
     ├─► blocked                   (author in block_authors)
     ├─► rejected_prefilter        (keyword gate: post too old (015), no hiring signal, job-seeker post…)
     ├─► not_job                   (LLM: not a job post)
     ├─► filtered_out              (your rules; reason stored)
     ├─► error                     (all LLM providers failed; retried later)
     ├─► matched                   (has an email → gets a draft)
     └─► no_email                  (→ Apply manually list, with job card link if any)

Draft status (drafts table; the post stays `matched`)
skipped                            (address emailed/approved within recontact_after_days; no LLM call)
drafted ─┬─► approved ─► sending ─┬─► sent         (real; contacts updated)
         │                         ├─► test_sent    (dry run, to you; "Send for real" → approved)
         │                         └─► failed       ("Retry" → approved)
         └─► rejected               (approved/rejected/failed/test_sent → "Back to review" → drafted)
```

**`preferences.yaml` shape**

```yaml
roles: [backend, full stack, sde, node]
my_experience_years: 1.5
accept_exp_range: [0, 3]
min_score: 0               # optional (025): fitting posts scoring below it are filtered out
locations: [bangalore, remote, gurgaon]
must_have_any: [node, react, python]
avoid: [unpaid, internship, sales]
block_authors: []          # optional: author names whose posts are always dropped (e.g. agency spam)
send:
  daily_cap: 25
  gap_seconds: [60, 120]
  recontact_after_days: 30
  dry_run: true
  days: [mon, tue, wed, thu, fri]   # send window (013)
  hours: ["09:30", "18:30"]
  timezone: Asia/Kolkata
```

---

## 7. Phases

The goal is a job in 2 months, not a finished tool. Have it sending real emails by about day 10, then improve it while using it.

### Phase 1 — Setup + profile + capture (days 1–3) ✅ done (docs 002–004)
- Monorepo with npm workspaces: `server/` (Express + TS), `client/` (React + TS + Vite), `extension/` (MV3). `npm run dev` starts server + client.
- SQLite schema (`posts`, `events`), `server/.env`, `GET /api/health` reporting whether profile files are set up.
- Profile templates: `profile.md`, `preferences.yaml`; you add `resume.pdf`.
- Extension: content script + MutationObserver, selectors file with backups, background worker with retry queue, popup with counts and pause switch.
- `POST /api/ingest` with URN + text-hash dedupe. React page listing captured posts.
- **Done when:** you scroll for 2 minutes and see every visible post in the React app exactly once.

### Phase 2 — Understand + filter + score (days 4–6) ✅ built (docs 006–010)
Decisions from the owner's answers are recorded in `docs/006-phase-2-plan.md` and `docs/010-per-role-ui-and-replay.md`. Built in four changes (plus 011, which removed the paid OpenAI provider):

**007 — Keyword gate + LLM gateway** ✅ built
- `block_authors` check, then a keyword gate (free regex): needs a hiring signal; then the friend's rules (f2f, non_india, local_only, internship, job_seeker, low_salary, staffing; each can be switched off with `disable_rules`); drops job-seeker posts ("#OpenToWork", "looking for a job" without a hiring signal). Reason logged.
- LLM gateway `generateJSON(prompt, zodSchema)`: Gemini → Groq → Ollama (optional, off by default). Token-bucket rate limiter per provider, one retry on invalid JSON, daily call budget. Model names live in `server/.env`; current free-tier models and limits are checked when this is built.
- **Privacy:** only the post text goes to the LLM, with emails and phone numbers masked (`[EMAIL]`, `[PHONE]`). No author name and no profile in Phase 2. Emails come from the server's regex, never from the LLM.

**008 — Extract + filter + score** ✅ built (live LLM run pending keys)
- One classify + extract prompt → `jobs` row (title, company, experience range, location, work mode, stack, apply URL, summary), validated with Zod.
- Rules from `preferences.yaml`, plain code, every rejection with a reason:
  - Words match as **whole words**, case-insensitive (like the friend's repo's `\b…\b` regexes), with aliases (node = node.js = nodejs, bangalore = bengaluru, gurgaon = gurugram) and safe handling of `c++`, `.net`, `next.js`.
  - `avoid` and `block_authors` → `filtered_out`.
  - Experience: kept if the post's **minimum** years are inside `accept_exp_range` (023; before that, any overlap).
  - Location: kept if any of `locations` matches.
  - Role: must match `roles`.
  - **Not stated** (experience or location missing) → kept, with lower score and a reason like "experience not stated".
- Score 0–100 = stack overlap 50 + role 20 + experience fit 20 + location 10 (half credit when not stated). Weights in one config object.
- Matched with an email → `matched`. Matched without an email → `no_email` (Apply manually list, with the job card link if there is one).
- `min_score` (025): a role that passes every rule but scores below it doesn't fit. Contract / freelance jobs that fit → `contract`.

**009 — Verified models** ✅ built
- Defaults verified with live calls: Gemini `gemini-3.5-flash-lite`, Groq `openai/gpt-oss-120b`. `llm:check -- --call` makes one test call per provider. (009 also added a paid OpenAI provider; removed in 011 at the owner's request.)

**010 — Per-role extraction + review UI + replay** ✅ built
- Found on the first real run: job-list posts (one post, many roles) were dropped because of one line ("(Intern)", "sales"), or judged on one role. Now the LLM returns `roles[]` (each with its own experience, location, stack, apply link and `email_refs` to numbered `[EMAILn]` placeholders), the rules check every role, and the post is kept if **any** role fits; the best fitting role (preferring one with an email) fills the job's main fields. The internship pre-filter skips job lists; internship roles are dropped one by one.
- Prompt: recruiter posts and job lists are job posts even when they open with "Looking for a new opportunity?".
- UI: tabs Matched / Apply manually (sorted by score) / Filtered out / Not a job / Flagged; role table for lists; drop reason at the top of the card; **Re-extract** (one post) and **Wrong?** flag per card; "Re-extract older posts" for pre-010 rows.
- Tests use **dummy posts only** (34-post synthetic suite covering each rule and edge case). `npm run replay` reads your local DB read-only and prints funnel, reasons, LLM usage, flags and a what-if for the current preferences, without copying posts anywhere.

- **Done when:** job posts show correct fields, and every dropped post shows a reason you agree with.

### Phase 3 — Draft + review + send (days 7–10)
Owner decisions are in `docs/012-drafts-and-review.md`.

**012 — Drafts + review page** ✅ built
- **Template:** `profile/email.yaml` holds the owner's own email format with `{{placeholders}}`, several resumes as Google Drive **links** (no PDF attachment), each with `match` words, and the signature title.
- **What the LLM writes:** only `{{intro}}` and `{{highlights}}`. It sees `profile.md` without Contact and with the name masked, plus the role's extracted facts; never the post, author or emails.
- **What the app fills in:** the greeting (since 021: the first name in the HR email address, else "Hi,"), the resume link and stack line (best `match`), and the signature (name, title, phone from profile.md Contact).
- **Claim check:** stack terms and numbers not in profile.md are flagged on the card.
- **When drafts are made:** when you **Accept** a post on Posts (025), and at the end of a Process run for accepted posts still without one (best role, that role's own email). Before 025 every Matched post was drafted automatically. A job list's other fitting roles can be drafted one by one if their address differs.
- **Re-contact rule:** an address emailed or approved within `recontact_after_days` → `skipped`, with no LLM call; Approve re-checks it.
- **Drafts page:** To review / Approved / Skipped / Rejected. Edit To, resume, subject and body; Approve / Reject / Regenerate (with a hint) / Back to review.

**013 — Send + Apply-manually notes** ✅ built (live Gmail send pending the owner's app password)
- **Sending:** Nodemailer → Gmail SMTP (465/TLS) with an app password, From = the profile.md address (must equal `GMAIL_USER`, else blocked).
  - Approve = queued. A 15 s tick sends one email at a time, only Mon–Fri 09:30–18:30 IST (`send.days/hours/timezone`), under `daily_cap`, and a random `gap_seconds` apart.
  - The re-contact rule is re-checked just before sending. **Pause** is kept in the DB.
- **Dry run** (`dry_run: true`): emails go to the owner as `[DRY RUN → hr@…]` and the draft becomes `test_sent` (final). **Send for real** re-queues it.
- **Real send:** `sent` + `contacts` updated (Gmail keeps it in Sent).
- **Failures:** wrong password / Gmail quota → paused; network/4xx → retry in 5 min (3 tries); other 5xx → `failed` (Retry button).
- **Never twice:** a draft found `sending` at startup becomes `failed` ("check your Sent folder"), never resent.
- **Apply manually:** **Write note** (on click, 1 LLM call) → 2–3 sentences + the best-fit resume link, editable, Copy, Regenerate, **Mark applied**.
- **Done when:** the first real approved email arrives and appears in your Gmail Sent folder.

**015 — Only posts from the last 7 days** ✅ built
- `max_post_age_days: 7` in preferences.yaml. A free server pre-filter reads the extension's LinkedIn label ("3d", "1w", "8mo"), relative to capture time.
- Posts with an age ≥ 7 days are dropped (so "1w" is dropped); posts with no label are kept.
- Unsent drafts of posts that stop matching move to Rejected with the reason.

### Phase 4 — Replies, follow-ups, stats, settings (week 3+) ✅ built (docs 014, 016–018)
Re-scoped with the owner on 2026-11-16. Getting interviews comes before beginner polish.

**014 — Reply tracking** ✅ built (live check pending the owner's Gmail setup)
- Reads Gmail over IMAP: read-only, same app password, **only when the owner clicks "Check now"**.
- Only looks at messages **from** addresses we emailed (matched by `In-Reply-To`/`References` to our `message_id`, or by sender address).
- The draft is marked **Replied**, with a snippet. The owner tags the outcome: interview / rejected / other.
- No LLM: nothing from the inbox leaves the laptop.
- How it works: the Gmail thread of each sent email (found by its Message-ID, cached as `drafts.thread_id`), plus messages from the HR address in a new thread. Only matching messages are fetched; a ≤ 600-char snippet with quoted history removed is stored in `replies`.
- Auto-replies are shown but don't count as Replied. Bounces set the outcome to `bounced`.

**016 — Follow-ups** ✅ built
- **When:** 5 working days (the send window's days) after a real email with no reply and no outcome tag, one follow-up is drafted from the owner's template in `email.yaml` (`followup:`, no LLM). Drafting runs on Drafts page load and every 10 min.
- **How it's sent:** reviewed in To review, then the same queue, hours, cap and dry run. Subject `Re: <subject>` with `In-Reply-To`/`References` = the first email's Message-ID, so it's the same Gmail thread.
- **Reply guard:** just before sending, the sender reads only that thread + that HR address (read-only).
  - A reply or bounce → `skipped`.
  - Gmail unreadable → held for 5 min, never sent blind.
- **Rules:** the 30-day re-contact rule doesn't apply to it. Re-apply / post filters never retire it. One per email (unique index).
- **Schema:** v8 rebuilds `drafts` (kind, parent_id; UNIQUE(post_id, role_index, kind)).

**017 — Stats page** ✅ built
- **Stats tab** (7 / 30 / 90 days / All), computed on request from the local DB:
  - tiles: sent, reply rate, interviews, follow-ups and replies after one, bounces, applied manually
  - a funnel for one cohort (posts captured in the range): captured → pre-filter → job → fit → email → drafted → sent → replied → interview
  - per-day bars: emails (first / follow-up), posts captured, LLM calls by provider
  - tables: replies per resume, top drop reasons (shared with `npm run replay`), LLM calls by task + today's budget
- **Counting rules:** only real sends count; dry-run tests are shown apart.
- **Charts:** hand-written SVG following the dataviz method. Validated series colors for light/dark, hover tooltips, a table view.

**018 — Settings in the UI + first-run wizard** ✅ built
- **Setup page editors:** `profile.md` and `email.yaml` as text with a live check; `preferences.yaml` as a form.
  - The form rewrites only the changed lines, so comments and alignment stay. Unusual layouts fall back to the YAML Document API.
  - Saving is refused when the YAML is broken. Writes are atomic with mode 600; the last 10 versions are kept in `profile/.backups/`.
- **Keys and the Gmail app password are never typed in the browser:** the UI shows set / not set, the `.env` lines to add, and free Test buttons (list models; IMAP login).
- **Wizard (`#/welcome`):** keys → profile → preferences → email & resumes → Gmail → done. It opens on first run when setup is incomplete, unless it was finished or skipped in this browser.
- **`resume.pdf` is optional now** (emails link Drive resumes since 012). "Ready" = profile + preferences.

**019 — Slate UI** ✅ built
- **Look:** Slate theme (light only, owner's pick from the redesign mock-up), with Inter / Space Grotesk bundled locally (no Google Fonts request). Soft pills, 16 px cards, 44 px primary buttons.
- **Layout:** a side menu with live counts and the dry-run notice.
- **Today home page** (`GET /api/today`): action cards, this week's funnel, up next, recent activity in plain words.
- **Drafts** as a two-pane review with J/K/A/R keys. **Posts** as compact rows that expand into the full card.

**020 — Fresh start + Guide** ✅ built
- **`npm run db:reset`:** moves the DB to `data/backups/` (never erases it); refuses while the API is running.
- **Guide page:** the real end-to-end test as 11 steps that tick themselves from the DB (`/api/today` → `progress`).

**021 — HR phones, greeting from the HR email, bold, new summary** ✅ built
- **Phones:** `posts.phones` (migration v9, filled at ingest + a startup backfill). Tap-to-call on posts and drafts (the Phone tab became a pipeline result in 022). Still masked before any LLM call.
- **Greeting:** from the HR address (`priya.sharma@` → Priya); generic, company, tech or initial-plus-surname addresses → "Hi,". Never the LinkedIn poster.
- **Bold:** `**text**` in templates and drafts; sent as HTML + plain text. The LLM may bold 2–3 key phrases. A preview on the draft card.
- **Signature** is name, title, phone. Per-resume `stack:` fills `{{resume_stack}}`.

**022 — Phone leads** ✅ built
- A fitting post with an HR phone gets the status **`phone`** (Posts → 📞 Phone): email only → Matched; phone only or phone + email → Phone; neither → Apply manually.
- Phone + email posts still get an email draft (call *and* email). Phone-only posts get none.
- Older matched / Apply-manually posts with a phone move to Phone once at startup (`phone_lead` event).

**023 — Following the post's instructions; minimum experience** ✅ built
- **Extraction** (same LLM call) also returns:
  - each role's `nice_to_have[]` (good to have / preferred / a plus)
  - the post's `apply`: instructions, an exact subject format, and the details applicants must include
- **Drafting** (same LLM call) also returns:
  - the resume that fits the whole post (required stack, then good to have)
  - the subject in the post's format
  - an answer for each requested detail
  - notes on instructions the email can't follow
- **Details:** values come from `email.yaml` `details:` (only the labels go to the LLM) or from facts in the profile / post. Unknown values become `[FILL IN]`: the draft is listed under **Drafts → Needs details**, and Approve is refused until each one is replaced.
- **Experience:** the role's **minimum** years must be inside `accept_exp_range`. With [2, 4], "1+" and "0–2" are dropped; "2–5" and "3+" are kept.

**024 — Emailed and Applied tabs** ✅ built
- Posts → Matched / 📞 Phone list only posts still to email. Posts whose email is queued, sent, or skipped (address already emailed recently) are under **✉ Emailed**.
- Apply manually lists only posts not yet applied. Posts marked applied are under **✓ Applied**.
- These are views: the post status is unchanged.

**025 — Accept / Reject, Contract tab, minimum score** ✅ built
- `posts.decision` (migration v11): your **Accept** / **Reject** on a post. Only accepted posts get an email draft. Accept drafts it right away (1 LLM call).
- Posts tabs: Matched / 📞 Phone / **Contract** (not decided) → **Accepted** (email in Drafts) → ✉ Emailed. **Rejected** holds posts you rejected, or whose email you rejected on Drafts.
- New post status `contract`: fits your rules, but it's a contract / C2H / freelance job. It can still be accepted and emailed. Switch it off with `disable_rules: [contract]`.
- `min_score` in preferences.yaml: fitting roles below it are filtered out.
- Drafts card: **Show full post**. The Posts table uses the full window width.

**026 — 📱 Mobile tab, one Filtered out tab** ✅ built
- Accepted 📞 Phone posts with no email (nothing to draft) go to **📱 Mobile** (call them), not Accepted.
- **Filtered out** lists every dropped post (pre-filtered, blocked, not a job, your rules), each row with its reason. Views only; statuses are unchanged.

**027 — Auto search runner** ✅ built, then ❌ removed in 044 (capture only while you scroll)
- `search:` in preferences.yaml: your search strings plus limits. The extension opens each one as a Posts search (by URL, no clicks), scrolls with human-like pacing until about 150 new posts are captured, waits, then moves to the next.
- Limits: 6 queries per run, 2 runs a day, 3 h between runs, active hours only. Pauses on any input from you or a hidden tab. Halts and locks for 24 h on a checkpoint or captcha.
- Start from the popup, or `auto_start: true` to start once you're logged in. Every run, query and halt is logged to `events`.

**Not planned now**
- Component library / tooltip polish.
- Server auto-start: emails send only while `npm run dev` runs during send hours.
- Already done earlier: capture from LinkedIn search result pages.

**Done when:** a reply shows up as Replied with your outcome tag, and an unanswered email gets one follow-up in the same thread.

### Phases 5–9 — Approve list, more sources, tailored resume, Japan, referrals (`docs/029`; 5–7 built)
These are the five phases of the 029 plan, numbered after the four phases above. On 2026-12-09 the owner moved **Japan before referrals** (029 decision 18), so Japan is Phase 8 (040–042) and referrals + skills are Phase 9 (043–044).
- **Phase 5 · Approve list:** 031 ✅ built: one **To approve** list across sources (its bulk Approve / Reject was removed in 037). (030, multiple profiles, was built and then removed in 036.)
- **Phase 6 · More sources:** 032 ✅ built: server sources (Greenhouse / Lever / Ashby company watchlist, optional SerpApi Google Jobs, cross-source dedupe, Fetch all + daily schedule). 033 ✅ built: extension capture of Naukri, Indeed, Wellfound, Instahyre, only on pages you open (no auto-scroll, no server fetching); search snippets upgraded by the job page's full description. Accept works on Apply-manually jobs. (034, reading approved jobs in background tabs, was built and then removed in 036.)
- 035 ✅ built (outside the five phases): experience / location / salary / stack on Posts rows.
- 036 ✅ built: **removed** multiple profiles (030) and the background full-JD reader (034). One person, one database; no job page is opened for you.
- 037 ✅ built: compact Posts rows with highlighted source / experience / location / salary / stack; bulk Approve / Reject removed. 
- **Phase 7 · Claude + resume:** 038 ✅ built: the server runs `claude -p` (your Claude Code login, **no tools**) through a prepare queue with daily caps (the Gemini fallback was removed in 045); a snippet-only job waits there until you open it. 039 ✅ built: `resume.yaml` is the source of truth (from your three resumes) → reorder / cut / reword only + claim check → one-page PDF (headless Chrome), attached to the email once you set `checked: true`.
- **Phase 8 · Japan (040–041 built):** 040 ✅ built: Japan Dev (server: sitemap → new fitting job pages → JobPosting + Japanese level / visa / apply from abroad / yen salary in the job text) + TokyoDev (extension, pages you open) + Google Jobs `gl=jp`. 041 ✅ built: separate Japan and India preferences in Setup (`countries:` + a `japan:` block: roles, locations, experience range, minimum score and salary), each job's country stored in `posts.country` (plain code), Japanese level and visa **shown** on each job (never filtered), jobs that need you to already live in Japan dropped (can be turned off), "Outside India" → "Outside your countries", and an **All / Japan / India switch** on the Posts tabs (no ranking). The Japanese-format resume planned as 042 became **048–049** (Phase 11 below), with the owner's 2026-12-14 decisions replacing 042's (every Japan job, not only those that ask; details edited in YAML, not a Setup form).
- **Phase 9 · Referrals + skills:** 051+ (renumbered by 042, then by 048–050): company research + 3–5 referral people per approved job (LinkedIn links, copy-paste messages; Japanese versions for Japanese companies). then Claude Code skills `/apply-help`, `/reply`, `/skill-gaps` (`/research` and `/tailor` are built into the pipeline instead).
- **Phase 10 · Simplify (042):** clear server modules (043 ✅ built), extension captures only while you scroll (044 ✅ built), skill files with `screen-jobs` on Gemini → Groq batched 10 per call and `draft-email` / `tailor-resume` on Claude with no fallback, Ollama removed, SerpApi kept (045 ✅ built), a three-screen UI **Inbox → Ready → Settings** with a right-side drawer for Today / Stats / Guide, Posts and Drafts pages removed, processing still manual (046 ✅ built), then the `find-companies` skill: Claude with WebSearch + WebFetch only suggests Greenhouse / Lever / Ashby boards, the server checks each one, you Add or Dismiss (047 ✅ built). Japanese resume, referrals and the other skills are 048+.
- **Phase 11 · Japanese resume (048–049)** ✅ built — handover: `docs/japan-phase-handover.md`. Owner decisions (2026-12-14): Japanese documents for **every Japan job**; Japan emails attach **all three** PDFs (履歴書 + 職務経歴書 + English resume); the email text is in **Japanese and English**; details edited in `profile/resume_ja.yaml` + `profile/photo.jpg` (gitignored); split into two PRs. Birth date, address, phone, email, photo and name never go to an LLM.
  - 048 ✅ built: `resume_ja.yaml` + photo → 履歴書 and 職務経歴書 PDFs in the layout of the owner's reference files (headless Chrome, Noto CJK JP), unfinished fields (【…】, 要記入, 要確認, 作成メモ) listed and marked red, date / age / 約N年Nか月 computed when printed, previews + editor on Settings → Profile.
  - 049 ✅ built: `tailor-resume-ja` skill (one Claude run for both documents: company line for 志望動機, 自己PR, 職務要約, 実績 order + an English translation for review only), claim check on the Japanese texts, `prepare_queue.ja_state` / `ja_error` / `ja_note` (v17), two `tailored_resumes` rows (`rirekisho`, `shokumu`), three attachments (履歴書, 職務経歴書, English resume; English only when `resume_ja.yaml` wasn't ready), bilingual email (`subject_ja` / `body_ja`, Japanese first; `intro_ja` / `highlights_ja` from the same draft run), Ready card section with an English toggle, Use base / Use it anyway / Regenerate, download links on Apply-manually Japan jobs. A Japan job costs 3 Claude runs.
  - 050 ✅ built: English CV + choosing what to attach. Owner decisions (2026-12-16): Japan jobs offer 履歴書, 職務経歴書, English resume (no English CV); other jobs English resume + English CV; all ticked by default; only ticked documents are tailored, on accept; preview, then approve; at least one tick; one CV, no page limit. `profile/cv.yaml` (gitignored) + preview on Settings → Profile; `tailor-cv` skill (summary, up to 4 highlights, project order, up to 3 about-me points; facts never rewritten) + claim check; `attach_choice` table and `prepare_queue.cv_state` / `cv_error` / `cv_note` (v18); `tailored_resumes` kind `cv_en`; the email's attachment sentence names the ticked documents and follows a tick change; Ready / Apply-manually cards get the ticks and a CV box. Jobs accepted before 050 keep 049's behaviour.
- **Phase 9 renumbered:** referrals are 051, then `reply-help`, `skill-gaps`.
- **Later:** (after 051+) Hunter.io work emails for referral people; referral emails go through Drafts → approve → send.
- Still never: automatic LinkedIn actions (connect, message, open profiles by script) or auto-applying on portals.

---

## 8. From interview-helper (friend's project)

**Reuse:** one file per API route, all prompts in one file, a per-task model config table, cheap gate before the expensive model, structured `events` log, replay suite of real cases before changing prompts.

**Drop or change:** Next.js → Express + React (Vite); AWS Bedrock (paid) → Gemini/Groq/Ollama; `NEXT_PUBLIC_*` secrets (visible in the browser) → server-only `.env`; JSON file DB → SQLite; streaming UI and AssemblyAI → not needed.

---

## 9. Risks and guards

| Risk | Guard |
|---|---|
| LinkedIn changes its HTML | Selectors in one file with backups, stable hooks only (never hashed classes). Popup warns when posts parse without text. `extension/test/parse.test.html` to re-verify. |
| LinkedIn terms of service | Reading the page you're viewing is low risk but not zero. The extension never scrolls by itself (the 027 runner was removed in 044), and never clicks, connects or messages. Only email leaves the tool. |
| Post text cut off at "…more" | Full text is often already in the DOM. Otherwise mark `parse_quality=truncated`; expand it by hand if it looks good. |
| Email only in an image or comment | Out of scope for v1 → Apply manually list. |
| LLM invents an email or skill | Emails come only from a regex over the post text (they're masked before the LLM sees the text). The LLM writes only two slots of your template, from `profile.md` alone; stack terms and numbers not in `profile.md` are flagged on the card. You review every draft. |
| Gmail spam flags | 25 a day or fewer, 60–120 s apart, plain text, personalized, no repeat recipient within 30 days. |
| A free tier gets cut | Gateway falls back to the next provider. Claude work (drafts, resumes) waits while Claude is paused or past its daily limit. |

---

## 10. Working rules

- Every change gets a doc in `docs/` named `NNN-short-description.md` (zero-padded index, e.g. `002-phase-1-setup.md`), written **before** implementing.
- Update the doc when the change is finished (what was done, how to test, open questions).
