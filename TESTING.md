# HireLoop test checklist (everything built so far: docs 002–039)

> **Warning:** your real settings (`profile/preferences.yaml`) has `send.dry_run: false`. Approving a draft in the
> real app (port 5173) emails a real HR address. Do Part B in the sandbox. Before Part C, set Dry run **on**.

| Part | Where | What it covers | Time |
|---|---|---|---|
| A | terminal + 2 HTML pages | automated tests | 5 min |
| B | sandbox, UI http://localhost:5183 | every pipeline and UI case on dummy data | 60–90 min |
| C | your real app, http://localhost:5173 | extension, job sites, job boards, Gmail | spread over a few days |
| D | sandbox, then your real app | Claude worker, tailored resume, attachment | 45 min |

---

## A. Automated tests

- [ ] `npm run typecheck` → no errors
- [ ] `npm test` → 194 pass, 0 fail
- [ ] `npm run build` → server and client build
- [ ] Open `extension/test/parse.test.html` in Chrome → "All N passed"
- [ ] Open `extension/test/jobsites.test.html` in Chrome → all 15 pass

---

## B. Sandbox (dummy data, separate database)

It has its own database and profile folder under `data/sandbox/`. Your real data is not touched. The extension does
**not** talk to it; dummy data is injected by a script. Gmail and SerpApi are off unless noted. Process and Accept use
your real LLM keys (about 25–35 calls for the whole part).

```bash
data/sandbox/setup.sh        # fresh start (only while the sandbox is stopped)
data/sandbox/run.sh          # leave running; UI http://localhost:5183, API :3011
# in a second terminal:
node data/sandbox/seed.mjs posts
```

Sandbox rules: roles backend / full stack / node / react / software engineer; experience range 2–4; min score 60;
locations Noida, Gurgaon, Bangalore, remote; max age 8 days; dry run on.

### B1. Ingest and the free pre-filter (no LLM)
- [ ] The seed output shows 1 duplicate.
- [ ] Inbox → **Process N posts** counts the dummy posts as new.
- [ ] Run the seed again → no new rows (same keys).

### B2. Process
Press **Process**. T20–T28 and "Ocean IT Tech" are decided by free rules. The rest go to the LLM, so their results
depend on its extraction; the table shows what the rules should give.

| Post | Case | Expected |
|---|---|---|
| T01 | good job with email | Matched, high score |
| T02 | phone + email | 📞 Phone |
| T03 | phone only | 📞 Phone |
| T04 | apply link only | Apply manually |
| T05 | 6-month contract | Contract |
| T06 | 8+ years | Filtered out (too senior) |
| T07 | 0–1 years | Filtered out (below minimum) |
| T08 | Kochi, onsite | Filtered out (location) |
| T09 | mentions sales | Filtered out (avoid list) |
| T10 | graphic designer | Filtered out (role) |
| T11 | COBOL / mainframe stack | Filtered out (score below 60) |
| T12 | job list, 3 roles | Matched on the backend role; table shows why the others dropped |
| T13 | subject format + asks CTC | Matched |
| T14 | same HR email as T01 | Matched |
| T15 | job-hunting tips | Not a job |
| T16 | experience not stated | Matched, reason "Experience not stated" |
| T20 | no hiring words | Pre-filtered |
| T21 | job seeker | Pre-filtered |
| T22 | internship | Pre-filtered |
| T23 | walk-in | Pre-filtered |
| T24 | USA + H1B | Pre-filtered |
| T25 | local candidates only | Pre-filtered |
| T26 | 3 LPA | Pre-filtered |
| T27 | staffing agency | Pre-filtered |
| T28 | 2 weeks old | Pre-filtered (age) |
| Ocean IT Tech | blocked author | Blocked |
| T30 | same text as T01 | Duplicates |
| T31 | job seeker who writes "looking for a … developer" | Not a job. **Known gap:** the free filter lets it through, so it costs 1 LLM call |

- [ ] Every dropped row shows a reason.
- [ ] Tab counts add up to **All** (Duplicates and To approve are not part of the sum).
- [ ] Search box finds a post by text and by author.

### B3. Review tools
- [ ] Open a row → **Log** shows each pipeline step.
- [ ] **Wrong?** with a note → appears under **Flagged**; **Remove** clears it.
- [ ] **Re-extract** on one post works (1 call).
- [ ] Settings → What jobs I want: min score 60 → 0, Save, **Re-apply rules** → T11 leaves Filtered out, no LLM calls. Set it back to 60 and re-apply.

