// Resume → HTML → one-page A4 PDF (039), printed by the installed Chrome / Chromium in headless mode
// (CHROME_PATH to point elsewhere). Longer than a page: tighter spacing, then the lowest-ranked bullets go.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { ResumeSource } from "./source.js";
import type { Doc } from "./tailor.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function resumeHtml(s: ResumeSource, doc: Doc, scale = 1): string {
  const c = s.contact;
  const link = (u: string | undefined, label: string) => (u ? `<a href="${esc(u)}">${label}</a>` : null);
  const contact = [
    esc(c.phone), `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`,
    link(c.linkedin, "LinkedIn"), link(c.github, "GitHub"), link(c.portfolio, "Portfolio"),
  ].filter(Boolean).join(" &nbsp;|&nbsp; ");
  const list = (id: string) =>
    `<ul>${(doc.bullets[id] ?? []).map((b) => `<li>${b.label ? `<b>${esc(b.label)}:</b> ` : ""}${esc(b.text)}</li>`).join("")}</ul>`;
  const jobs = s.experience.map((j) => `
    <div class="job"><div class="row"><b>${esc(j.title)} | ${esc(j.company)}</b><span>${esc(j.dates)}</span></div>
    ${j.bullets.length ? list(j.id) : ""}
    ${j.projects.map((p) => `<div class="project">${esc(doc.projectNames[p.id] ?? p.name)}</div>${list(p.id)}${p.tech.length ? `<div class="tech"><b>Technologies:</b> ${esc(p.tech.join(", "))}</div>` : ""}`).join("")}
    </div>`).join("");
  const education = s.education.map((e) => `<div><b>${esc(e.degree)}</b></div><div>${[e.school, e.dates, e.detail].filter(Boolean).map((x) => esc(x!)).join(" | ")}</div>`).join("");
  const size = (pt: number) => `${(pt * scale).toFixed(2)}pt`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(s.name)} - Resume</title><style>
@page { size: A4; margin: ${(11 * scale).toFixed(1)}mm 12mm; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font: ${size(9.8)}/1.32 Arial, "Liberation Sans", Helvetica, sans-serif; color: #111; }
a { color: #0b4aa2; text-decoration: none; }
h1 { font-size: ${size(18)}; text-align: center; }
.contact { text-align: center; margin-top: ${size(2)}; }
h2 { font-size: ${size(10.8)}; text-transform: uppercase; letter-spacing: .4px; border-bottom: 1px solid #444; margin: ${size(7)} 0 ${size(3.5)}; }
.row { display: flex; justify-content: space-between; gap: 12px; }
.project { font-weight: bold; margin-top: ${size(3)}; }
ul { padding-left: 14px; }
li { margin-top: ${size(1)}; }
.job + .job { margin-top: ${size(4)}; }
.tech { padding-left: 14px; color: #333; }
</style></head><body>
<h1>${esc(s.name)}</h1><div class="contact">${contact}</div>
<h2>Profile</h2><p>${esc(doc.summary)}</p>
<h2>Technical Skills</h2>${doc.skills.map((g) => `<div><b>${esc(g.label)}:</b> ${esc(g.items.join(", "))}</div>`).join("")}
<h2>Work Experience</h2>${jobs}
${s.education.length ? `<h2>Education</h2>${education}` : ""}
</body></html>`;
}

// ---------- printing ----------

export type Printer = (html: string) => Promise<Buffer>;

const CHROMES = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
export const chromePath = (): string | null => process.env.CHROME_PATH || CHROMES.find((p) => existsSync(p)) || null;

const chromePrint: Printer = async (html) => {
  const bin = chromePath();
  if (!bin) throw new Error("Chrome or Chromium wasn't found: install it, or set CHROME_PATH in server/.env.");
  const dir = mkdtempSync(path.join(tmpdir(), "hireloop-pdf-"));
  try {
    const page = path.join(dir, "resume.html");
    const out = path.join(dir, "resume.pdf");
    writeFileSync(page, html);
    await promisify(execFile)(
      bin,
      ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${path.join(dir, "chrome")}`, "--no-pdf-header-footer", `--print-to-pdf=${out}`, pathToFileURL(page).href],
      { timeout: 60_000 },
    );
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};

let printer: Printer = chromePrint;
/** For tests. */
export const setPrinterForTest = (p: Printer | null) => void (printer = p ?? chromePrint);
/** 048: any page count (the Japanese documents). */
export const printPdf: Printer = (html) => printer(html);

export const pageCount = (pdf: Buffer): number => (pdf.toString("latin1").match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;

const SCALES = [1, 0.96, 0.93];

/** Prints the resume on one page if it can. `dropped` = ids of the bullets left out to make it fit. */
export async function renderOnePage(s: ResumeSource, doc: Doc): Promise<{ pdf: Buffer; pages: number; dropped: string[]; doc: Doc }> {
  let pdf!: Buffer;
  let pages = 0;
  for (const scale of SCALES) {
    pdf = await printer(resumeHtml(s, doc, scale));
    pages = pageCount(pdf);
    if (pages <= 1) return { pdf, pages, dropped: [], doc };
  }
  const dropped: string[] = [];
  let cut = doc;
  while (pages > 1 && dropped.length < 8) {
    const [sid, list] = Object.entries(cut.bullets).reduce((a, b) => (b[1].length > a[1].length ? b : a));
    if (list.length <= 1) break;
    dropped.push(list[list.length - 1].id);
    cut = { ...cut, bullets: { ...cut.bullets, [sid]: list.slice(0, -1) } };
    pdf = await printer(resumeHtml(s, cut, SCALES[SCALES.length - 1]));
    pages = pageCount(pdf);
  }
  return { pdf, pages, dropped, doc: cut };
}
