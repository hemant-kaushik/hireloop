// 040: Japan Dev (japan-dev.com), read by the server. robots.txt allows /jobs and the sitemap.
//   1. The sitemap lists every job page: https://japan-dev.com/jobs/<company>/<slug>
//   2. The words in the link must fit your title keywords (no download otherwise).
//   3. Only jobs not stored yet are downloaded, one every 2–4 s, at most `maxJobs` per fetch.
//   4. Each page has a schema.org JobPosting (standard: title, company, description, salary, place) and Japan Dev's own
//      page data (__NUXT_DATA__) with the Japanese level, visa sponsorship, who may apply, remote level, apply link.
//      The page data is optional: if it's missing or changes, the job still comes in from the JobPosting.
// Parsers are pure (tested with synthetic pages); fetchJapanDev adds the HTTP calls.

import { ageLabel, jobText } from "./boards.js";
import { decodeEntities, htmlToText } from "./html.js";
import { getText } from "./http.js";
import type { SourceJob } from "./types.js";

export const JAPANDEV_SITEMAP = "https://japan-dev.com/cdn/sitemaps/sitemap.xml";
const JOB_URL = /^https:\/\/japan-dev\.com\/jobs\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/i;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

// ---------- sitemap ----------

/** Job page links in the sitemap, in order, without duplicates. */
export function parseSitemap(xml: string): string[] {
  const out = new Set<string>();
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const url = decodeEntities(m[1]).replace(/\/$/, "");
    if (JOB_URL.test(url)) out.add(url);
  }
  return [...out];
}

/** "…/jobs/dinii/dinii-senior-software-engineer-q41fc0" → slug "dinii-senior-software-engineer-q41fc0". */
export const jobSlug = (url: string): string | null => JOB_URL.exec(url)?.[2]?.toLowerCase() ?? null;

/** The title words in a job link: company words and the random id at the end removed.
 *  "dinii-senior-software-engineer-q41fc0" (company "dinii") → "senior software engineer". */
export function slugTitle(url: string): string {
  const m = JOB_URL.exec(url);
  if (!m) return "";
  const company = m[1].toLowerCase();
  let words = m[2].toLowerCase().split("-").filter(Boolean);
  if (words.length > 1 && /\d/.test(words[words.length - 1])) words = words.slice(0, -1); // "q41fc0"
  if (words.join("-").startsWith(`${company}-`)) words = words.slice(company.split("-").length);
  return words.join(" ");
}

// ---------- Nuxt page data ----------

/**
 * Nuxt writes its page data with "devalue": one flat JSON array where objects and arrays hold indexes into the array.
 * Arrays that start with a type name are wrappers (["Reactive", 5], ["Date", "2026-…"], ["Set", 1, 2]). Returns the
 * resolved value at index 0, or null if it isn't that format. Depth-limited and cycle-safe.
 */
export function readNuxtData(json: string): unknown {
  let a: unknown;
  try {
    a = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(a) || !a.length) return null;
  const flat = a;
  const memo = new Map<number, unknown>();
  const at = (i: unknown, depth: number): unknown => {
    if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= flat.length) return null; // -1 = undefined, …
    if (memo.has(i)) return memo.get(i);
    if (depth > 60) return null;
    const v = flat[i];
    let out: unknown;
    if (Array.isArray(v)) {
      if (typeof v[0] === "string") {
        const [type, ...rest] = v as [string, ...unknown[]];
        if (/^(Shallow)?(Reactive|Ref)$/.test(type)) out = at(rest[0], depth + 1);
        else if (type === "Date") out = typeof rest[0] === "string" ? rest[0] : null;
        else if (type === "Set") out = rest.map((x) => at(x, depth + 1));
        else out = null; // EmptyRef, Map, RegExp, BigInt, NuxtError, …: not needed
      } else {
        const list: unknown[] = [];
        memo.set(i, list);
        for (const x of v) list.push(at(x, depth + 1));
        return list;
      }
    } else if (v && typeof v === "object") {
      const o: Obj = {};
      memo.set(i, o);
      for (const [k, x] of Object.entries(v)) o[k] = at(x, depth + 1);
      return o;
    } else out = v;
    memo.set(i, out);
    return out;
  };
  return at(0, 0);
}

