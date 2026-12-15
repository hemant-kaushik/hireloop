# Japan phase: handover (2026-12-14)

The Japanese resume work in one place: what was decided, what's built (048), what's next (049) and how to set up.
Written so a second developer can clone the repo and carry on.

## 1. Where things stand
| Doc | What | State |
|---|---|---|
| `docs/040` | Japan job sources: Japan Dev (server), TokyoDev (extension), Google Jobs `gl=jp` | ✅ built |
| `docs/041` | Japan preferences (`japan:` block in `preferences.yaml`), `posts.country`, All / Japan / India switch | ✅ built |
| `docs/048-japanese-resume-source-and-pdfs.md` | `resume_ja.yaml` + photo → 履歴書 and 職務経歴書 PDFs, previews in Settings | ✅ built (branch `HL-26`) |
| `docs/049-japanese-resume-tailoring-and-email.md` | Per-job tailoring by Claude, attach all three PDFs, bilingual email | ✅ built (branch `HL-27`, 2026-12-15) |

After 049: referrals (050), then `reply-help` and `skill-gaps`. See `PLAN.md` § 7.
The old 042 design in `docs/029` (履歴書 only for jobs that ask, a Setup form) is **replaced** by the decisions below.

## 2. Owner decisions (2026-12-14)
Japanese companies ask for two documents: **履歴書** (rirekisho, personal record) and **職務経歴書** (shokumu
keirekisho, career history). The owner gave two reference PDFs (a 3-page 履歴書 and a 5-page 職務経歴書, Dec 2026) as
the layout to follow; 048 reproduces that layout.

1. The Japanese documents are made for **every Japan job** (`posts.country = 'japan'`).
2. Japan emails attach **all three**: 履歴書 + 職務経歴書 + the English resume.
3. Japan emails carry **both a Japanese and an English version** of the text.
4. Personal details are filled in by **editing `profile/resume_ja.yaml`** and putting the photo at
   `profile/photo.jpg`. No form in Settings.
5. The owner's local `resume_ja.yaml` was **pre-filled** from the reference PDFs.
6. The work is **split** into 048 (source + PDFs) and 049 (tailoring + email).

Still in force from earlier plans:
- Birth date, address, phone, email, photo (and name) **never go to an LLM**.
- Only true facts: Claude chooses, reorders and lightly rewords what's in the file; it never adds a skill, number,
  employer or achievement. A claim check flags anything new.
- Japanese level and visa are shown on jobs, never filtered (041).

## 3. What 048 built
- `server/src/prepare/resume/ja-source.ts`: loads and checks `profile/resume_ja.yaml`.
  - **Unfinished fields**: any text with `【…】`, `要記入`, `要確認` or `作成メモ` is listed (e.g. `Beacon › results`,
    `company_note`), marked red in the preview, and keeps the file "not ready".
  - `resumeJaReady()` = valid + `checked: true` + no unfinished fields + photo present (if one is named). 049 uses it.
  - Computed when printed: the date (`2026年12月14日現在`), age (`満21歳` from `birth_date`), and the token
    `{{experience}}` → `約2年5か月` (from `career_start`).
- `server/src/prepare/resume/ja-render.ts`: HTML for both documents → PDF with the existing headless Chrome
  (`printPdf` in `render.ts`), font Noto Sans/Serif CJK JP. `JaDoc` = the texts 049 will tailor
  (`motivation`, `pr`, `pr_highlights`, `summary`, `highlights`, `self_pr`); `baseJaDoc(s)` = the file as written.
- API: `GET /api/resumes/ja/status`, `GET /api/resumes/ja/preview/rirekisho|shokumu`.
- Settings → Profile → **Japanese resume (Japan jobs)** card (`client/src/components/ResumeJaSetup.tsx`) + the
  `resume_ja.yaml` editor (`resume_ja` is the fifth Settings file; checked on save, last 10 versions kept).
- Tests: `server/test/resume-ja.test.ts` (6). Full suite: 227 pass.

## 4. The profile files for the Japanese resume

### `profile/resume_ja.yaml`
Gitignored. The committed template is `profile/resume_ja.example.yaml` (placeholder person). Write in Japanese.

| Field | Printed in | Notes |
|---|---|---|
| `checked` | — | `true` only after both previews look right |
| `name`, `name_latin`, `furigana` | 履歴書 基本情報; 職務経歴書 氏名 | `name_latin` optional, shown in brackets |
| `birth_date` | 履歴書 生年月日 | `YYYY-MM-DD`; age is computed |
| `address`, `phone`, `email`, `linkedin` | 履歴書 基本情報 | `linkedin` optional |
| `photo` | 履歴書, top right | file name in `profile/` (`.jpg` / `.png`); delete the line for none |
| `career_start` | `{{experience}}` anywhere | `YYYY-MM` |
| `education`, `work` | 学歴・職歴 table | rows `{ year, month, text }`; `{ text: 現在に至る }` for your current job; 以上 is added |
| `licenses`, `languages` | 免許・資格・語学 | |
| `motivation` | 志望動機 | 049 adds one line per job about the company |
| `pr`, `pr_highlights`, `pr_closing` | 履歴書 自己PR, 主な実績 | |
| `requests` | 本人希望記入欄 | one paragraph each (visa, start date, contact by email) |
| `cv.summary`, `cv.highlights` | 職務経歴書 職務要約, 主な実績 | |
| `cv.companies`, `cv.company_note` | 職務経歴（概要） table | `{ period, name, role }` |
| `cv.projects` | 職務内容 | `{ id, name, period, team, role, duties[], results[], tech[] }` |
| `cv.personal_projects` | 個人開発 | same shape; optional |
| `cv.skills` | テクニカルスキル一覧 | `{ label, items[] }` |
| `cv.activities` | 資格・語学・活動 | |
| `cv.self_pr` | 自己PR | `{ title, text }` |

