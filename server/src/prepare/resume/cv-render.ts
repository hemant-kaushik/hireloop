// 050: cv.yaml → English CV as HTML → A4 PDF (any page count), printed by the same headless Chrome as the other
// documents (039). Same section order as the 職務経歴書 (048), in English. Unfinished fields are marked red.
// Per-job tailoring (050 step 2) passes a CvDoc that differs from baseCvDoc().

import { CV_UNFINISHED, experienceTextEn, type CvProject, type CvSource } from "./cv-source.js";
import { pageCount, printPdf } from "./render.js";

/** The parts that can change per job. Everything else is printed from the file as it is. */
export type CvDoc = {
  summary: string;
  highlights: string[];
  project_order: string[]; // project ids, work projects first; ids left out keep the file's order after these
  self_pr: { title: string; text: string }[];
};

export const baseCvDoc = (s: CvSource): CvDoc => ({
  summary: s.summary, highlights: s.highlights, project_order: s.projects.map((p) => p.id), self_pr: s.self_pr,
});

/** The file's projects in the doc's order; unknown ids are ignored, missing ones follow in the file's order. */
export function orderProjects(list: CvProject[], order: string[]): CvProject[] {
  const byId = new Map(list.map((p) => [p.id, p]));
  const first = [...new Set(order)].map((id) => byId.get(id)).filter((p): p is CvProject => !!p);
  return [...first, ...list.filter((p) => !first.includes(p))];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const STYLE = `
@page { size: A4; margin: 15mm 15mm 14mm; @bottom-right { content: counter(page) " / " counter(pages); font: 8pt sans-serif; color: #888; } }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font: 10pt/1.55 "Inter", "Helvetica Neue", Arial, "Noto Sans", sans-serif; color: #222; }
h1 { font: 600 20pt/1.25 Georgia, "Noto Serif", serif; }
.contact { color: #555; font-size: 9pt; margin-top: 1mm; }
.contact span + span::before { content: " · "; color: #aaa; }
h2 { font: 600 12.5pt/1.3 Georgia, "Noto Serif", serif; margin: 6mm 0 2mm; padding-bottom: 1mm; border-bottom: 1px solid #ddd; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 3mm 0 1mm; break-after: avoid; }
table { border-collapse: collapse; margin: 1mm 0 2mm; width: 100%; }
th, td { border: 1px solid #ddd; padding: 1.4mm 2.5mm; text-align: left; vertical-align: top; font-weight: 400; }
th { background: #f3f3f3; color: #555; }
tr { break-inside: avoid; }
td.label { color: #444; white-space: nowrap; width: 1%; }
td.num { white-space: nowrap; width: 1%; }
ul { padding-left: 5mm; margin: 1mm 0; }
li { margin: .5mm 0; }
p { margin: 1mm 0; }
.project { margin-top: 3.5mm; }
.project h3, .project .meta, p.tag { break-after: avoid; }
li { break-inside: avoid; }
.project h3 { font: 600 11pt/1.4 Georgia, "Noto Serif", serif; }
.meta { color: #555; }
.meta b, .tag { font-weight: 600; color: #222; }
mark { background: #ffd6d6; color: #b00020; }
`;

export function cvHtml(s: CvSource, doc: CvDoc = baseCvDoc(s), today = new Date()): string {
  const exp = experienceTextEn(s.career_start, today);
  const t = (x: string) => esc(x.replace(/\{\{\s*experience\s*\}\}/g, exp)).replace(new RegExp(CV_UNFINISHED.source, "gi"), (m) => `<mark>${m}</mark>`);
  const ul = (xs: string[]) => (xs.length ? `<ul>${xs.map((x) => `<li>${t(x)}</li>`).join("")}</ul>` : "");
  const paras = (x: string) => x.split(/\n\s*\n|\n/).filter((l) => l.trim()).map((l) => `<p>${t(l)}</p>`).join("");
  const project = (p: CvProject) => {
    const meta = [p.period && `<b>Period:</b> ${t(p.period)}`, p.team && `<b>Team:</b> ${t(p.team)}`, p.role && `<b>Role:</b> ${t(p.role)}`].filter(Boolean).join(" | ");
    return `<div class="project"><h3>${t(p.name)}</h3>${meta ? `<p class="meta">${meta}</p>` : ""}
${p.duties.length ? `<p class="tag">Responsibilities</p>${ul(p.duties)}` : ""}
${p.results.length ? `<p class="tag">Results</p>${ul(p.results)}` : ""}
${p.tech.length ? `<p><span class="tag">Tech:</span> ${p.tech.map(t).join(", ")}</p>` : ""}</div>`;
  };
  const c = s.contact;
  const contact = [c.location, c.email, c.phone, c.linkedin, c.github, c.portfolio].filter((x): x is string => !!x).map((x) => `<span>${t(x)}</span>`).join("");
  const projects = orderProjects(s.projects, doc.project_order);
  const personal = orderProjects(s.personal_projects, doc.project_order);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CV – ${esc(s.name)}</title><style>${STYLE}</style></head><body>
<h1>${t(s.name)}</h1><div class="contact">${contact}</div>
<h2>Summary</h2>${paras(doc.summary)}
${doc.highlights.length ? `<h3>Key achievements</h3>${ul(doc.highlights)}` : ""}
<h2>Work history</h2>
<table><tr><th>Period</th><th>Company</th><th>Position</th></tr>${s.companies.map((x) => `<tr><td class="num">${t(x.period)}</td><td>${t(x.name)}</td><td>${t(x.role)}</td></tr>`).join("")}</table>
${s.company_note ? `<p>${t(s.company_note)}</p>` : ""}
<h2>Projects</h2>${projects.map(project).join("")}
${personal.length ? `<h2>Personal projects</h2>${personal.map(project).join("")}` : ""}
<h2>Technical skills</h2>
<table>${s.skills.map((g) => `<tr><td class="label">${t(g.label)}</td><td>${g.items.map(t).join(", ")}</td></tr>`).join("")}</table>
<h2>Education</h2>
<table>${s.education.map((e) => `<tr><td class="num">${t(e.period)}</td><td>${t(e.text)}</td></tr>`).join("")}</table>
${s.activities.length ? `<h2>Certifications, languages and activities</h2>${ul(s.activities)}` : ""}
${doc.self_pr.length ? `<h2>About me</h2>${doc.self_pr.map((x) => `<h3>${t(x.title)}</h3>${paras(x.text)}`).join("")}` : ""}
</body></html>`;
}

/** CV_Taro_Yamada.pdf, or CV.pdf when the name has no Latin letters. */
export function cvFileName(s: Pick<CvSource, "name">): string {
  const latin = s.name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return latin ? `CV_${latin}.pdf` : "CV.pdf";
}

export async function renderCv(s: CvSource, doc: CvDoc = baseCvDoc(s), today = new Date()): Promise<{ pdf: Buffer; pages: number }> {
  const pdf = await printPdf(cvHtml(s, doc, today));
  return { pdf, pages: pageCount(pdf) };
}