/** Of the objects for which `match` is true, the one with the most filled-in fields. A job page lists its own job
 *  twice: the full record, and a shorter copy in "featured jobs". */
function findFullest(root: unknown, match: (o: Obj) => boolean): Obj | null {
  const seen = new Set<unknown>();
  const stack: unknown[] = [root];
  let best: Obj | null = null;
  let bestScore = -1;
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== "object" || seen.has(v)) continue;
    seen.add(v);
    if (!Array.isArray(v) && match(v as Obj)) {
      const score = Object.values(v).filter((x) => x !== null && x !== undefined && x !== "").length;
      if (score > bestScore) [best, bestScore] = [v as Obj, score];
    }
    for (const x of Array.isArray(v) ? v : Object.values(v)) if (x && typeof x === "object") stack.push(x);
  }
  return best;
}

// ---------- one job page ----------

function jsonLdJob(html: string): Obj | null {
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let j: unknown;
    try {
      j = JSON.parse(m[1]);
    } catch {
      continue;
    }
    for (const x of [j, ...arr(obj(j)["@graph"]), ...(Array.isArray(j) ? j : [])]) {
      const t = obj(x)["@type"];
      if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) return obj(x);
    }
  }
  return null;
}

function nuxtJob(html: string, slug: string): Obj | null {
  const m = /<script[^>]*id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m) return null;
  return findFullest(readNuxtData(m[1]), (o) => typeof o.slug === "string" && o.slug.toLowerCase() === slug && ("japanese_level_enum" in o || "sponsors_visas" in o));
}

/** "japanese_level_business_level" → "business"; "remote_level_full_japan" → "full japan". */
const enumWords = (v: unknown, prefix: string): string | null => {
  const s = str(v);
  if (!s || !s.startsWith(prefix)) return null;
  return s.slice(prefix.length).replace(/_level$/, "").replace(/_/g, " ").trim() || null;
};

const REMOTE: Record<string, string> = {
  none: "no (in office)",
  partial: "partly",
  "around office": "partly (live near the office)",
  "full japan": "fully remote, within Japan",
  "full worldwide": "fully remote, worldwide",
};

const yen = (n: number) => `¥${Math.round(n).toLocaleString("en-US")}`;

/** "¥9,000,000–¥15,000,000 a year" from the page data or the JobPosting's baseSalary. */
function salaryLine(nj: Obj | null, ld: Obj): string | null {
  let min = num(nj?.salary_min);
  let max = num(nj?.salary_max);
  let currency = "JPY";
  let unit = "YEAR";
  if (!min && !max) {
    const b = obj(ld.baseSalary);
    const v = obj(b.value);
    currency = str(b.currency) ?? "JPY";
    unit = str(v.unitText) ?? "YEAR";
    min = num(v.minValue) ?? num(v.value);
    max = num(v.maxValue);
  }
  if (!min && !max) return null;
  const fmt = (n: number) => (currency === "JPY" ? yen(n) : `${currency} ${Math.round(n).toLocaleString("en-US")}`);
  const range = min && max && max !== min ? `${fmt(min)}–${fmt(max)}` : fmt((min ?? max) as number);
  return `${range} ${unit.toUpperCase() === "YEAR" ? "a year" : `per ${unit.toLowerCase()}`}`;
}

/** Who may apply, from the page data; else from the JobPosting's applicantLocationRequirements. */
function abroadLine(nj: Obj | null, ld: Obj): string | null {
  const where = enumWords(nj?.candidate_location, "candidate_location_");
  if (where === "anywhere") return "yes";
  if (where && /japan/.test(where)) return "no (must already live in Japan)";
  const countries = arr(ld.applicantLocationRequirements).map((c) => (str(obj(c).name) ?? str(c) ?? "").toUpperCase()).filter(Boolean);
  if (!countries.length) return null;
  return countries.some((c) => c !== "JP" && c !== "JAPAN") ? "yes" : "no (must already live in Japan)";
}

function locationOf(nj: Obj | null, ld: Obj): string {
  const places = arr(ld.jobLocation).map((p) => obj(obj(p).address));
  const city = str(nj?.location) ?? places.map((a) => str(a.addressLocality) ?? str(a.addressRegion)).find(Boolean) ?? null;
  return city && !/japan/i.test(city) ? `${city}, Japan` : (city ?? "Japan");
}