### B4. Accept / Reject and drafts
Do these in order.
- [ ] **Approve T01** → leaves the Inbox; a draft appears in Ready → To review.
- [ ] Draft check: greeting "Hi Priya", resume link, signature, no invented skills (unknown ones show a warning).
- [ ] Edit subject and body → **Save**; change resume → link changes; **Regenerate** with a hint.
- [ ] **Approve T13** → Ready → To review (**Needs details** badge); subject follows "Node Developer - <name>"; CTC lines read `[FILL IN]`; Approve is disabled. Replace them, Save → Approve works.
- [ ] **Approve T01** (stays Queued, since Gmail is off) → the post is under ✉ Emailed.
- [ ] **Accept T14** → draft is **Skipped** (same address already approved).
- [ ] **Approve T02** → Ready → To review, with a draft. **Approve T03** → Ready → To review → **Apply yourself / Call**, no draft.
- [ ] **Accept T04** → stays in Apply manually as Accepted, no LLM call. **Write note** → edit → **Copy note** → **Mark applied** → ✓ Applied → **Undo**.
- [ ] **Accept T05** (contract) → draft.
- [ ] **Reject T12** → Rejected; **Undo** brings it back.
- [ ] In Ready, reject an email → its job moves to Inbox → History → Rejected. **Undo** there puts the job back in the Inbox.
- [ ] Ready → To review keys: J / K move, A approve, R reject. **Show full post** works.

### B5. To approve and the Posts rows (031, 037)
- [ ] **Inbox**: every job you can still approve, best score first. There are no checkboxes.
- [ ] Each row: title, one highlighted line (source, experience, location, salary, stack, as stated), one line of summary or drop reason.
- [ ] Hover a cut-off fact → the full value shows.

### B6. Job-site jobs (033)
```bash
node data/sandbox/seed.mjs jobs
```
- [ ] Output: 2 new, 1 "also seen" (same job on Indeed), 1 refused ("link must be on naukri").
- [ ] **Process** → the Naukri job shows **snippet only**, "Also on Indeed", "Open to read full JD".
- [ ] **Accept** the Acme Labs job (if it is in Apply manually, no draft is made) → "Accepted · open it for the full JD".
- [ ] `node data/sandbox/seed.mjs fulljd` (stands in for you opening the job) → it loses "snippet only", stays Accepted, and its log shows `ingest_updated`.

### B7. Company job boards (032, live public APIs)
- [ ] Settings → **Sources**: add `greenhouse:groww` and `lever:doesnotexist123` → Save → **Fetch jobs now**.
- [ ] The table shows found / kept / new for the real board and an error for the fake one; the real one still succeeds.
- [ ] Fetch again → 0 new.
- [ ] A Google Jobs search line is skipped with a "needs SERPAPI_KEY" message (the sandbox turns the key off).
- [ ] New jobs show the Greenhouse badge, **Open job posting** / **Apply**. Processing them costs 1 LLM call each, so process only if you have quota.

### B8. Settings, stats, safety
- [ ] Setup: break `email.yaml` (e.g. remove a quote) → live check complains, Save refused.
- [ ] `ls data/sandbox/profile/.backups` has earlier versions after a successful save.
- [ ] `#/welcome` wizard walks through all steps; **Test keys** works.
- [ ] Today, Stats (7 / 30 / 90 / All) and Guide load; numbers match what you did.
- [ ] `curl -i -H 'Origin: https://evil.example.com' localhost:3011/api/health` → 403.
- [ ] `DB_PATH=data/sandbox/db/hireloop.db PROFILE_DIR=data/sandbox/profile npm run replay` → read-only report.
- [ ] `PORT=3011 DB_PATH=data/sandbox/db/hireloop.db PROFILE_DIR=data/sandbox/profile npm run db:reset` → refuses while running; after stopping, moves the DB to a backup.

### B9. LLM failure cases (restart the sandbox each time)
- [ ] `GEMINI_API_KEY=bad data/sandbox/run.sh` → Re-extract still works through Groq.
- [ ] `LLM_DAILY_BUDGET=1 data/sandbox/run.sh` → once today's calls pass 1, Process stops with a budget message.
- [ ] `GEMINI_API_KEY=bad GROQ_API_KEY=bad data/sandbox/run.sh` → Re-extract reports an error; nothing crashes.