Minimal shape (see the example file for a full one):
```yaml
checked: false
name: 山田 太郎
name_latin: Taro Yamada
furigana: やまだ たろう
birth_date: 2000-01-31
address: …
phone: "+91-0000000000"
email: you@example.com
photo: photo.jpg
career_start: 2024-07
education:
  - { year: 2020, month: 8, text: Example University コンピュータサイエンス学科 入学 }
work:
  - { year: 2024, month: 7, text: Example Co. ソフトウェアエンジニアとして入社 }
  - { text: 現在に至る }
motivation: …
pr: …{{experience}}…
cv:
  summary: …
  companies: [{ period: 2024年7月～現在, name: Example Co., role: ソフトウェアエンジニア（正社員） }]
  projects:
    - { id: shop, name: Shop｜ECサイト, period: 2024年7月～現在, team: 3名, role: 開発担当, duties: […], results: […], tech: […] }
  skills: [{ label: 言語, items: [JavaScript, TypeScript] }]
```

### `profile/photo.jpg`
3 × 4 cm ID photo (portrait, plain background), JPG or PNG. It's embedded in the 履歴書 at 30 × 40 mm. The owner's
was taken from the reference 履歴書 PDF (`pdfimages -j`).

### The owner's real files are not in git
`profile/*` is gitignored except the templates (project rule in `CLAUDE.md`). The owner's `resume_ja.yaml` and
`photo.jpg` hold a birth date, home address, phone and photo, so they are **not committed**. To work on 049:
- Use the example file: `cp profile/resume_ja.example.yaml profile/resume_ja.yaml` (no photo needed; delete the
  `photo:` line or drop any JPG in as `profile/photo.jpg`). Tests use the example file too.
- If you need the owner's real files, get them **privately** from the owner (not through the repo or a chat that's
  stored publicly), and keep them in `profile/` where git ignores them.

Unfinished in the owner's file (they fill these in before `checked: true`): `company_note`, the tech lists marked
要確認 (FdCircle, Beacon), Beacon / ABC Delight results, Slurp / ABC Delight / SkillSense tech, and the 学歴 months
(the originals used 4月入学・3月卒業 as placeholders).

## 5. Set up on a new machine
```bash
git clone <repo> && cd hireloop
npm install
cp server/.env.example server/.env          # defaults work; never commit .env
cp profile/profile.example.md profile/profile.md
cp profile/preferences.example.yaml profile/preferences.yaml
cp profile/email.example.yaml profile/email.yaml
cp profile/resume.example.yaml profile/resume.yaml
cp profile/resume_ja.example.yaml profile/resume_ja.yaml
npm run dev                                 # UI http://localhost:5173, API http://localhost:3001
cd server && npm test                       # all tests must pass
```
Needs:
- Node.js ≥ 22.13 (built-in `node:sqlite`).
- Chrome or Chromium (prints the PDFs; `CHROME_PATH` in `server/.env` if it's somewhere unusual).
- A Japanese font: on Ubuntu/Debian `sudo apt install fonts-noto-cjk` (macOS has Hiragino; it's in the font list).
- Claude Code logged in (`npm install -g @anthropic-ai/claude-code`, run `claude` once). The server runs
  `claude -p` with your login, no API key. Tests use a fake `claude`; never call the real one in tests.

Check: Settings → Profile → **Japanese resume** → Preview 履歴書 / 職務経歴書.

## 6. How we work (from `CLAUDE.md` and the owner)
- Read `PLAN.md` first. Every change gets `docs/NNN-short-name.md` (Goal, Scope, Design, Files touched, How to test,
  Status) **before** code; fill in Status when done. 049's doc already exists: update its Status.
- Update `PLAN.md` when phases change.
- Branch `HL-NN` off `master` (049 → `HL-27`), one PR per doc.
- Commit messages: one line, `FEATURE: …`, no body.
- Secrets only in `server/.env`. Real profile files stay gitignored. Every pipeline decision is logged to `events`.
- Never add LinkedIn automation; job sites are read only.

## 7. 049 (built 2026-12-15)
Built as planned; what changed from the plan and the test results are in the 049 doc's **Status**. The owner's answers
to its open questions: English resume only (with a warning) when `resume_ja.yaml` isn't ready; Apply-manually Japan jobs
get all three PDFs to download; no page warning. Next: referrals (050).

The original plan, for reference:
Everything is in `docs/049-japanese-resume-tailoring-and-email.md`: the skill, what Claude may see (career facts
only), the JSON it returns (with an English translation), the claim check, queue (`ja_state`, migration v17), two
`tailored_resumes` rows (`rirekisho`, `shokumu`), three attachments, bilingual email (`subject_ja` / `body_ja`,
`intro_ja` / `highlights_ja` from the same draft run), the Ready card and the tests. Its open questions are for
the owner.

Good places to start reading: `server/src/prepare/prepare.ts` (the worker), `server/src/prepare/resume/tailor.ts`
(the English tailoring + claim check that 049 mirrors), `server/src/prepare/resume/store.ts` (attachments),
`server/src/prepare/drafts.ts` (`compose`, `filesFor`), `server/test/resume.test.ts` (the fake `claude`).
