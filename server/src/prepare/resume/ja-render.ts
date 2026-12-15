// 048: resume_ja.yaml → 履歴書 and 職務経歴書 as HTML → A4 PDF (any page count), printed by the same headless Chrome
// as the English resume (039). The layout follows the owner's two reference files. Unfinished fields are marked red.
// 049 tailors the per-job texts by passing a JaDoc that differs from baseJaDoc().

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { birthText, experienceText, jaDate, photoPath, UNFINISHED, type JaProject, type JaSource } from "./ja-source.js";
import { pageCount, printPdf } from "./render.js";

export type JaKind = "rirekisho" | "shokumu";
export const JA_KINDS: JaKind[] = ["rirekisho", "shokumu"];
export const JA_TITLES: Record<JaKind, string> = { rirekisho: "履歴書", shokumu: "職務経歴書" };

/** The texts that can change per job (049). Everything else is printed from the file as it is. */
export type JaDoc = {
  motivation: string;
  pr: string;
  pr_highlights: string[];
  summary: string;
  highlights: string[];
  self_pr: { title: string; text: string }[];
};

export const baseJaDoc = (s: JaSource): JaDoc => ({
  motivation: s.motivation, pr: s.pr, pr_highlights: s.pr_highlights,
  summary: s.cv.summary, highlights: s.cv.highlights, self_pr: s.cv.self_pr,
});

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function photoTag(s: JaSource): string {
  const p = photoPath(s);
  if (!p || !existsSync(p)) return s.photo ? `<div class="photo empty"><mark>写真なし<br>profile/${esc(s.photo)}</mark></div>` : "";
  const mime = path.extname(p).toLowerCase() === ".png" ? "image/png" : "image/jpeg";
  return `<img class="photo" alt="" src="data:${mime};base64,${readFileSync(p).toString("base64")}">`;
}

const STYLE = `
@page { size: A4; margin: 16mm 15mm 15mm; @bottom-right { content: counter(page) " / " counter(pages); } }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font: 10pt/1.65 "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif; color: #222; }
h1 { font: 400 22pt/1.3 "Noto Serif CJK JP", "Noto Serif JP", serif; }
h2 { font: 400 14pt/1.3 "Noto Serif CJK JP", "Noto Serif JP", serif; margin: 7mm 0 2.5mm; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 3mm 0 1mm; break-after: avoid; }
.date { display: inline-block; background: #eee; color: #555; font-size: 8.5pt; padding: 0 6px; border-radius: 3px; margin-top: 2mm; }
.who { float: right; margin-top: 4mm; }
table { border-collapse: collapse; margin: 1mm 0 2mm; }
th, td { border: 1px solid #ddd; padding: 1.6mm 3mm; text-align: left; vertical-align: top; font-weight: 400; }
th { background: #f3f3f3; color: #555; }
tr { break-inside: avoid; }
table.keep { break-inside: avoid; }
td.label { color: #444; white-space: nowrap; }
td.group { font-weight: 700; }
td.end { text-align: right; }
td.num { white-space: nowrap; }
ul { padding-left: 5mm; margin: 1mm 0; }
li { margin: .6mm 0; }
p { margin: 1mm 0; }
.basic { display: flex; gap: 6mm; align-items: flex-start; }
.photo { width: 30mm; height: 40mm; object-fit: cover; border: 1px solid #ccc; flex: none; }
.photo.empty { display: flex; align-items: center; justify-content: center; text-align: center; font-size: 8pt; }
.project { break-inside: avoid-page; margin-top: 4mm; }
.project h3 { font: 400 12pt/1.4 "Noto Serif CJK JP", "Noto Serif JP", serif; }
.meta b, .tag { font-weight: 700; }
mark { background: #ffd6d6; color: #b00020; }
`;