### B10. Sending, dry run (Gmail on, mail goes only to you)
```bash
data/sandbox/run.sh --gmail
```
- [ ] Ready → Queued → **Send test email** arrives.
- [ ] The queued T01 email arrives in **your** inbox as `[DRY RUN → priya.sharma@example.com]`; draft → Test sent.
- [ ] Approve two more → sent 30–40 s apart. After 5 sends today, the rest wait (daily cap).
- [ ] **Pause** → approve → nothing goes; restart → still paused; **Resume** → goes.
- [ ] `GMAIL_APP_PASSWORD=wrong data/sandbox/run.sh --gmail` → approve → queue pauses with the reason.

Do **not** turn Dry run off in the sandbox: the dummy addresses are `example.com`.

---

## C. Real app (extension and live services)

Start `npm run dev`. **First:** Settings → What jobs I want → turn **Dry run on**. Reload the extension at
`chrome://extensions` (version must be 0.4.0), then reload open LinkedIn and job-site tabs.

### C1. LinkedIn capture
- [ ] Popup says the server is online. Scroll a Posts search 2 minutes → posts appear once each.
- [ ] Popup **Pause capturing** → nothing new; unpause.
- [ ] Stop the server, scroll → popup shows queued; start it → queue delivers.
- [ ] Click "…more" on a cut-off post → the stored text grows, no second row.

### C2. Job sites (only Naukri has been used live so far)
For each of Naukri, Indeed, Wellfound, Instahyre:
- [ ] Open a search list → jobs appear with the site badge, "snippet only".
- [ ] Open one job (or its panel / pop-up) → its full text replaces the snippet.
- [ ] The extension never clicks, scrolls or applies.

### C3. Accept, then read the full JD yourself
- [ ] Accept a snippet-only Naukri job → no tab opens by itself, anywhere.
- [ ] Press **Open to read full JD** → the page opens; within a few seconds the job loses "snippet only" and stays Accepted.
- [ ] The popup has no "Read full JD" switch.

### C4. Job boards and Google Jobs
- [ ] **Fetch jobs now** → Settings → Sources shows the last fetch per source. SerpApi searches now wait up to 60 s (`SERPAPI_TIMEOUT_MS`) and a timed-out one is retried once, so "no answer in 20 s" shouldn't come back; a search that still fails says "(tried twice)".
- [ ] Next day after 10:10 with the server running → a scheduled fetch happened.

### C6. Gmail, replies, follow-ups
Real sending and follow-ups have already happened in your database, so this is a re-check.
- [ ] With Dry run on: approve one draft → arrives in your inbox.
- [ ] For a real-send check: change **To** to your own second address, turn Dry run off, approve, then turn it back on. **Before turning it off, make sure nothing else is Queued.**
- [ ] Reply from that address → Ready → Sent → **Check now** → Replied with a snippet → set an outcome.
- [ ] Follow-up: set `followup → after_working_days: 1`; next working day a card appears; approve → same Gmail thread. Set it back to 5.
- [ ] Reply before approving a follow-up → it is skipped.

---

## D. Claude worker and tailored resume (038, 039)

### D1. Setup (terminal)
- [ ] `npm install -g @anthropic-ai/claude-code`, run `claude`, log in with your Pro account.
- [ ] `npm run claude:check -w server` → installed: yes, PDF printer found, resume.yaml "not checked yet".
- [ ] `npm run claude:check -w server -- --call` → test run: OK. (Check the login: `server/.env` `CLAUDE_CONFIG_DIR` picks another one.)

### D2. Check your resume source
- [ ] Settings → Profile → **Tailored resume**: "off: emails link your resume". Open all three previews: one page each.
- [ ] Read every line. LinkedIn and GitHub in the header open **your** profiles.
- [ ] Add a typo like `bullets: { omnisync: [nope] }` → the editor refuses to save. Revert.

