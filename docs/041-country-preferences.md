# 041 · Country preferences + Japan / India switch

## Goal
Japan jobs (from 040) are checked against **your Japan preferences**, India jobs against your India preferences, and
the Posts page gets an **All / Japan / India** switch. On each Japan job you see the Japanese level, visa sponsorship
and whether you can apply from abroad. These are only shown and never drop a job. The one exception: jobs that need
you to already live in Japan are dropped, unless you turn that off (029 decisions 19–23).

## Scope
### In
- **Preferences (`preferences.yaml`, Setup → Preferences form):**
  - `countries: [india, japan]`: which countries you want jobs from. Missing = `[india]`, which is how things work today.
  - The current top-level job filters stay as the **India** section, plus a new `min_salary_lpa` (0 = off).
  - A new `japan:` block with the same job filters: roles (empty = your India roles), locations, must mention, drop if
    mentioning, experience range, minimum score, `min_salary_jpy` (0 = off), and `drop_residents_only` (default true).
  - Shared by both countries: your experience, post age, blocked authors, built-in rules, sending.
- **Country of each job** (`posts.country`: `india` | `japan`, from plain code, no LLM):
  - Japan Dev and TokyoDev jobs are Japan.
  - Job-board jobs (Greenhouse / Lever / Ashby / Google Jobs / job sites) are Japan when their `Location:` line names
    Japan or a Japanese city.
  - LinkedIn posts are Japan when the text names Japan or a Japanese city and no Indian city.
  - Everything else is India.
  - Set when a post is pre-filtered. Posts already stored get it at startup.
- **Built-in rule "Outside India" becomes "Outside your countries"** (same id `non_india`, so `disable_rules` keeps working):
  - A Japan job is dropped only if Japan isn't in `countries`.
  - An India job goes through the old checks: US, Europe, visa wording…
- **New drop, Japan jobs only:** "Must already live in Japan".
  - Matches Japan Dev's `Apply from abroad: no` line, or wording like "must reside in Japan", "applicants currently
    in Japan only", "日本在住".
  - Turn it off with `japan.drop_residents_only: false`, or the checkbox in the Japan section.
  - Logged as a `prefilter_reject` event (rule `residents_only`).
- **Rules + score** use the job's country section: roles, locations, experience range, must mention, avoid and
  minimum score.
- **Minimum salary:** checked only when the post states a yearly salary that can be read (LPA / lakh / ₹ for India,
  ¥ / JPY / 万円 for Japan). A job whose stated top of range is below your minimum goes to Filtered out.
- **Posts page:**
  - All / Japan / India switch above the tabs. Every tab and its count shows only that country. The switch is
    remembered in the browser.
  - Badges on Japan jobs: 🇯🇵, Japanese level, visa sponsorship (yes / no), and "can't apply from abroad" when that's
    stated. They're read from the job text on the fly, like salary (035), so stored posts get them too.
- **Extraction prompt** no longer says "a developer in India" (no schema change, no re-extract needed).
- **Japan Dev title gate:** uses your Japan roles when they're set.

### Out
- Ranking between countries (decision 20 struck).
- Filtering by Japanese level or visa (shown only, decision 19).
- Your own Japanese level: not needed while the level is only shown.
- Japanese documents (042).
- Countries other than India and Japan.

## Design
- `server/src/lib/country.ts` (new, pure):
  - `countryOf({source, text})` → `"india" | "japan"`.
  - `japanFacts(text)` → `{ japanese, visa, abroad }`, each a short string or null. Japan Dev's header lines first,
    then regexes for JLPT N1–N5, "business level Japanese", "no Japanese required", "visa sponsorship",
    "unable to sponsor", etc.
  - `residentsOnly(text)` → the matched words or null.
- `server/src/lib/salary.ts`: `yearlyAmount(text, currency)` → the top of the stated yearly range, in rupees or yen,
  or null. It's conservative: monthly or hourly figures, and amounts in another currency, give null.
- `server/src/lib/profile.ts`:
  - Adds `countries`, `min_salary_lpa` and `japan` (`JapanPrefs`) to `Preferences`.
  - `prefsFor(prefs, country)` returns the filter fields of that country, with Japan's empty roles falling back to
    the India roles.
- `server/src/pipeline/prefilter.ts`: `prefilter()` takes the country and the full prefs.
  - `non_india` is checked only for India jobs.
  - A Japan job not in `countries` → `non_india` "Outside your countries (Japan)".
  - An India job when `countries` has no India → the same.
  - `residents_only` is a new rule id. It applies only to Japan jobs and is switched off by
    `japan.drop_residents_only: false`, not by `disable_rules`.
- `server/src/pipeline/rules.ts`: a new `min_salary` check (the input passes the minimum and the currency), with the
  reason "Salary up to ¥5,000,000: below your minimum of ¥6,000,000".
- `server/src/pipeline/process.ts`:
  - Computes the country, stores `posts.country`, and passes the country's prefs.
  - The rules event gets `country`.
  - `backfillCountries()` runs at startup for posts with no country.
- DB migration v15: `ALTER TABLE posts ADD COLUMN country TEXT` plus an index.
- `server/src/routes/posts.ts`:
  - `?country=india|japan` is added to the list, tab counts and view counts.
  - The response gets `country_counts` ({india, japan}, excluding duplicates).
  - Each post gets `country` and `japan` facts (Japan jobs only).
