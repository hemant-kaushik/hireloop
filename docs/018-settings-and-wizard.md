# 018 — Phase 4 (part 4 of 4): Settings in the browser + first-run wizard

## Goal
Set up and change HireLoop without opening files: edit the profile, preferences and email template in the UI with the same checks as today, and walk a new user through the whole setup step by step.

## Owner decisions (2026-11-16)
- `profile.md`: **plain text** editor with a live check.
- `preferences.yaml`: a **form**, saved back into the YAML **keeping its comments**.
- `email.yaml`: **text** editor with a live check (templates are text anyway).
- **Keys and the Gmail app password are never typed into the browser.** The wizard shows which are set, where to get them, the exact `server/.env` lines to add, and **Test** buttons. The CLAUDE.md rule "secrets only in server/.env; the client never sees a key" stays as is.
- **First-run wizard:** built (owner: don't skip it).

## Scope
**In**

*Server*
- `lib/settings-files.ts`: read / check / save for exactly three files: `profile.md`, `preferences.yaml`, `email.yaml`. No other path can be read or written.
  - Read returns the file, or its `*.example.*` template when the file doesn't exist yet (marked `fromExample`).
  - Check validates text **without saving**, with the same validators as the Setup card. They're refactored to take content instead of a path.
  - Save:
    - YAML with syntax or validation errors is refused (it would break the pipeline).
    - `profile.md` and an `email.yaml` that's still the template are saved anyway (work in progress), and their status is shown.
    - Atomic write (temp file + rename), mode 600.
    - The previous version is kept in `profile/.backups/` (last 10 per file; gitignored like the rest of `profile/`).
    - Logged to `events` as `settings_saved` (file name and size only, never content).
- **Preferences form:** `GET` returns the current values (or the example's). `PUT` takes the values, writes them into the YAML document with `yaml`'s Document API (comments and key order kept; lists stay `[a, b]`), validates, and saves. Clearing "max post age" removes the key.
- **Status of secrets:** whether `server/.env` exists; Gemini / Groq key set (yes/no only), Ollama model, the `GMAIL_USER` address (not a secret), app password set (yes/no). Never a key value.
- **Tests (free):**
  - LLM: lists models per configured provider, no prompt sent; the same as `npm run llm:check`.
  - Gmail login: IMAP connect + logout; nothing is read or sent.
  - Test email: already exists (013).

*API*
- `GET /api/settings/files/:name`, `POST /api/settings/files/:name/check { content }`, `PUT /api/settings/files/:name { content }`.
- `GET /api/settings/preferences`, `PUT /api/settings/preferences { values }`.
- `GET /api/settings/secrets`, `POST /api/settings/test/llm`, `POST /api/settings/test/gmail`.

*UI*
- **Setup page:**
  - The status cards stay.
  - New "Edit" sections: the Profile text editor, the Preferences form, the Email template editor. Each has a live check (as you type, debounced), Save, and Revert.
  - A **Run setup wizard** button.
- **Wizard (`#/welcome`)**, 6 steps, each showing ✓ when done:
  1. **LLM keys:** status, links to get free Gemini/Groq keys, the `.env` lines, a restart reminder, and **Test**.
  2. **Profile:** the editor.
  3. **Preferences:** the form.
  4. **Email template & resumes:** the editor.
  5. **Gmail:** app password steps, the `.env` lines, the From = profile email check, **Test login**, **Send test email**.
  6. **Done:** what to do next (load the extension, scroll, Process, review drafts).
- **When it appears:** on first load, if setup isn't complete and the wizard hasn't been finished or skipped (remembered in this browser), the app opens the wizard. "Skip for now" is always there.

**Out**
- Typing secrets in the browser (owner chose instructions only).
- Editing the resume PDF; managing Drive links beyond the text.

## Files touched
- `server/src/lib/{profile,email-settings,settings-files}.ts`
- `server/src/routes/settings.ts`, `server/src/app.ts`
- `server/src/replies/inbox.ts` (login test)
- `client/src/components/{SettingsEditors,PreferencesForm,Wizard}.tsx`, `client/src/App.tsx`, `client/src/lib/api.ts`, `client/src/styles.css`
- `server/test/settings.test.ts`, `README.md`, `PLAN.md`, this doc

## How to test
1. `npm test`, covering:
   - read (file / example fallback), check without saving
   - refuse bad YAML, save + backup + mode 600, only the 3 names
   - the preferences form keeping comments and flow lists, removing the age key
   - secrets status never containing a key
   - the LLM test with a fake provider
2. In the UI:
   - Edit the profile (the status updates as you type), save, and see the file change.
   - Change a preference in the form; the YAML keeps its comments.
   - Run the wizard from Setup.

## Status
**Done.** Built as scoped, plus two changes found while building:
- **The preferences form rewrites only the changed lines.** Each changed value is put back on its own line with its comment at the same column; unchanged lines are byte-for-byte the same, and saving with no changes doesn't touch the file. If the layout is unusual (e.g. a multi-line `- item` list), it falls back to the YAML Document API, which keeps comments but may re-indent.
  - Checked on a scratch copy of the owner's real `preferences.yaml`: the round trip was identical, and four edits changed exactly four lines.
  - The Document-only first try rewrapped long lists and lost comment alignment, which is why this changed.
- **`resume.pdf` is optional now** (it isn't used since 012's Drive links). Setup "ready" = profile + preferences. Otherwise the first-run wizard would have sent a new user to a step it doesn't have.

Details:
- Removing "max post age" in the form deletes the key and its comment block.
- Empty optional lists that weren't in the file aren't added.
- `hours` are always written quoted.
- The wizard's "seen" flag is in `localStorage` (`hireloop.wizard` = done | skipped), read inside try/catch. If storage is blocked, it doesn't keep redirecting.
- **Steps marked done:** keys (any provider configured), profile / preferences / email (state ok), Gmail (user + password set + From = profile email).

### Test results (2026-11-16)
- `npm test`: **120/120**. New `settings.test.ts` (8 tests) covers:
  - read with example fallback; only the 3 names (resume and `../` paths are 404)
  - live check; broken YAML refused, file unchanged
  - save is atomic with mode 600, keeps the last 10 backups, logs no content
  - the form keeps comments and `[a, b]` lists, removes the age key, adds no empty keys, refuses invalid values (file unchanged)
  - multi-line list fallback
  - secrets status contains no key value
  - LLM test lists models without calling `call()`; Gmail login test ok / fail
  - ready without `resume.pdf`
- `npm run typecheck`, `npm run build`: pass.
- **Rendered check:** a temporary API + UI on ports 3101/5174 with scratch copies of `profile/` and the DB (owner's files untouched; stopped and deleted afterwards). The wizard step 1 shows Gemini/Groq as set, with Gmail and Done open. The Setup page shows the status cards, the profile editor, the preferences form filled from the real file (send hours 09:30–18:30, Mon–Fri) and the email editor.