### D3. Sandbox run (dry run, dummy HR addresses)
```bash
data/sandbox/setup.sh        # also copies your resume.yaml; set checked: true on the sandbox's Settings → Profile
data/sandbox/run.sh --gmail  # --gmail so the dry-run email reaches you
node data/sandbox/seed.mjs posts
```
- [ ] **Process**, then Approve a job with an email → Ready → To review (**Needs details** badge): "Tailoring the resume…".
- [ ] Within a minute it moves to **To review**; the email has no resume link; the card says "by Claude".
- [ ] **View PDF**: one page, facts all true, order fits the job. Read **What changed** and **Gaps**.
- [ ] **Regenerate…** with "lead with the MCP server" → a new PDF.
- [ ] **Edit**: add "Built with Kafka." to a bullet, Save + reprint → ready, with a warning about Kafka. Remove it.
- [ ] **Use base resume** → "your base resume, unchanged".
- [ ] **Approve** → your inbox: `[DRY RUN → …]` with `Hemant_Kaushik_Resume.pdf` attached and no Drive link. Open it.
- [ ] Accept 3 jobs at once → they're tailored one after another.
- [ ] Accept an Apply-manually job → on its card: **Download PDF**.
- [ ] Accept a snippet-only job-site job (if you have one) → "Needs the full job description".
- [ ] Add `CLAUDE_BIN=/nowhere` to the sandbox run (`CLAUDE_BIN=/nowhere data/sandbox/run.sh`) → resumes say "by gemini".
- [ ] Reject a job while its resume is queued → it leaves the queue.

### D4. Switch it on in your real app
- [ ] Ready → Queued: decide what to do with anything **Queued**: it still sends with the old link.
- [ ] Settings → What jobs I want → **Dry run on**. Settings → Profile → Resume source → `checked: true` → Save.
- [ ] Accept one real job → check the PDF → Approve → read the dry-run email and attachment in your inbox.
- [ ] Only then turn Dry run off.

---

## Cleanup
Stop the sandbox (Ctrl+C). Remove it with `rm -rf data/sandbox` when you're done. Restore your real Dry run setting.

## 046 — Three screens (Inbox → Ready → Settings) and the Overview drawer
- [ ] The side menu shows **Inbox**, **Ready**, **Settings** and an **Overview** button. Old links `#/posts`, `#/drafts`, `#/setup` open Inbox, Ready, Settings; `#/today`, `#/stats`, `#/guide` open the drawer.
- [ ] Inbox: two big tabs **New posts → Matched** with counts. New posts lists unprocessed posts, with Process / Re-apply / Fetch jobs. Matched has chips **All · ✉ Has email · 📞 Has phone · 🔗 Apply manually** (counts add up per chip), a Newest / Best match sort, and **Accept** / **Reject** on each row.
- [ ] Inbox → History at the bottom: Rejected, Filtered out, Flagged, Errors, each row with its reason; **← Inbox** goes back.
- [ ] Approve an email job → Ready → **To review** (Needs details as a badge). Approve it (dry run) → **Queued** (sending panel on top) → **Sent** (Check now on top).
- [ ] Approve an Apply-yourself job and a phone-only job → Ready → To review → **Apply yourself / Call**. Mark applied / **Mark called** → they move to Sent → Applied / called yourself. Undo puts them back.
- [ ] Settings: five sections, one open at a time (remembered after reload); each editor still saves.
- [ ] Overview: Today / Stats / Guide switch; Esc, × or a click outside closes it; a link inside goes to its screen and closes it.

## 047 — Find companies
- [ ] Settings → Sources → **Find companies**: the button says Searching…, and you can leave the page. A few minutes later, suggestions appear, each with board, country, why, "N fit your roles · M open", sample titles and Open board ↗.
- [ ] Open a board: it is real and lists jobs. **Add to watchlist** → the Sources editor below shows `board:slug`; **Fetch jobs now** brings in its jobs.
- [ ] **Dismiss** one, then Find again: added and dismissed boards don't come back.
- [ ] Ready → drafts still work afterwards (Claude was free again); `claude_run` events with `job: companies` in the events table.
- [ ] With `CLAUDE_ENABLED=false` the button is disabled and says why.


