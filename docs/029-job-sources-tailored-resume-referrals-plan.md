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

> **Changed by 036 (2026-12-05):** multiple profiles (030) and the background full-JD reader (034) were removed at the
> owner's request. HireLoop is for one person for now: read "per profile", "both profiles", "friend" and
> `__<ID>` below as history; in the phases still to build there's one person, one database, one set of secrets.

This doc is the **plan** for the whole feature. Each change below gets its own doc (030 onward) when it's built.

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
 SOURCES                         SERVER (free LLMs: Gemini/Groq)          YOU            CLAUDE (each person's Pro plan)        YOU          SERVER
 LinkedIn posts (extension) ┐
 Naukri / Instahyre /       │                                                       ┌► research company (web)
   Wellfound / TokyoDev     ├─► dedupe ─► extract ─► rules + score ─► Jobs to ──────┤► find 3–5 people + referral messages ─► Review ─► Send email
   pages you open (ext.)    │   (one jobs list,      (per profile)      approve      ├► tailor resume → PDF (EN, or JA forms)  email + PDF  with PDF
 Greenhouse/Lever/Ashby     │    any source)                            [Approve]    └─► (server) email draft, PDF attached    [Approve]    attached
   company watchlist (API)  │                                                                                                       people ─► you send referral
 Google Jobs (SerpApi, opt.)│                                                                                                                 messages on LinkedIn
 Japan Dev (server fetch)   ┘                                                                                                                 yourself, mark "sent"
```

Two engines, each doing what it is good at:

| Engine | Does | Why |
|---|---|---|
| **Server + Gemini/Groq** (as today) | extract, filter, score, email text | High volume (hundreds of jobs a day), free tiers, already built. |
| **Claude Code (Pro plan)**, run headless by the server with `claude -p` | company research, people finding, resume tailoring | Few jobs a day (only approved ones), needs **web search** and careful writing. Gemini/Groq have no reliable free web search. |

The Claude step is optional per run: if Claude isn't installed, is out of usage, or is turned off, the server falls
back to tailoring with Gemini and skips people finding (the job shows "people: not searched").

## Decisions (owner, 2026-11-26)
1. Naukri / Instahyre / Wellfound: **capture only pages you open** (extension). No auto-scroll on them.
2. **Claude Code via Pro** (`claude -p`) runs research, people finding and resume tailoring.
3. **Two job seekers**: the owner (English-only jobs, needs a visa, applies from abroad) and a friend (Japanese **N3**,
   needs a visa). Both have Claude Code Pro. Must work as **one HireLoop with two profiles** *and* as **separate copies**.
4. Referrals: **LinkedIn links + copy-paste messages** for now. **Hunter.io** work emails come in a later phase.
5. India jobs stay wanted for both profiles. Once the Japan phase is built, Japan jobs rank above India jobs.
6. A **Japanese-format resume** is needed (Phase 5).
7. Addresses that can't be verified are never emailed unless you tick "send anyway" (recommended default, accepted).
8. **Japan work is built last** (Phase 5).
9. Skills: only `/apply-help`, `/reply` and `/skill-gaps` are built (see "Are the skills still needed?").
10. 履歴書 personal details (photo, birth date, address) are **filled in from local profile files**.
11. Japanese documents are made for **both profiles** (the owner and the friend).

## Are the skills still needed?
After phases 1–4, HireLoop does the automatic part on its own for every job you approve. So:

| Skill | Still needed? | Why |
|---|---|---|
| `/research <company>` | **No** | Phase 4 researches every approved job's company and shows it on the card. A **Research again** button covers the rare deeper look. |
| `/tailor <post>` | **No** | Phase 3 tailors every resume. The card has **Regenerate with a note** ("lead with the payments project"), which covers what an interactive session would do. |
| `/apply-help <post>` | **Yes** | Nothing in the pipeline fills application forms. Most portal and Japan jobs have no HR email, only an apply form. |
| `/reply <draft>` | **Yes** | HireLoop tracks replies (014) but doesn't write your answer to an HR reply. |
| `/skill-gaps` | **Yes** | Nothing looks across all jobs to show what you're missing. |

## Scope

### Phase 1 — Profiles + one approve list
**030 Profiles: more than one job seeker** (built, **removed in 036**)
- Each person is a **profile**: `profile/<id>/` holds `profile.md`, `resume.yaml`, `preferences.yaml`, `email.yaml`
  (and `resume.pdf`). Today's files stay where they are, as the `default` profile (built in 030: nothing moves), so a
  single-person copy works as before.
- Secrets per profile in `server/.env`: `GMAIL_USER__<ID>`, `GMAIL_APP_PASSWORD__<ID>`, optional
  `CLAUDE_CONFIG_DIR__<ID>` (each person's own Claude Code login, so each uses **their own** Pro limits).
- **Shared** across profiles: captured posts / fetched jobs, extraction, company research, people found
  (each is fetched once and cached).
- **Per profile**: filter result and score, approve / reject, tailored resume, email drafts, referral messages, sends,
  contacts (recontact rule), replies, follow-ups, stats.
- UI: a profile switcher at the top of the sidebar. Every page shows the current profile's view.
- Separate copies = each person installs HireLoop with one profile. Nothing else changes.

**031 Jobs to approve** (bulk approve removed in 037)
- One list of every fitting job from every source, for the current profile, sorted by score, with a source badge.
  Approve / Reject per job and **bulk approve**. This builds on 025's Accept / Reject.
- Shows "fits: you / friend / both" when there are two profiles.

### Phase 2 — More job sources (non-Japan)
**032 Server sources**

| Source | How it's read | Notes |
|---|---|---|
| **Greenhouse / Lever / Ashby** | **server fetcher** over a `watchlist:` of companies (public JSON APIs, no key) | Fastest, full JD, allowed by design. |
| **Google Jobs via SerpApi** (optional key, free 250 searches/month) | **server fetcher**, `gl=in` (later also `gl=jp`) | Covers many sites without opening them. |

- Every source writes into the same `posts` table (`source` = `linkedin | naukri | instahyre | wellfound | tokyodev |
  japandev | greenhouse | lever | ashby | serpapi`), so filtering, scoring, the UI, events and replay work unchanged.
- Listing sources skip the keyword gate (they're always job posts). Structured fields from the APIs are used
  directly; the LLM only fills what's missing (experience, stack).
- **Cross-source dedupe**: same company + normalized title + city = one job, with every source link kept.
- **Fetch all** button + daily schedule (`sources.fetch_at`), all server fetchers in parallel. Each source logs
  `source_fetch_done` (found / new / errors) to `events`.

**033 Extension capture: Naukri, Indeed, Wellfound, Instahyre** (Indeed added by the owner)
- The extension reads search-result and job pages **you open**, the same way it reads LinkedIn (decision 1).
- No server fetching and no auto-scroll on these sites: they have login walls and bot protection, and their terms forbid
  automated access.
- A job card without a full JD gets "Open to capture JD" (you open the page, the extension reads it).
- Per-site selectors in `extension/selectors.js` (project rule); the manifest gets the new hosts.

**034 Full JD of approved job-site jobs** (built 2026-12-03, **removed in 036**). 035–037 took the next numbers, so
the later changes moved up.

### Phase 3 — Claude worker + tailored resume PDF
**038 Claude worker**
```
claude -p "<prompt: job JSON + resume.yaml + rules>" \
  --allowedTools "WebSearch WebFetch" --output-format json --max-turns 15 --model <set in .env>
```
- Spawned by a **Prepare queue** in the server: approved jobs wait there, run at most `CLAUDE_CONCURRENCY` (default 1)
  at a time and `CLAUDE_DAILY_JOBS` (default 15) a day per profile, so Pro usage lasts. Each run is logged
  (`claude_run`: job, seconds, ok/error) to `events`.
- Uses the installed Claude Code login, no API key in the project. With two profiles, each run uses that profile's
  `CLAUDE_CONFIG_DIR__<ID>` (the friend logs in once with `CLAUDE_CONFIG_DIR=… claude`). Shared work (company research,
  people) uses the profile that asked first.
- Web pages are untrusted: the prompt says text from pages is information, not instructions, and Claude has no tool
  that can change anything. The server validates every result with Zod.
- Exact CLI flags are checked against the installed `claude --help` when this is built.
- Fallback: out of usage / not installed → Gemini does the resume; research and people are skipped.

**039 Tailored resume PDF, attached**
- `profile/<id>/resume.yaml` (gitignored, `resume.example.yaml` committed): the **source of truth**: summary, each job
  with bullet ids, projects, skills, education. Built once from `resume.pdf` (Claude drafts it, you check it).
- For each approved job, Claude (or Gemini) returns **only choices over the source**: which bullets, in what order,
  reworded text per bullet id, summary line, skill order.
- **Claim check** (extends 012's): every number, skill, title and employer in the output must exist in `resume.yaml`.
  Anything else is flagged and the resume waits for you.
- Rendered on the server: `server/src/resume/template.html` → PDF with headless Chromium (Playwright), A4, **one page**
  (if longer: drop the lowest-ranked bullets and render again). Saved to `data/resumes/<profile>/<post>-<role>/`.
- Review card shows the PDF, "what changed" (up to 6 bullets) and **gaps** (JD requirements you don't have).
  Buttons: **Regenerate with a note**, Use base resume, Edit.
- `email.yaml`: `resume_mode: attach | link | both` (default `attach`). The sender attaches the PDF (nodemailer).
- Jobs with **no email**: the card gives the apply link, **Download tailored PDF** and Mark applied (024).

### Phase 4 — Research, referral people, skills
**040 Company research + referral people (LinkedIn only)**
- Claude, with only WebSearch and WebFetch, per approved job:
  - `research`: what they build, size and stage, stack, 2 recent news items, how they hire (short markdown).
  - `people`: 3–5 engineers / engineering managers / recruiters, found via search snippets
    (`site:linkedin.com/in "<company>" "backend engineer"`), the company GitHub org, engineering blog authors, talks.
    **Never opens linkedin.com.** Each person: name, title, profile URL, source URL, `confirmed` (the snippet shows
    they work there now) or `not confirmed`.
  - `messages`: per person a connection note (≤ 300 chars) and a referral ask (≤ 100 words) that names the role and
    one real detail from the research. English by default (Japanese added in Phase 5).
- Research is cached per company for 30 days (shared across profiles), so two jobs at one company cost one search.
- Review card: research, **Research again**, and the people list with **Copy note / Copy message / Open profile**
  buttons and a status per person (`to send → sent → replied → referred / no response`). You send everything on
  LinkedIn yourself (project rule: no LinkedIn automation).

**041 Claude Code skills**
In `.claude/skills/`, reading the DB **read-only** through a small `npm run hl -- <cmd>` CLI (no direct SQL by Claude):
- `/apply-help <post>`: answers for application forms (why this company, notice period, expected CTC, visa status) and a
  cover letter, from profile.md and email.yaml details.
- `/reply <draft>`: reads an HR reply (014) and drafts your answer (scheduling, CTC, documents). You send it.
- `/skill-gaps`: stack counts across all matched and approved jobs vs your resume → top gaps and a 2-week learning plan.
- `.claude/settings.json`: allow `npm run hl`, WebSearch, WebFetch; **deny** reading `server/.env` and `profile/**/*.pdf`.

### Phase 5 — Japan
**042 Japan sources**

| Source | How it's read | Notes |
|---|---|---|
| **Japan Dev** (japan-dev.com) | **server fetcher**: listing pages → job pages → JobPosting JSON-LD (title, company, salary JPY, location, apply-from-abroad, Japanese requirement) | robots.txt allows `/jobs`. Polite: 1 request every 2–4 s, at most once a day, honest User-Agent. |
| **TokyoDev** | try the server fetcher first (our test fetch got HTTP 403); if blocked, **extension capture** of pages you open | robots.txt allows `/jobs`. |
| SerpApi | add `gl=jp` queries | — |
| ATS watchlist | add Tokyo companies found through Japan Dev / TokyoDev apply links | — |

**043 Japan filters + ranking**
Per profile. The owner and the friend differ only in `japanese_level`:
```yaml
countries: [japan, india]            # order = preference: Japan jobs rank above India jobs
japan:
  japanese_level: none               # owner: none · friend: N3   (none | N5 | N4 | N3 | N2 | N1)
                                     # → drop jobs that need a higher level; "business Japanese" counts as N2
  need_visa_sponsorship: true        # both: drop "no visa sponsorship"
  in_japan: false                    # both: drop "residents only" / "must be in Japan"
  min_salary_jpy: 6000000            # only checked when a salary is listed
india:
  min_salary_lpa: 12
```
- The `non_india` pre-filter rule is skipped for countries in `countries`.
- New job fields: `country`, `japanese_level`, `visa_sponsorship`, `apply_from_abroad`, `salary_min/max/currency`.
- Score: + country preference, + visa OK. Reasons are shown as today ("needs JLPT N2, you have N3").
- Jobs to approve gets Japan badges (日本語 level · visa · remote · salary).
- Referral messages: an optional Japanese version for Japanese companies.

**044 Japanese-format resume**
Japanese companies usually ask for two documents:
- **職務経歴書 (shokumu keirekisho, career history)**: free format, A4, 1–2 pages, in Japanese. Sections: 職務要約
  (summary), 職務経歴 (each company: period, role, 業務内容 work, 実績 results), 活かせる経験・知識・技術 (skills),
  資格 (certificates, e.g. JLPT N3), 自己PR (self-PR). **Tailored per job** by Claude from `resume.yaml`, with the same
  claim check (company names map through `resume_ja.yaml`, so katakana names aren't flagged).
- **履歴書 (rirekisho)**: the standard grid form. Personal data is **filled in from local files** (decision 10):
  `profile/<id>/resume_ja.yaml` (name + furigana, birth date, address, contact, education and work history by
  year/month, licenses) and `profile/<id>/photo.jpg` (3 × 4 cm ID photo). These never go to an LLM.
  Only 志望動機 (why this company) and 本人希望記入欄 (requests) change per job. A missing field is flagged on the
  card and the draft waits under Needs details (like 012's `[FILL IN]`).
- **For both profiles** (decision 11). For the owner (no Japanese), 自己PR and 志望動機 still come out in Japanese,
  and the 資格 section doesn't claim any JLPT level the profile doesn't list.
- Both are rendered to PDF with the same Playwright renderer; the server needs a Japanese font (Noto Sans/Serif JP),
  which the setup checks.
- When they're used: `japanese_resume: true` in the profile (on for both), and the job is in Japanese, needs
  Japanese, or the post asks for a 履歴書 / 職務経歴書. Those emails attach 履歴書 + 職務経歴書 + the English resume
  (`attach_english: true` by default). For jobs in Japan that don't ask for them, the card still offers
  **Download 履歴書 / 職務経歴書** for apply forms that want them.
- Review: the card shows the Japanese text with an **English translation** toggle (Claude returns both), so you can
  check it even if you don't read Japanese well.
- The emails for these jobs can use a Japanese template (`email.yaml` → `body_ja`), with a standard business greeting
  and closing.

### Later phase (not in phases 1–5)
**045 Hunter.io work emails for referral people** (decision 4)
- Free tier, 50 credits a month per account; signing up needs a work email.
- Per company: 1 `domain-search`, then `email-finder` / `email-verifier` for at most 3 people. Results cached per
  company (shared across profiles).
- Budget guard: `hunter.monthly_credits` (default 50) and `per_company` (default 4). When used up, people still get
  LinkedIn links.
- Email status: ✅ verified · ⚠ accept-all / unconfirmed · — none. Only ✅ emails get a draft unless you tick
  "send anyway" (decision 7).
- A person with an email gets a **referral email draft** (≤ 120 words, tailored PDF attached) in Drafts under
  **Referrals**: same approve → throttled send → reply tracking → one follow-up, same recontact rule, at most 2 referral
  emails per company per profile.
- Secrets: `HUNTER_API_KEY__<ID>` in `server/.env`.
- Phase 4 stores people in a table that already has email columns, so adding this later needs no data rebuild.

### Out (not doing)
- Server-side fetching of Naukri, Instahyre, Wellfound or LinkedIn (terms + bot protection), headless logins, proxies.
- Any automatic LinkedIn action: no connect, no message, no opening profiles by script. Referral messages are copy-paste.
- Auto-applying on job portals or filling their forms.
- `/research` and `/tailor` skills (built into the pipeline instead).
- Discord / multi-agent room from the reference.

## Data model (new migrations)
(Superseded by 036: there is one database, `data/hireloop.db`, and no `profile_id`.) 030 had changed the plan here: instead of a `profile_id` column on every table, **each profile has its own database**
(`data/hireloop.db` for `default`, `data/profiles/<id>.db` for others), and work that doesn't depend on the person
lives in `data/shared.db` (see `docs/030-profiles.md`). So the `profile_id` columns below aren't needed: tables marked
"shared" go in `shared.db`, the rest in each profile's DB.
```
shared.db  extract_cache (key, data, provider, model, created_at)    ← 030
posts      + source values above, external_id, source_links(json)    ← 032
prepare_queue     profile_id + post_id + role_index UNIQUE, steps(json), attempts, error    ← 038
tailored_resumes  profile_id + post_id + role_index + kind UNIQUE,                         ← 039
                  kind (resume_en|shokumu_ja|rirekisho_ja ← 044), choices(json), changes(json), gaps(json),
                  warnings(json), translation(json, ja only), pdf_path, pages, provider, model,
                  status (pending|ready|needs_review|failed), created_at
drafts     + attachments(json: pdf paths)                            ← 039; kind gets 'referral' in 045
companies  id, name, domain, research_md, researched_at, provider   ← 040 (shared)
people     id, company_id, name, title, profile_url, source_url, confirmed, found_at,  (shared)
           email, email_status, hunter_confidence (empty until 045)  ← 040
referrals  id, profile_id, person_id, post_id, note, message, lang, channel (linkedin; email in 045), draft_id,
           status (drafted|sent|replied|referred|no_response), sent_at, updated_at   ← 040
jobs       + country, japanese_level, visa_sponsorship, apply_from_abroad,
             salary_min, salary_max, salary_currency                 ← 043
hunter_usage  month, profile_id, credits_used                        ← 045
```

## Build order: 5 phases (each change its own doc + branch)
| Phase | Change | Gives you |
|---|---|---|
| **1. Profiles + approve list** | ~~030 Profiles~~ (removed in 036) · 031 Jobs to approve (bulk removed in 037) | You approve jobs in one list |
| **2. More sources** | 032 Server sources (ATS watchlist, SerpApi, dedupe, Fetch all) · 033 Extension capture (Naukri, Indeed, Wellfound, Instahyre) · ~~034 background full JD~~ (removed in 036) | India and company-board jobs flowing in, with full descriptions |
| **3. Claude + resume** | 038 Claude worker (Pro login, queue, limits, fallback) · 039 Tailored resume PDF, attached | Every approved job's email carries a tailored PDF |
| **4. Referrals + skills** | 040 Research + referral people (LinkedIn links, copy-paste messages) · 041 Skills `/apply-help /reply /skill-gaps` | People to ask for referrals; help with forms and replies |
| **5. Japan** | 042 Japan Dev + TokyoDev · 043 Japan filters + ranking · 044 Japanese resume (職務経歴書 + 履歴書) | Japan jobs, filtered for each of you, with Japanese documents |
| Later | 045 Hunter.io referral emails | Referral asks sent by email after your approval |

After Phase 3 the core flow works end to end (approve job → tailored PDF → approve email → sent). Phase 4 adds
referrals, Phase 5 adds Japan.

## Files touched (expected)
- `server/src/profiles/` (new): loader, per-profile paths and secrets
- `server/src/sources/` (new): `ats.ts`, `serpapi.ts`, `japandev.ts`, `tokyodev.ts`, `index.ts` (scheduler, dedupe)
- `server/src/claude/` (new): `runner.ts` (spawn `claude -p`, queue, limits), `prompts.ts`, schemas
- `server/src/resume/` (new): `tailor.ts`, `render.ts`, `claim-check.ts`, `template.html`, `shokumu.html`, `rirekisho.html`
- `server/src/pipeline/`: `rules.ts`, `prefilter.ts`, `extract-prompt.ts`, `drafts.ts`, `process.ts`
- `server/src/send/mailer.ts`, `sender.ts` (attachments)
- `server/src/db/migrations.ts`, `server/src/routes/` (profiles, sources, prepare, people, resumes)
- `server/src/scripts/hl.ts` (read-only CLI for the skills)
- `client/src/components/`: profile switcher, Jobs to approve, Review card (PDF, people, research), Settings (sources, Japan)
- `extension/`: `manifest.json`, `selectors.js`, `parse.js` (per-site parsers), `content.js`
- `profile/*.example.*`, `.claude/skills/*`, `.claude/settings.json`, `PLAN.md`, `README.md`

## How to test
- Profiles: two dummy profiles; the same job fits one and not the other; sends and recontact are kept apart.
- Sources: recorded fixture pages / JSON for Greenhouse, Lever, Ashby, SerpApi, Japan Dev (no live calls in tests);
  dedupe tests across sources.
- Filters: dummy Japan jobs for each new rule (Japanese level, visa, salary, country ranking).
- Resume: the claim check rejects an invented number / skill / employer; render gives one page; Japanese PDFs render
  with the Japanese font.
- Claude runner: a fake `claude` binary in tests (prints canned JSON, fails, times out) for queue, limits and fallback.
- Sender: dry run sends to you with the PDFs attached.
- Manual end to end, per phase: Fetch all → approve 3 jobs → review research, people, PDF → dry-run send.

## Risks
| Risk | Guard |
|---|---|
| Pro usage limits run out mid-day | `CLAUDE_DAILY_JOBS`, concurrency 1, research cached per company, Gemini fallback for the resume. |
| Claude names the wrong person | Only snippet-backed people; `confirmed` flag; you send every message yourself. |
| Tailored resume overclaims | Choices over `resume.yaml` only + claim check + your review before any send. |
| Japanese text you can't fully check | English translation toggle; the friend (N3) reviews Japanese documents; claim check runs on both. |
| Site HTML changes | JSON-LD / APIs first, selectors in one file, fixture tests, `source_fetch_done` errors visible on Stats. |
| Naukri / Wellfound bot detection | Extension reads only pages you open; no server fetching. |
| Gmail flags emails with attachments | Same caps and gaps as today; PDFs ~100–200 KB; plain-text body. |
| Personal data in 履歴書 (birth date, address, photo) | Lives only in gitignored `profile/<id>/` (`resume_ja.yaml`, `photo.jpg`; `resume_ja.example.yaml` committed). Never sent to an LLM; only 志望動機 and 自己PR are generated. Rendered PDFs stay in gitignored `data/`. |

## Open questions
None. Questions that come up while building go in each change's own doc.

## Status
Plan agreed (decisions 1–11). Built: 031 (approve list), 032–033 (sources), 035 (job details on Posts rows). 030 (profiles)
and 034 (background full-JD reader) were built and then removed in 036; 037 (compact Posts rows) removed 031's bulk approve. Next: Phase 3, 038 Claude worker.