/** One Japan Dev job page → SourceJob, or null if it has no JobPosting with a title, company and description. */
export function parseJapanDevJob(url: string, html: string, now = Date.now()): SourceJob | null {
  const slug = jobSlug(url);
  const ld = jsonLdJob(html);
  if (!slug || !ld) return null;
  const nj = nuxtJob(html, slug);
  const title = str(ld.title) ?? str(nj?.title);
  const company = str(obj(ld.hiringOrganization).name) ?? str(obj(nj?.company).name);
  const description = htmlToText(str(ld.description) ?? str(nj?.raw_content));
  if (!title || !company || !description) return null;

  const location = locationOf(nj, ld);
  const japanese = enumWords(nj?.japanese_level_enum, "japanese_level_");
  const english = enumWords(nj?.english_level_enum, "english_level_");
  const visa = enumWords(nj?.sponsors_visas, "sponsors_visas_");
  const remote = enumWords(nj?.remote_level, "remote_level_");
  const type = enumWords(nj?.employment_type, "employment_type_") ?? (str(ld.employmentType)?.toLowerCase().replace(/_/g, "-") ?? null);
  const level = enumWords(nj?.seniority_level, "seniority_level_");
  const applyUrl = str(nj?.application_url) && /^https?:\/\//i.test(str(nj?.application_url) as string) ? (str(nj?.application_url) as string) : url;
  const applyEmail = str(nj?.application_email);
  const publishedAt = Date.parse(str(nj?.published_at) ?? str(ld.datePosted) ?? "") || null;

  return {
    key: `jd:${slug}`, source: "japandev", board: "japan-dev.com", company, title, location, url, applyUrl,
    publishedAt, postedLabel: ageLabel(publishedAt, now),
    text: jobText({
      title, company, location, applyUrl, description,
      details: [
        (() => { const s = salaryLine(nj, ld); return s ? `Salary: ${s}` : null; })(),
        japanese ? `Japanese: ${japanese}` : null,
        nj?.is_japanese_only === true ? "Japanese-only posting" : null,
        english ? `English: ${english}` : null,
        visa && visa !== "unknown" ? `Visa sponsorship: ${visa}` : null,
        (() => { const a = abroadLine(nj, ld); return a ? `Apply from abroad: ${a}` : null; })(),
        remote ? `Remote: ${REMOTE[remote] ?? remote}` : null,
        type ? `Type: ${type}` : null,
        level ? `Level: ${level}` : null,
        applyEmail && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(applyEmail) ? `Apply by email: ${applyEmail}` : null,
      ],
    }),
  };
}

// ---------- fetcher ----------

export type JapanDevOptions = {
  isKnown: (key: string) => boolean; // already stored: not downloaded again
  fits: (title: string) => boolean; // the title gate (your keywords)
  maxJobs: number; // job pages per fetch
  delayMs: () => number; // wait before each job page
};
export type JapanDevResult = { jobs: SourceJob[]; found: number; calls: number; skipped: number; failed: string[] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The sitemap, then each new fitting job page (one at a time). A failed page is skipped, not fatal. */
export async function fetchJapanDev(o: JapanDevOptions): Promise<JapanDevResult> {
  const urls = parseSitemap(await getText(JAPANDEV_SITEMAP));
  if (!urls.length) throw new Error(`${JAPANDEV_SITEMAP}: no job links found (did the sitemap change?)`);
  const todo = urls.filter((u) => !o.isKnown(`jd:${jobSlug(u)}`) && o.fits(slugTitle(u)));
  const r: JapanDevResult = { jobs: [], found: urls.length, calls: 1, skipped: Math.max(0, todo.length - o.maxJobs), failed: [] };
  for (const url of todo.slice(0, o.maxJobs)) {
    await sleep(o.delayMs());
    r.calls++;
    try {
      const job = parseJapanDevJob(url, await getText(url));
      if (job) r.jobs.push(job);
      else r.failed.push(`${url}: no job data on the page`);
    } catch (err) {
      r.failed.push((err instanceof Error ? err.message : String(err)).slice(0, 200));
    }
  }
  return r;
}