## 048 — Japanese resume (履歴書 + 職務経歴書)
- [ ] Settings → Profile → **Japanese resume (Japan jobs)**: "● not ready", the list of unfinished fields (by project name), photo found.
- [ ] **Preview 履歴書**: today's date (…現在), photo top right, age 満N歳, 学歴 / 職歴 rows ending with 以上, 免許・資格 table on one page, 志望動機・自己PR, 本人希望記入欄. Compare with your reference PDF.
- [ ] **Preview 職務経歴書**: 職務要約 with 約N年Nか月, the company table, each project with 期間 / 体制 / 役割, 【担当業務】【実績】【技術】, skills table, 資格・語学・活動, 自己PR. 【要記入】 and 要確認 are red.
- [ ] Fill in or delete one 【要記入】 in the editor below → Save → it leaves the list.
- [ ] Break the YAML (e.g. `birth_date: 6/1/2005`) → Save is refused with the reason.
- [ ] Rename `profile/photo.jpg` → the card warns and the 履歴書 shows 写真なし in red.

## 049 — Japan jobs: tailored 履歴書 + 職務経歴書, three attachments, bilingual email
Dry run on. Copy `subject_ja` / `body_ja` from `email.example.yaml` into `profile/email.yaml`. `resume_ja.yaml` has no
unfinished fields and `checked: true`.
- [ ] Accept one Japan job (Inbox → 🇯🇵 Japan) → Ready: the subject is `subject_ja`; the body is Japanese, a line, then English.
- [ ] Under **Tailored resume**, **Japanese documents** shows "Tailoring…", then both PDFs with page counts.
- [ ] Open both PDFs: the 志望動機 has a line about the company; 自己PR / 職務要約 fit the job; nothing you don't have.
- [ ] **The tailored texts** → **English**: the translation reads right. Check **What changed** and **Gaps**.
- [ ] **Regenerate…** with a note (e.g. バックエンドを強調) → the note is followed; the English resume isn't redone.
- [ ] While the Japanese documents are being made, **Approve** says they're still being prepared.
- [ ] **Approve** → the dry-run email in your inbox has both languages and three attachments in order: 履歴書, 職務経歴書, English resume, with Japanese file names.
- [ ] **Use base** → both PDFs are your file as it is ("by your resume_ja.yaml, unchanged").
- [ ] An India job: no Japanese box, English-only email.
- [ ] Set `checked: false` in `resume_ja.yaml`, accept another Japan job → "Japanese resume not ready …", one attachment, "英文レジュメを添付いたします。".
- [ ] An Apply-manually Japan job (no email) → Accept → **Download** links for all three PDFs.
- [ ] Events: `claude_run` with `job: resume_ja`, `resume_ja_tailored`.

## 050 — English CV and choosing what to attach
Dry run on. `profile/cv.yaml` has no unfinished fields and `checked: true` (after you check **Preview CV**).
- [ ] Settings → Profile → **English CV**: state, unfinished list empty, **Preview CV** opens your full CV (no page limit, no gaps half a page long).
- [ ] Accept an India job → Ready: **Attach: English resume ☑ English CV ☑**; the CV box shows "Tailoring the English CV…", then the PDF with its page count.
- [ ] The email says "I've attached my resume and CV." **Approve** → the dry-run email has two attachments: resume, then `CV_<name>.pdf`.
- [ ] Open the CV PDF: summary and key achievements fit the job; projects in a sensible order; nothing you don't have. Check **What changed** and **Gaps**.
- [ ] **Regenerate…** with a note (e.g. lead with the AI projects) → followed; the resume isn't redone. **Use base** → "by your cv.yaml, unchanged".
- [ ] Untick **English resume** → its box says "Not attached (unticked)", the email line becomes "I've attached my CV.", the CV box can't be unticked (last one). Approve → only the CV is attached.
- [ ] Edit the attachment sentence yourself, Save, then change a tick → the sentence stays and a warning "Check the attachment sentence (you edited it): …" shows.
- [ ] A Japan job: **Attach: 履歴書 ☑ 職務経歴書 ☑ English resume ☑**, no CV box. Untick 職務経歴書 → both sentences drop it (`履歴書・英文レジュメを添付いたします。`); Approve → two attachments.
- [ ] Untick the CV once it's made, then tick it again → the same PDF comes back, no new Claude run.
- [ ] Set `checked: false` in `cv.yaml`, accept another India job → English CV is greyed "(not ready)"; only the resume goes.
- [ ] An Apply-manually India job → Accept → "Prepare:" ticks, **Download** links for the resume and the CV.
- [ ] Events: `attach_choice`, `claude_run` with `job: cv`, `cv_tailored` / `cv_accepted`, `draft_attach_line`.
