# 048 — Japanese resume: source file + 履歴書 and 職務経歴書 PDFs

## Goal
Japanese companies ask for two documents: a **履歴書** (personal record) and a **職務経歴書** (career history).
This change adds the source file they're printed from and prints both as PDFs, in the layout of the owner's two
reference files (Dec 2026). No Claude run yet: per-job tailoring, attaching and the Japanese email are 049.

Owner decisions (2026-12-14):
1. Japanese documents are made for **every Japan job** (`posts.country = 'japan'`), not only jobs that ask (049).
2. Japan emails attach **all three**: 履歴書 + 職務経歴書 + the English resume (049).
3. Japan emails carry **both a Japanese and an English version** of the text (049).
4. Details are filled in by **editing `profile/resume_ja.yaml`** and putting the photo at `profile/photo.jpg`
   (no form in Settings).
5. The local `resume_ja.yaml` is **pre-filled** from the reference PDFs (gitignored, never committed).
6. The work is **split**: 048 (this) and 049 (tailoring + email).

## Scope
In:
- `profile/resume_ja.yaml` (gitignored) + committed `profile/resume_ja.example.yaml` with placeholder data.
- `profile/photo.jpg` (or `.png`), 3 × 4 cm ID photo, embedded in the 履歴書.
- Loader + checks (`prepare/resume/ja-source.ts`): schema, and a list of **unfinished fields**: any text with
  `【…】`, `要記入`, `要確認` or `作成メモ`. They're highlighted red in the preview and make the file "not ready".
- Printed values that would go stale are computed at print time: the date (`2026年12月14日現在`), the age
  (`満21歳` from `birth_date`) and the experience length (`{{experience}}` → `約2年5か月` from `career_start`).
- Two HTML layouts (`prepare/resume/ja-render.ts`) printed by the existing headless Chrome, with Noto Sans CJK JP.
  Multi-page is fine (the references are 3 and 5 pages); the page count is shown.
- `GET /api/resumes/ja/status`, `GET /api/resumes/ja/preview/rirekisho|shokumu`.
- Settings → Profile: a **Japanese resume (Japan jobs)** card (file state, unfinished fields, photo found, preview
  links) and the `resume_ja.yaml` editor (Settings files list gets `resume_ja`).

Out (049): the `tailor-resume-ja` skill (志望動機 / 職務要約 / 自己PR for one job + English translation), claim check
on the Japanese text, Ready card, attaching the three PDFs, the bilingual email.

## Design
`resume_ja.yaml` (shape; see the example file):
```yaml
checked: false
name: 山田 太郎            # as printed
name_latin: Taro Yamada    # optional, printed in brackets
furigana: やまだ たろう
birth_date: 2000-01-31      # → 2000年1月31日（満26歳）
address: …
phone: …
email: …
linkedin: …                 # optional
photo: photo.jpg            # file in profile/, optional
career_start: 2024-07       # → {{experience}} = 約N年Nか月
education: [{ year, month, text }]
work: [{ year, month, text }]          # ends with 現在に至る if you still work there; 以上 is added
licenses: [{ year, month, text }]
languages: "日本語：… ／ 英語：…"
motivation: …               # 志望動機 base (049 adds the company line per job)
pr: …                       # 履歴書 自己PR
pr_highlights: [ … ]        # 主な実績 bullets in the 履歴書
pr_closing: …               # optional last line
requests: [ … ]             # 本人希望記入欄, one paragraph each
cv:
  summary: …                # 職務要約, may use {{experience}}
  highlights: [ … ]         # 主な実績
  companies: [{ period, name, role }]
  company_note: …           # optional (事業内容・従業員数)
  projects: [{ id, name, period, team, role, duties: [], results: [], tech: [] }]
  personal_projects: [ same shape ]   # optional
  skills: [{ label, items: [] }]
  activities: [ … ]         # 資格・語学・活動
  self_pr: [{ title, text }]
```
- Only the layouts are in the code; no personal data is committed.
- Nothing from this file goes to an LLM in 048. In 049 only the career part (`cv`, motivation, pr) is sent;
  name, birth date, address, phone, email and photo never are.
- The photo is read from `profile/` only (file name without a path), embedded as a data URL.

## Files touched
- `docs/048-japanese-resume-source-and-pdfs.md`, `PLAN.md`
- `profile/resume_ja.example.yaml`, `profile/README.md`; local only: `profile/resume_ja.yaml`, `profile/photo.jpg`
- `server/src/prepare/resume/ja-source.ts` (new), `server/src/prepare/resume/ja-render.ts` (new),
  `server/src/prepare/resume/render.ts` (export `printPdf`), `server/src/routes/resumes.ts`,
  `server/src/lib/settings-files.ts`, `server/src/routes/settings.ts`
- `client/src/components/ResumeJaSetup.tsx` (new), `client/src/components/SettingsPage.tsx`, `client/src/lib/api.ts`
- `server/test/resume-ja.test.ts` (new), `TESTING.md`, `README.md`

## How to test
- `cd server && npm test`
- Settings → Profile → Japanese resume: the card lists any unfinished fields; open **Preview 履歴書** and
  **Preview 職務経歴書**: compare with the reference PDFs (sections, tables, photo, red marks on 【要記入】).
- Edit `resume_ja.yaml` in the editor: a YAML error is refused on Save.

## Status
✅ Built (2026-12-14).
- `ja-source.ts`: schema, unfinished-field list with readable names (`Beacon › results`, `company_note`), photo
  state, `resumeJaReady()` (checked + no unfinished fields + photo present if named) for 049. Age, `約N年Nか月` and the
  date are computed at print time.
- `ja-render.ts`: 履歴書 (basic info table + photo, 学歴・職歴 ending 以上, 免許・資格 table kept on one page, 語学,
  志望動機・自己PR, 主な実績, 本人希望記入欄) and 職務経歴書 (氏名, 職務要約, 主な実績, company table, projects with
  期間 / 体制 / 役割 and 【担当業務】【実績】【技術】, 個人開発, skills table, 資格・語学・活動, 自己PR). `JaDoc` holds the texts
  049 will tailor; `baseJaDoc()` is the file as written.
- Routes `/api/resumes/ja/status` (no file content in it) and `/api/resumes/ja/preview/:kind`; `resume_ja` is the
  fifth Settings file (checked on save, backups like the others).
- The local `profile/resume_ja.yaml` was pre-filled from the two reference PDFs, and the photo was taken from the
  履歴書 PDF into `profile/photo.jpg` (both gitignored). Rendered with real Chrome: 履歴書 2 pages, 職務経歴書 3 pages.
  8 unfinished fields are left from the originals (company_note, the 要確認 tech lists, Beacon / ABC Delight results,
  Slurp / ABC Delight / SkillSense tech). The 志望動機 slot 【事業・製品の特徴を一文で記入】 became a generic last
  sentence; 049 adds the company line per job.
- Tests: `server/test/resume-ja.test.ts` (6), full suite 227 pass. Client `tsc` + build clean.

Open questions:
- The education months (4月入学・3月卒業) were placeholders in the originals: the owner confirms them before
  `checked: true`.
- 職務経歴書 has no page limit (the references are 3 and 5 pages). 049 may want a soft warning above 4 pages.
