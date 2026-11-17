# 021 — HR phones, greeting from the HR email, bold text, new signature + profile summary

## Goal
Four changes the owner asked for (2026-11-17):
1. When a post has an HR **phone number** (with or without an email), show it separately so the owner can call HR directly.
2. Greet by the name in the **HR email address** (`priya.sharma@…` → "Hi Priya,"), not the LinkedIn poster's name. If the address has no name: "Hi,".
3. **Bold** important text in emails.
4. Signature without LinkedIn/GitHub, and a rewritten **Profile Summary** (not the owner's old block as is).

## Owner decisions
- Phones: a **📞 Has phone** tab on Posts listing only posts that passed the filters (**Matched** or **Apply manually**) and have an HR phone number, and tap-to-call numbers on the post and on its draft.
- Bold: the **role name**, the **summary labels**, and **2–3 key phrases the LLM picks** in intro/highlights.
- Profile summary: current role, total experience, relevant experience, core stack (per resume), **notice period 30 days**, location.

## Scope
**In**

*Phones*
- `extractPhones(text)` in `lib/text.ts`:
  - Indian mobiles (10 digits starting 6–9, with an optional +91 / 91 / 0 prefix) → `+91 98765 43210`.
  - Other numbers only when written with a leading `+` (international), 10–15 digits.
  - Ignores order ids, dates and other runs of digits.
- Migration v9 adds `posts.phones` (JSON, NULL = not computed yet).
  - Ingest fills it on insert and when a post's text grows.
  - At startup, posts with NULL get it filled once (a backfill).
- `GET /api/posts?phone=1` lists posts with a phone (any status except duplicates); the response gains a `withPhone` count.
- `GET /api/drafts` adds `post.phones`.
- Phones are still masked before any LLM call (unchanged).
- UI:
  - a **📞 Has phone** tab on Posts: Matched + Apply manually posts with a phone, best score first
  - a phone mark on the row
  - `tel:` links on the post card and on the draft card

*Greeting from the HR email*
- `greetingFromEmail(email, { text, author })` in `drafts.ts`:
  - Splits the part before `@` into words (`.`, `_`, `-`, `+`, digits).
  - Drops generic words: hr, careers, jobs, talent, acquisition, recruitment, team, info…
    - Also drops words made only of these (`hrteam`, `talentacquisition`).
    - Also drops the company name taken from the domain.
  - `priya.sharma` / `hr.priya` → **Priya**.
  - `a.sharma` (an initial first) → none, because a surname alone reads oddly.
  - A single word (`priyasharma`): use a name from the post text or the author that the word starts with (Priya). Otherwise use the word itself if it's short (≤ 8) and looks like a first name (not an initial plus a surname, like `psharma`).
  - Nothing found → empty, and the email starts **"Hi,"**.
- `{{hr_name}}` is the one placeholder whose line is kept when it's empty ("Hi {{hr_name}}," → "Hi,").
- Changing **To** on a draft re-reads the greeting from the new address, unless the greeting was typed by hand. The greeting can still be edited, or cleared to get "Hi,".
- Follow-ups reuse the email's greeting.

*Bold*
- `**text**` in email.yaml (or in a draft) marks bold.
- `lib/email-format.ts`:
  - `toPlainText` removes the markers.
  - `toHtml`: escapes the text, then turns `**…**` into `<strong>`, links into `<a>` and newlines into `<br>`.
- The sender sends both a plain-text part and an HTML part (Nodemailer `text` + `html`). Unbalanced `**` is left as plain text.
- The LLM may wrap 2–3 key phrases in `**…**`; nothing else. If its markers don't pair up, they're removed. `checkClaims` ignores the markers.
- The draft card shows a rendered **preview** under the editor.

*Signature + profile summary*
- The signature is name, title and phone. LinkedIn and GitHub are dropped.
- New optional per-resume field `stack:` → new placeholder `{{resume_stack}}` (a line with an empty value is dropped, as usual).
- The owner's `email.yaml` body gets a new Profile Summary block with bold labels:
  - Current Role
  - Total Experience
  - Relevant Experience
  - Core Stack
  - Notice Period (30 days)
  - Location
- The role name is bold. `email.example.yaml` gets the same structure.

**Out**
- Calling or texting from the app (links only).
- Guessing a name from the LinkedIn poster (the owner asked for the email only).
- Rich-text editing (the markers are typed as text).

## Files touched
- Server:
  - `lib/text.ts`, `lib/email-format.ts` (new), `lib/email-settings.ts`
  - `db/migrations.ts`, `db/index.ts`
  - `routes/ingest.ts`, `routes/posts.ts`, `routes/drafts.ts`
  - `pipeline/drafts.ts`, `pipeline/draft-prompt.ts`, `pipeline/followups.ts`
  - `send/mailer.ts`, `send/sender.ts`
- Client: `lib/api.ts`, `components/PostsPage.tsx`, `components/DraftsPage.tsx`, `styles.css`
- Profile: `profile/email.yaml` (owner, gitignored), `profile/email.example.yaml`
- Tests: `drafts.test.ts`, `send.test.ts`, and a new `phones-format.test.ts`
- `PLAN.md`, `README.md`, this doc

## How to test
- `npm test`:
  - phone extraction (Indian and international, rejects ids)
  - greeting from email (personal, generic, company, initial, single-word cases)
  - empty greeting → "Hi,"
  - plain text and HTML rendering
  - the signature
  - the sender passes the HTML part
  - the Has phone filter
- Manually: capture a post with a phone, open **Has phone**, tap the number; draft one, check the greeting and preview, dry-run send and look at the bold in Gmail.

## Status
**Done.** (The Has phone view below was replaced in **022** by a real pipeline result, the 📞 Phone tab.)
- **Phones:**
  - `extractPhones` and `normalizePhone` are in `lib/text.ts`. `PHONE_RE` moved there and is shared with `maskContacts`.
  - Migration v9 adds `posts.phones`; ingest fills it, and a startup backfill fills older posts.
  - `GET /api/posts?phone=1` (Matched + Apply manually with a phone), plus a `withPhone` count; `post.phones` in posts and drafts.
  - UI: a **📞 Has phone** tab (Matched + Apply manually only), a 📞 mark on the row, and `tel:` badges on the post card and the draft card.
- **Greeting:**
  - `greetingFromEmail` in `drafts.ts`, using the post text and author only to split single-word addresses. It never uses the poster's name on its own.
  - Mailbox words not treated as names:
    - generic words, and compounds of them
    - the company from the domain, or from the extracted company
    - tech words like `node@`, so they don't become "Hi Node,"
    - initial + surname addresses
  - `renderTemplate` keeps the greeting line when the name is empty ("Hi,").
  - `setGreeting` swaps the name when **To** changes, but only if the greeting was never typed by hand.
  - Follow-ups default to "" instead of "there".
- **Bold:**
  - `lib/email-format.ts` (`toPlainText`, `toHtml`, `balanceBold`).
  - The sender sends `text` + `html`.
  - The LLM prompt allows **2–3 bolded key phrases**; unpaired markers are stripped, and `checkClaims` ignores markers.
  - Draft cards render the body with bold and clickable links, and the editor has a "Preview as sent" section you can expand.
- **Signature + summary:**
  - The signature is name / title / phone.
  - Per-resume `stack:` → `{{resume_stack}}`.
  - The owner's `email.yaml` has the new Profile Summary (Current Role, Total and Relevant Experience, Core Stack, Notice Period 30 days, Location) and bold role and labels. A copy of the old file is in `profile/.backups/email-before-021.yaml`.
  - `email.example.yaml` matches.
- **Tests:** `npm test` **127/127** (new: `phones-format.test.ts`, the greeting and template cases in `drafts.test.ts`, the `html` part in `send.test.ts`, the Has phone filter). `npm run typecheck` and the client build pass.
- **Open questions:**
  - Single-word addresses like `priyasharma@` give "Hi," unless "Priya" is written in the post. That's a conservative choice, and the greeting can be edited on the card.
  - The signature title says "Software Developer" while the summary says "Software Engineer at Repozitory": the owner may want them to match.