- `server/src/lib/settings-files.ts`:
  - The form reads and writes `countries`, `min_salary_lpa` and the `japan.*` keys.
  - The line patcher handles a second block (`japan:`) the same way as `send:`, and creates it if missing.
- Client:
  - `PreferencesForm`: a "Countries" checkbox row. "India jobs" holds the current fields plus min salary (LPA).
    "Japan jobs" (shown when Japan is ticked) has the same fields plus min salary (¥ a year) and the residents
    checkbox. "All jobs" holds the shared fields.
  - `PostsPage`: the switch, and the badges.
  - `api.ts`: the types.

## Files touched
- `server/src/lib/country.ts` (new), `lib/salary.ts`, `lib/profile.ts`, `lib/settings-files.ts`
- `server/src/pipeline/prefilter.ts`, `rules.ts`, `process.ts`, `extract-prompt.ts`
- `server/src/db/migrations.ts`, `server/src/index.ts` (startup backfill), `routes/posts.ts`, `sources/index.ts`
- `client/src/components/PreferencesForm.tsx`, `PostsPage.tsx`, `client/src/lib/api.ts`
- `profile/preferences.example.yaml`, `PLAN.md`, `docs/029`, `docs/040` (note)
- `server/test/countries.test.ts` (new); updated tests where `prefilter()` / prefs shapes change

## How to test
- `npm test` with new tests:
  - Country detection for each source kind.
  - Japanese level / visa / abroad facts.
  - Residents-only on and off.
  - A Japan job kept with Japan in `countries` and dropped without it; an India job still dropped for "USA".
  - A Japan job checked against Japan locations and experience, not India's.
  - Min salary in LPA and JPY, with no drop when no salary is stated.
  - The Japanese level and visa never drop a job.
  - The `?country=` filter and its counts.
  - The form saves the `japan:` block and keeps comments.
  - Backfill.
- `npm run typecheck`, client build.
- By hand:
  - Tick Japan in Setup, set Japan locations, Save, then Re-apply rules on Posts.
  - The Japan Dev jobs from 040 should now be in To approve with badges.
  - Switch to Japan or India: the tabs and counts change.

## Status
**Built (2026-12-11), branch HL-20 (with 040), not committed yet.**

What was built:
- **Server.**
  - `lib/country.ts` (country, Japanese level, visa, apply from abroad, residents-only).
  - `lib/salary.ts` (`yearlyAmount`, `formatAmount`).
  - `lib/profile.ts`: `countries`, `min_salary_lpa`, the `japan:` block and `prefsFor`.
  - `prefilter.ts`: "Outside your countries" plus `residents_only`. For Japan jobs, `non_india` and `local_only` are
    off.
  - `rules.ts`: minimum salary.
  - `process.ts`: the country is stored on every pre-filter, the rules event carries `country`, and
    `backfillCountries()` runs at startup.
  - Migration v15: `posts.country` plus an index. Both ingest paths set the country when a post is stored.
  - `routes/posts.ts`: `?country=`, `country_counts`, and `japan` facts on Japan posts.
  - `settings-files.ts`: the form reads and writes `countries`, `min_salary_lpa` and the `japan:` block. A new block
    is added above `send:` with a comment, and comments elsewhere are kept.
  - The extraction prompt no longer says "in India".
  - Japan Dev's title gate uses `japan.roles` when they're set.
  - `npm run replay` uses the country filters too.
- **Client.**
  - Setup → Preferences now has these sections: Countries · 🇮🇳 India jobs (with min salary in LPA) · 🇯🇵 Japan jobs
    (with min salary in ¥ and the residents checkbox) · All jobs (shared fields and built-in rules).
  - Posts: the All / 🇯🇵 Japan / 🇮🇳 India switch, remembered in the browser, with counts. Japan rows get badges for
    the Japanese level, "visa ✓" / "no visa", and "lives in JP only".
- **Docs.** `profile/preferences.example.yaml`, `README.md`, `PLAN.md` and `docs/029` (as built) are updated.
  `docs/040` notes that this change fixes the "Outside India" drop.

Changed from the plan: only `posts.country` is stored. The Japanese level, visa, apply from abroad and yearly salary
are read from the text when needed, like 035's salary, so jobs already stored get them with no migration or
re-extract.

Tests:
- `npm test`: 212 / 212 pass. That includes 9 new tests in `test/countries.test.ts`: country detection, Japan facts,
  residents-only, prefilter by country, Japan / India rules and min salary, preferences parsing, the full pipeline
  with the `?country=` filter and counts, backfill, and the Setup form writing the `japan:` block.
- Server and client typecheck clean, and the client build passes.
- Not checked in a browser: a throwaway UI run was blocked here. Check by hand as described under How to test.

Open questions / limits:
- A LinkedIn post that names both a Japanese and an Indian city counts as India, so the India rules may still drop it
  as non-India. Japan Dev and TokyoDev jobs are always Japan.
- Your own Japanese level isn't asked for: the job's level is only shown, as you asked.
- Japan Dev jobs fetched before you set `japan.roles` passed the title gate with your India roles. Later fetches use
  the Japan roles.
