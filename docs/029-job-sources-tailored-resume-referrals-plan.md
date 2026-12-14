# 029 — Plan: more job sources, approve jobs, tailored resume PDF, referral finder, Claude Code, Japan

## Owner request (2026-11-26)
> More job sources (Naukri, Instahyre, Wellfound, and Japan sites like TokyoDev; I prefer jobs in Japan over India).
> Scrape from all of them the fastest way, filter by my preferences, I approve jobs. For approved jobs: draft the
> email, tailor the resume to the JD and attach it, and find relevant people at the company so I can ask them for
> a referral (I send those myself). I approve the emails, then they are sent.
> Also: Claude Code skills `/research`, `/tailor`, `/apply-help`, `/reply`, `/skill-gaps`.
> Reference: https://notes.roadsidecoder.com/notes/claude-code-job-hunting-agents

Follow-up (same day): build the Japan work **last**, split the work into **5 phases**, Hunter.io moves to a later
phase, and a **Japanese-format resume** is needed.

**Changed 2026-12-09** (decision 18): Japan is now built **before** referrals + skills. Japan is Phase 4
(040–042), referrals + skills are Phase 5 (043–044). In `PLAN.md` these are Phases 8 and 9.

**Updated 2026-12-05** for changes 035–037 (see [What changed](#what-changed-since-the-first-plan)).

This doc is the **plan** for the whole feature. Each change below gets its own doc (030 onward) when it's built.

## Where we are
| Phase | State |
|---|---|
| 1. Approve list | ✅ built (031) |
| 2. More sources | ✅ built (032, 033) |
| 3. Claude + tailored resume | ✅ built (038, 039) |
| 4. Japan | **in progress**: 040 ✅, 041 ✅ built; 042 next |
| 5. Referrals + skills | planned (043, 044) |
| Later | Hunter.io (045) |

## What changed since the first plan
| Change | Date | What it means for this plan |
|---|---|---|
| **035** job details on Posts rows | 2026-12-05 | Experience, location, salary and stack show on every row. Took a number, so later changes moved up. |
| **036** removed multiple profiles (030) and the background full-JD reader (034) | 2026-12-05 | One person, one database (`data/hireloop.db`), one set of files in `profile/` and secrets in `server/.env`. No job page is ever opened for you. |
| **037** compact Posts rows; removed bulk Approve / Reject (from 031) | 2026-12-05 | You approve one job at a time. Rows show source, experience, location, salary and stack on one line. The unused profile data was deleted. |

## What we take from the reference (and what we don't)
The reference runs six Claude Code agents in a Discord room (scout, research, resume, email, linkedin, prep) over a
folder of `jobs/<company>-<role>/` files. It pulls jobs from **APIs only** (JSearch, SerpApi Google Jobs, the public
Greenhouse / Lever / Ashby APIs), finds people through **web search snippets** (never opens linkedin.com), tailors an
**HTML resume → one-page PDF with puppeteer** with a strict "never add a skill, number or employer" rule, and
**sends nothing**: it builds Gmail compose links.

HireLoop already has what the reference lacks (capture of LinkedIn posts, rule filter and score, approval UI, a
throttled Gmail sender, reply tracking, follow-ups). So we **don't** copy the Discord setup. We take:
- the job APIs + ATS APIs as server-side sources,
- the people-finding method (web search snippets, GitHub org, engineering blog; "not confirmed" when unsure),
- the resume rules (reorder / cut / reword only, one page, "what changed" + gaps),
- Claude Code as the worker for the low-volume, high-value steps (research, people, resume).

## Goal
One flow for every source:

```
 SOURCES                         SERVER (free LLMs: Gemini/Groq)          YOU            CLAUDE (your Pro plan)                     YOU          SERVER
 LinkedIn posts (extension) ┐
 Naukri / Indeed /          │                                                       ┌► research company (web)
   Wellfound / Instahyre    ├─► dedupe ─► extract ─► rules + score ─► To approve ───┤► find 3–5 people + referral messages ─► Review ─► Send email
   pages you open (ext.)    │   (one jobs list,                         [Accept]    ├► tailor resume → PDF (EN, or JA forms)  email + PDF  with PDF
 Greenhouse/Lever/Ashby     │    any source)                                        └─► (server) email draft, PDF attached    [Approve]    attached
   company watchlist (API)  │                                                                                                       people ─► you send referral
 Google Jobs (SerpApi, opt.)│                                                                                                                 messages on LinkedIn
 Japan Dev (server fetch)   ┘                                                                                                                 yourself, mark "sent"
```

Two engines, each doing what it is good at:

| Engine | Does | Why |
|---|---|---|
| **Server + Gemini/Groq** (as today) | extract, filter, score, email text | High volume (hundreds of jobs a day), free tiers, already built. |
| **Claude Code (Pro plan)**, run headless by the server with `claude -p` | company research, people finding, resume tailoring | Few jobs a day (only accepted ones), needs **web search** and careful writing. Gemini/Groq have no reliable free web search. |

The Claude step is optional per run: if Claude isn't installed, is out of usage, or is turned off, the server falls
back to tailoring with Gemini and skips people finding (the job shows "people: not searched").

## Decisions (owner)
Numbers are kept from the first plan; superseded ones are struck through.

1. Naukri / Indeed / Instahyre / Wellfound: **capture only pages you open** (extension). No auto-scroll on them.
2. **Claude Code via Pro** (`claude -p`) runs research, people finding and resume tailoring.
3. ~~Two job seekers (you and a friend), one HireLoop with two profiles.~~ Replaced by 12.
4. Referrals: **LinkedIn links + copy-paste messages** for now. **Hunter.io** work emails come in a later phase.
5. India jobs stay wanted. ~~Once the Japan phase is built, Japan jobs rank above India jobs.~~ No ranking (decision 20).
6. A **Japanese-format resume** is needed (Phase 4, 042).
7. Addresses that can't be verified are never emailed unless you tick "send anyway" (recommended default, accepted).
8. ~~**Japan work is built last** (Phase 5).~~ Replaced by 18.
9. Skills: only `/apply-help`, `/reply` and `/skill-gaps` are built (see "Are the skills still needed?").
10. 履歴書 personal details (photo, birth date, address) are **filled in from local profile files**.
11. ~~Japanese documents for both profiles.~~ They're made for you.
12. (2026-12-05) **One person** for now. No profiles.
13. (2026-12-05) **No job page is opened for you.** You accept first, then open a job yourself to read its full
    description.
14. (2026-12-05) **One decision at a time.** No bulk Approve / Reject.
15. (2026-12-05) Emails **attach the tailored resume PDF**. No resume links.
16. (2026-12-05) The current resumes are the **three Drive links in `profile/email.yaml`** (Full stack AI, Full stack,
    Backend + AI). `profile/resume.pdf` is outdated.
17. (2026-12-05) The **ERP RAG chatbot bullet** (in `profile.md`, missing from the three current resumes) goes into
    `resume.yaml`: "Built a production RAG chatbot using OpenAI embeddings and pgvector to answer business queries over
    ERP reports and ledgers."
18. (2026-12-09) **Japan before referrals.** Japan (040–042) is built first, then referrals + skills (043–044).
    Hunter.io stays last (045).
19. (2026-12-09) **Japanese level and visa are shown, never filtered.** Every job shows its Japanese level and
    whether it sponsors a visa; no job is dropped for either.
20. (2026-12-09) **No country ranking.** A **Japan / India** switch on the Posts tabs shows only that country's jobs
    (plus **All**, decision 23).
21. (2026-12-09) **Separate preferences per country.** Setup gets a Japan section like the India one (roles,
    locations, experience range, salary, …); each job is checked against its own country's section.
22. (2026-12-09) The 履歴書 personal details and photo are **filled in on the Setup page** (saved to gitignored
    `profile/` files). Japanese documents are made **only for Japanese jobs that ask for them**.
23. (2026-12-09) Jobs that need you to **already live in Japan** are dropped (a checkbox in the Japan section turns
    this off). The country switch has three choices: **All / Japan / India**.

For Japan you apply from abroad. Japanese level and visa sponsorship are shown on each job, not filtered (decision 19).

## Are the skills still needed?
After phases 1–5, HireLoop does the automatic part on its own for every job you approve. So:

| Skill | Still needed? | Why |
|---|---|---|
| `/research <company>` | **No** | Phase 5 researches every approved job's company and shows it on the card. A **Research again** button covers the rare deeper look. |
| `/tailor <post>` | **No** | Phase 3 tailors every resume. The card has **Regenerate with a note** ("lead with the payments project"), which covers what an interactive session would do. |
| `/apply-help <post>` | **Yes** | Nothing in the pipeline fills application forms. Most portal and Japan jobs have no HR email, only an apply form. |
| `/reply <draft>` | **Yes** | HireLoop tracks replies (014) but doesn't write your answer to an HR reply. |
| `/skill-gaps` | **Yes** | Nothing looks across all jobs to show what you're missing. |

## Scope

### Phase 1 — Approve list ✅ built
- **031 Jobs to approve:** **Posts → To approve** lists every job you can still accept, from every source, best score
  first. Accept / Reject per job (builds on 025). Its bulk Approve / Reject was removed in 037.
- ~~030 Profiles~~: built, removed in 036.

### Phase 2 — More job sources (non-Japan) ✅ built
**032 Server sources**

| Source | How it's read | Notes |
|---|---|---|
| **Greenhouse / Lever / Ashby** | **server fetcher** over a `watchlist:` of companies (public JSON APIs, no key) | Fastest, full JD, allowed by design. |
| **Google Jobs via SerpApi** (optional key, free 250 searches/month) | **server fetcher**, `gl=in` (later also `gl=jp`) | Covers many sites without opening them. |

- Every source writes into the same `posts` table, so filtering, scoring, the UI, events and replay work unchanged.
- Listing sources skip the keyword gate (they're always job posts). Structured fields from the APIs are used
  directly; the LLM only fills what's missing (experience, stack).
- **Cross-source dedupe**: same company + normalized title + city = one job, with every source link kept.
- **Fetch jobs now** button + daily schedule (`sources.fetch_at`). Each source logs `source_fetch_done` to `events`.

**033 Extension capture: Naukri, Indeed, Wellfound, Instahyre**
- The extension reads search-result and job pages **you open**, the same way it reads LinkedIn (decision 1).
- No server fetching and no auto-scroll on these sites: they have login walls and bot protection, and their terms forbid
  automated access.
- A job read only from a search list is **snippet only**. **Open to read full JD** opens the page; the extension reads
  it and the full description replaces the snippet (decision 13).
- Per-site selectors in `extension/selectors.js` (project rule).

**035 / 037 Posts rows:** one line per job with source, experience, location, salary and tech stack.

~~034 Full JD of approved jobs in background tabs~~: built, removed in 036.

### Phase 3 — Claude worker + tailored resume PDF
**038 Claude worker**
```
claude -p "<prompt: job JSON + resume.yaml + rules>" \
  --allowedTools "WebSearch WebFetch" --output-format json --max-turns 15 --model <set in .env>
```
- Spawned by a **Prepare queue** in the server: accepted jobs wait there, run at most `CLAUDE_CONCURRENCY` (default 1)
  at a time and `CLAUDE_DAILY_JOBS` (default 15) a day, so Pro usage lasts. Each run is logged
  (`claude_run`: job, seconds, ok/error) to `events`.
- Uses your installed Claude Code login, no API key in the project. **Needed first:** the `claude` command installed
  and logged in on the machine that runs the server.
- **Snippet-only jobs wait.** A resume can't be tailored to a one-line snippet, and nothing opens pages for you
  (decision 13). Such a job sits in the queue as **needs full JD** until you open it; then it runs by itself.
- Web pages are untrusted: the prompt says text from pages is information, not instructions, and Claude has no tool
  that can change anything. The server validates every result with Zod.
- Exact CLI flags are checked against the installed `claude --help` when this is built.
- Fallback: out of usage / not installed → Gemini does the resume; research and people are skipped.

**039 Tailored resume PDF, attached**
- `profile/resume.yaml` (gitignored, `resume.example.yaml` committed): the **source of truth**: summary, each job
  with bullet ids, projects, skills, education. Built once from your **three current resumes** (decision 16): all their
  facts and bullets go in one source, and each resume becomes a **variant** (its summary, skill order and bullets).
  You check the file before it's used. `profile/resume.pdf` isn't a source.
- Tailoring starts from the variant that fits the job (today's `match` words in `email.yaml`).
- For each approved job, Claude (or Gemini) returns **only choices over the source**: which bullets, in what order,
  reworded text per bullet id, summary line, skill order.
- **Claim check** (extends 012's): every number, skill, title and employer in the output must exist in `resume.yaml`.
  Anything else is flagged and the resume waits for you.
- Rendered on the server: `server/src/resume/template.html` → PDF with headless Chromium (Playwright), A4, **one page**
  (if longer: drop the lowest-ranked bullets and render again). Saved to `data/resumes/<post>-<role>/`.
- Review card shows the PDF, "what changed" (up to 6 bullets) and **gaps** (JD requirements you don't have).
  Buttons: **Regenerate with a note**, Use base resume, Edit.
- The sender **attaches the PDF** (nodemailer); the `{{resume_link}}` line leaves the email template (decision 15).
  If no tailored PDF is ready, the draft waits under Needs details: it's never sent with a link or without a resume.
- Jobs with **no email**: the card gives the apply link, **Download tailored PDF** and Mark applied (024).

### Phase 4 — Japan
**040 Japan sources**

| Source | How it's read | Notes |
|---|---|---|
| **Japan Dev** (japan-dev.com) | **server fetcher**: listing pages → job pages → JobPosting JSON-LD (title, company, salary JPY, location, apply-from-abroad, Japanese requirement) | robots.txt allows `/jobs`. Polite: 1 request every 2–4 s, at most once a day, honest User-Agent. |
| **TokyoDev** | **extension capture** of pages you open (the server gets HTTP 403, checked again 2026-12-09) | Like Naukri: read only, never opened by the extension. Added to the job-site list in `CLAUDE.md`. |
| SerpApi | add `gl=jp` queries | — |
| ATS watchlist | add Tokyo companies found through Japan Dev / TokyoDev apply links | — |

**041 Country preferences + Japan / India switch** (decisions 19–21)
- **Setup → Preferences** gets a **Japan** section with the same job filters as today's (which become the **India**
  section): roles, locations, must mention, drop if mentioning, experience range, minimum score, minimum salary
  (LPA for India, JPY a year for Japan). Shared by both: your experience, post age, blocked authors, built-in rules,
  sending limits.
```yaml
countries: [india, japan]            # which countries you want jobs from (no ranking)
# India: the existing top-level fields (roles, locations, accept_exp_range, …) + min_salary_lpa
japan:
  roles: [backend, full stack]
  locations: [tokyo, remote]
  accept_exp_range: [0, 5]
  must_have_any: []
  avoid: []
  min_score: 0
  min_salary_jpy: 6000000            # only checked when a salary is listed
  drop_residents_only: true          # drop jobs that need you to already live in Japan (decision 23)
```
- Each job gets a `country` (from the source's data, else the extraction) and is checked against that country's
  section. Jobs in other countries are still dropped by the location rule ("Outside your countries").
- **Shown, not filtered:** Japanese level (none / N5–N1 / business / fluent / not stated) and visa sponsorship
  (yes / no / not stated) are badges on the Posts row and card. No rule drops a job for them.
- **All / Japan / India switch** above the Posts tabs: pick a country and every tab (To approve, Matched, …) shows
  only that country's jobs, with counts to match. All shows both.
- **Dropped:** jobs that need you to already live in Japan ("residents only", "must be in Japan"), unless you
  untick `drop_residents_only` (decision 23).
- New job fields: `country`, `japanese_level`, `visa_sponsorship`, `apply_from_abroad`, `salary_min/max/currency`.
  *(As built, `docs/041`: only `posts.country` is stored. The Japanese level, visa, apply-from-abroad and yearly salary
  are read from the job text on the fly, like the salary in 035, so jobs already stored get them too.)*
- The extraction prompt stops assuming "a developer in India".

**042 Japanese-format resume**
> **Replaced (2026-12-14)** by `docs/048` (built) and `docs/049` (next); see `docs/japan-phase-handover.md`.
> The design below is kept as history; where it differs (only jobs that ask, a Setup form), 048/049 win.

Japanese companies usually ask for two documents:
- **職務経歴書 (shokumu keirekisho, career history)**: free format, A4, 1–2 pages, in Japanese. Sections: 職務要約
  (summary), 職務経歴 (each company: period, role, 業務内容 work, 実績 results), 活かせる経験・知識・技術 (skills),
  資格 (certificates), 自己PR (self-PR). **Tailored per job** by Claude from `resume.yaml`, with the same
  claim check (company names map through `resume_ja.yaml`, so katakana names aren't flagged).
- **履歴書 (rirekisho)**: the standard grid form. Personal data is **filled in from local files** (decision 10):
  `profile/resume_ja.yaml` (name + furigana, birth date, address, contact, education and work history by
  year/month, licenses) and `profile/photo.jpg` (3 × 4 cm ID photo), both **filled in on the Setup page**
  (decision 22). These never go to an LLM.
  Only 志望動機 (why this company) and 本人希望記入欄 (requests) change per job. A missing field is flagged on the
  card and the draft waits under Needs details (like 012's `[FILL IN]`).
- You list no Japanese, so 自己PR and 志望動機 still come out in Japanese, and the 資格 section doesn't claim any JLPT
  level your files don't list.
- Both are rendered to PDF with 039's headless Chrome renderer; the server needs a Japanese font (Noto Sans/Serif JP),
  which the setup checks.
- When they're used: **only for Japanese jobs that ask for them** (decision 22): the job is in Japanese, needs
  Japanese, or the post asks for a 履歴書 / 職務経歴書. Those emails attach 履歴書 + 職務経歴書 + the English resume
  (`attach_english: true` by default). Other Japan jobs get the English resume only.
- Review: the card shows the Japanese text with an **English translation** toggle (Claude returns both), so you can
  check it even if you don't read Japanese well.
- The emails for these jobs can use a Japanese template (`email.yaml` → `body_ja`), with a standard business greeting
  and closing.

### Phase 5 — Research, referral people, skills
**043 Company research + referral people (LinkedIn only)**
- Claude, with only WebSearch and WebFetch, per accepted job:
  - `research`: what they build, size and stage, stack, 2 recent news items, how they hire (short markdown).
  - `people`: 3–5 engineers / engineering managers / recruiters, found via search snippets
    (`site:linkedin.com/in "<company>" "backend engineer"`), the company GitHub org, engineering blog authors, talks.
    **Never opens linkedin.com.** Each person: name, title, profile URL, source URL, `confirmed` (the snippet shows
    they work there now) or `not confirmed`.
  - `messages`: per person a connection note (≤ 300 chars) and a referral ask (≤ 100 words) that names the role and
    one real detail from the research. English by default; a Japanese version for Japanese companies (Japan is
    built by then).
- Research is cached per company for 30 days, so two jobs at one company cost one search.
- Review card: research, **Research again**, and the people list with **Copy note / Copy message / Open profile**
  buttons and a status per person (`to send → sent → replied → referred / no response`). You send everything on
  LinkedIn yourself (project rule: no LinkedIn automation).

**044 Claude Code skills**
In `.claude/skills/`, reading the DB **read-only** through a small `npm run hl -- <cmd>` CLI (no direct SQL by Claude):
- `/apply-help <post>`: answers for application forms (why this company, notice period, expected CTC, visa status) and a
  cover letter, from profile.md and email.yaml details.
- `/reply <draft>`: reads an HR reply (014) and drafts your answer (scheduling, CTC, documents). You send it.
- `/skill-gaps`: stack counts across all matched and accepted jobs vs your resume → top gaps and a 2-week learning plan.
- `.claude/settings.json`: allow `npm run hl`, WebSearch, WebFetch; **deny** reading `server/.env` and `profile/**/*.pdf`.

### Later phase (not in phases 1–5)
**045 Hunter.io work emails for referral people** (decision 4)
- Free tier, 50 credits a month per account; signing up needs a work email.
- Per company: 1 `domain-search`, then `email-finder` / `email-verifier` for at most 3 people. Results cached per
  company.
- Budget guard: `hunter.monthly_credits` (default 50) and `per_company` (default 4). When used up, people still get
  LinkedIn links.
- Email status: ✅ verified · ⚠ accept-all / unconfirmed · — none. Only ✅ emails get a draft unless you tick
  "send anyway" (decision 7).
- A person with an email gets a **referral email draft** (≤ 120 words, tailored PDF attached) in Drafts under
  **Referrals**: same approve → throttled send → reply tracking → one follow-up, same recontact rule, at most 2 referral
  emails per company.
- Secret: `HUNTER_API_KEY` in `server/.env`.
- Phase 5 stores people in a table that already has email columns, so adding this later needs no data rebuild.

### Out (not doing)
- Opening job pages by script, or reading them in background tabs.
- Server-side fetching of Naukri, Indeed, Instahyre, Wellfound or LinkedIn (terms + bot protection), headless logins, proxies.
- Any automatic LinkedIn action: no connect, no message, no opening profiles by script. Referral messages are copy-paste.
- Auto-applying on job portals or filling their forms.
- `/research` and `/tailor` skills (built into the pipeline instead).
- Discord / multi-agent room from the reference.

## Data model (new migrations)
One database, `data/hireloop.db`. Built so far: source values and `source_links` on `posts` (032), `source_runs`
(v13, 036). Still to add:
```
prepare_queue     post_id + role_index UNIQUE, state (waiting_jd|queued|running|done|failed), steps(json),
                  attempts, error                                                                    ← 038
tailored_resumes  post_id + role_index + kind UNIQUE, kind (resume_en|shokumu_ja|rirekisho_ja ← 042),
                  choices(json), changes(json), gaps(json), warnings(json), translation(json, ja only),
                  pdf_path, pages, provider, model, status (pending|ready|needs_review|failed), created_at  ← 039
drafts     + attachments(json: pdf paths)                            ← 039; kind gets 'referral' in 045
companies  id, name, domain, research_md, researched_at, provider    ← 043
people     id, company_id, name, title, profile_url, source_url, confirmed, found_at,
           email, email_status, hunter_confidence (empty until 045)  ← 043
referrals  id, person_id, post_id, note, message, lang, channel (linkedin; email in 045), draft_id,
           status (drafted|sent|replied|referred|no_response), sent_at, updated_at   ← 043
posts      + country (india | japan)                                 ← 041 (as built; the Japan facts and
                                                                         yearly salary are read from the text)
hunter_usage  month, credits_used                                    ← 045
```

## Build order: 5 phases (each change its own doc + branch)
| Phase | Change | Gives you | State |
|---|---|---|---|
| **1. Approve list** | 031 Jobs to approve | Every acceptable job in one list | ✅ |
| **2. More sources** | 032 Server sources · 033 Extension capture (Naukri, Indeed, Wellfound, Instahyre) | India and company-board jobs flowing in | ✅ |
| **3. Claude + resume** | 038 Claude worker (Pro login, queue, limits, fallback) · 039 Tailored resume PDF, attached | Every accepted job's email carries a tailored PDF | ✅ |
| **4. Japan** | 040 Japan Dev + TokyoDev · 041 Country preferences + Japan / India switch · 042 Japanese resume (職務経歴書 + 履歴書) | Japan jobs, filtered for you, with Japanese documents | next |
| **5. Referrals + skills** | 043 Research + referral people (LinkedIn links, copy-paste messages) · 044 Skills `/apply-help /reply /skill-gaps` | People to ask for referrals; help with forms and replies | planned |
| Later | 045 Hunter.io referral emails | Referral asks sent by email after your approval | planned |

038 and 039 are best built back to back: the worker alone shows nothing new. After Phase 3 the core flow works end to
end (accept job → tailored PDF → approve email → sent). Phase 4 adds Japan, Phase 5 adds referrals (decision 18).

## Files touched (expected, still to build)
- `server/src/sources/`: `japandev.ts`, `tokyodev.ts`
- `server/src/claude/` (new): `runner.ts` (spawn `claude -p`, queue, limits), `prompts.ts`, schemas
- `server/src/resume/` (new): `tailor.ts`, `render.ts`, `claim-check.ts`, `template.html`, `shokumu.html`, `rirekisho.html`
- `server/src/pipeline/`: `rules.ts`, `prefilter.ts`, `extract-prompt.ts`, `drafts.ts`, `process.ts`
- `server/src/send/mailer.ts`, `sender.ts` (attachments)
- `server/src/db/migrations.ts`, `server/src/routes/` (prepare, people, resumes)
- `server/src/scripts/hl.ts` (read-only CLI for the skills)
- `client/src/components/`: Review card (PDF, people, research), Settings (Claude, Japan)
- `profile/*.example.*`, `.claude/skills/*`, `.claude/settings.json`, `PLAN.md`, `README.md`

## How to test
- Claude runner: a fake `claude` binary in tests (prints canned JSON, fails, times out) for queue, limits, waiting for
  the full JD, and fallback.
- Resume: the claim check rejects an invented number / skill / employer; render gives one page; Japanese PDFs render
  with the Japanese font.
- Sources: recorded fixtures for Japan Dev / TokyoDev (no live calls in tests); dedupe across sources.
- Filters: dummy Japan and India jobs checked against their own country's preferences; Japanese level and visa
  shown but never dropping a job; the Japan / India switch shows only that country.
- Sender: dry run sends to you with the PDFs attached.
- Manual end to end, per phase: Fetch jobs → accept 3 jobs → review research, people, PDF → dry-run send.

## Risks
| Risk | Guard |
|---|---|
| Pro usage limits run out mid-day | `CLAUDE_DAILY_JOBS`, concurrency 1, research cached per company, Gemini fallback for the resume. |
| Most job-site jobs are snippet only | They wait as **needs full JD** until you open them; company-board jobs already have the full text. |
| Claude names the wrong person | Only snippet-backed people; `confirmed` flag; you send every message yourself. |
| Tailored resume overclaims | Choices over `resume.yaml` only + claim check + your review before any send. |
| Japanese text you can't check | English translation toggle; claim check; have a Japanese reader check the first documents before sending. |
| Site HTML changes | JSON-LD / APIs first, selectors in one file, fixture tests, `source_fetch_done` errors visible on Stats. |
| Naukri / Wellfound bot detection | Extension reads only pages you open; no server fetching. |
| Gmail flags emails with attachments | Same caps and gaps as today; PDFs ~100–200 KB; plain-text body. |
| Personal data in 履歴書 (birth date, address, photo) | Lives only in gitignored `profile/` (`resume_ja.yaml`, `photo.jpg`; `resume_ja.example.yaml` committed). Never sent to an LLM; only 志望動機 and 自己PR are generated. Rendered PDFs stay in gitignored `data/`. |

## Open questions
None. Questions that come up while building go in each change's own doc.

## Status
Plan agreed (decisions 1–11), updated 2026-12-05 (decisions 12–17). Built: 031, 032, 033, 035, 036, 037. Built and
later removed: 030, 034, and 031's bulk approve. 038 and 039 built (2026-12-05); where they differ from the Phase 3
text above (no web tools yet, headless Chrome instead of Playwright), `docs/038` and `docs/039` say what exists.
Updated 2026-12-09 (decision 18): Japan moved before referrals.
040 built (2026-12-09, `docs/040`). 041 built (2026-12-11, `docs/041`). **Next: 042 Japanese-format resume.**