const page = (title: string, s: JaSource, body: string) =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${esc(title)} – ${esc(s.name)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

/** One text: {{experience}} filled in, escaped, unfinished parts marked. */
function make(s: JaSource, today: Date) {
  const exp = experienceText(s.career_start, today);
  const t = (x: string) => esc(x.replace(/\{\{\s*experience\s*\}\}/g, exp)).replace(new RegExp(UNFINISHED.source, "g"), (m) => `<mark>${m}</mark>`);
  const ul = (xs: string[]) => (xs.length ? `<ul>${xs.map((x) => `<li>${t(x)}</li>`).join("")}</ul>` : "");
  const paras = (x: string) => x.split(/\n\s*\n|\n/).filter((l) => l.trim()).map((l) => `<p>${t(l)}</p>`).join("");
  return { t, ul, paras };
}

export function rirekishoHtml(s: JaSource, doc: JaDoc = baseJaDoc(s), today = new Date()): string {
  const { t, ul, paras } = make(s, today);
  const basic = [
    ["ふりがな", t(s.furigana)],
    ["氏名", `${t(s.name)}${s.name_latin ? `（${t(s.name_latin)}）` : ""}`],
    ["生年月日", esc(birthText(s.birth_date, today))],
    ["現住所", t(s.address)],
    ["電話", t(s.phone)],
    ["E-mail", t(s.email)],
    ...(s.linkedin ? [["LinkedIn", t(s.linkedin)]] : []),
  ].map(([k, v]) => `<tr><td class="label">${k}</td><td>${v}</td></tr>`).join("");
  const row = (r: { year?: number; month?: number; text: string }) => `<tr><td class="num">${r.year ?? ""}</td><td class="num">${r.month ?? ""}</td><td>${t(r.text)}</td></tr>`;
  const group = (name: string) => `<tr><td></td><td></td><td class="group">${name}</td></tr>`;
  const history = [group("学歴"), ...s.education.map(row), group("職歴"), ...(s.work.length ? s.work.map(row) : [`<tr><td></td><td></td><td>なし</td></tr>`]), `<tr><td></td><td></td><td class="end">以上</td></tr>`].join("");
  const licenses = s.licenses.length ? `<table class="keep"><tr><th>年</th><th>月</th><th>免許・資格</th></tr>${s.licenses.map(row).join("")}</table>` : "<p>特になし</p>";
  return page("履歴書", s, `
<h1>履歴書</h1><div class="date">${jaDate(today)}現在</div>
<h2>基本情報</h2>
<div class="basic"><table><tr><th>項目</th><th>内容</th></tr>${basic}</table>${photoTag(s)}</div>
<h2>学歴・職歴</h2>
<table><tr><th>年</th><th>月</th><th>学歴・職歴</th></tr>${history}</table>
<h2>免許・資格・語学</h2>
${licenses}
${s.languages ? `<p><span class="tag">語学：</span>${t(s.languages)}</p>` : ""}
<h2>志望動機・自己PR</h2>
<h3>志望動機</h3>${paras(doc.motivation)}
<h3>自己PR</h3>${paras(doc.pr)}
${doc.pr_highlights.length ? `<h3>主な実績</h3>${ul(doc.pr_highlights)}` : ""}
${s.pr_closing ? `<p>${t(s.pr_closing)}</p>` : ""}
<h2>本人希望記入欄</h2>
${s.requests.length ? s.requests.map((r) => `<p>${t(r)}</p>`).join("") : "<p>貴社の規定に従います。</p>"}
`);
}

export function shokumuHtml(s: JaSource, doc: JaDoc = baseJaDoc(s), today = new Date()): string {
  const { t, ul, paras } = make(s, today);
  const project = (p: JaProject) => {
    const meta = [p.period && `<b>期間：</b> ${t(p.period)}`, p.team && `<b>体制：</b> ${t(p.team)}`, p.role && `<b>役割：</b> ${t(p.role)}`].filter(Boolean).join("　|　");
    const results = p.results.length === 1 ? `<p><span class="tag">【実績】</span> ${t(p.results[0])}</p>` : p.results.length ? `<p class="tag">【実績】</p>${ul(p.results)}` : "";
    return `<div class="project"><h3>${t(p.name)}</h3>${meta ? `<p class="meta">${meta}</p>` : ""}
${p.duties.length ? `<p class="tag">【担当業務】</p>${ul(p.duties)}` : ""}${results}
${p.tech.length ? `<p><span class="tag">【技術】</span> ${p.tech.map(t).join("、")}</p>` : ""}</div>`;
  };
  const cv = s.cv;
  return page("職務経歴書", s, `
<h1>職務経歴書</h1><div class="date">${jaDate(today)}現在</div><div class="who">氏名　${t(s.name)}</div>
<h2>職務要約</h2>${paras(doc.summary)}
${doc.highlights.length ? `<h3>主な実績</h3>${ul(doc.highlights)}` : ""}
<h2>職務経歴（概要）</h2>
<table><tr><th>期間</th><th>会社名</th><th>役職・雇用形態</th></tr>${cv.companies.map((c) => `<tr><td class="num">${t(c.period)}</td><td>${t(c.name)}</td><td>${t(c.role)}</td></tr>`).join("")}</table>
${cv.company_note ? `<p>${t(cv.company_note)}</p>` : ""}
<h2>職務内容</h2>${cv.projects.map(project).join("")}
${cv.personal_projects.length ? `<h2>個人開発</h2>${cv.personal_projects.map(project).join("")}` : ""}
<h2>テクニカルスキル一覧</h2>
<table><tr><th>分類</th><th>スキル</th></tr>${cv.skills.map((g) => `<tr><td class="label">${t(g.label)}</td><td>${g.items.map(t).join("、")}</td></tr>`).join("")}</table>
${cv.activities.length ? `<h2>資格・語学・活動</h2>${ul(cv.activities)}` : ""}
${doc.self_pr.length ? `<h2>自己PR</h2>${doc.self_pr.map((x) => `<h3>${t(x.title)}</h3>${paras(x.text)}`).join("")}` : ""}
`);
}

/** 049: 履歴書_Taro_Yamada.pdf, or Rirekisho.pdf / Shokumu_Keirekisho.pdf without a name_latin. */
export function jaFileName(kind: JaKind, s: Pick<JaSource, "name_latin">): string {
  const latin = (s.name_latin ?? "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (!latin) return kind === "rirekisho" ? "Rirekisho.pdf" : "Shokumu_Keirekisho.pdf";
  return `${JA_TITLES[kind]}_${latin}.pdf`;
}

export async function renderJa(kind: JaKind, s: JaSource, doc: JaDoc = baseJaDoc(s), today = new Date()): Promise<{ pdf: Buffer; pages: number }> {
  const html = kind === "rirekisho" ? rirekishoHtml(s, doc, today) : shokumuHtml(s, doc, today);
  const pdf = await printPdf(html);
  return { pdf, pages: pageCount(pdf) };
}
