// 032: company job boards with public JSON APIs (no key). Each parser turns one API response into SourceJob[];
// parsers are pure (tested with recorded fixtures), fetchers add the HTTP calls.
//   Greenhouse https://boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true   (+ /v1/boards/<slug> for the name)
//   Lever      https://api.lever.co/v0/postings/<slug>?mode=json                    (EU accounts: api.eu.lever.co)
//   Ashby      https://api.ashbyhq.com/posting-api/job-board/<slug>

import { sha256 } from "../lib/text.js";
import { htmlToText } from "./html.js";
import { getJSON, SourceError } from "./http.js";
import type { JobSource, SourceJob } from "./types.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "3d" from a publish date (the post-age filter reads labels like LinkedIn's). */
export function ageLabel(at: number | null, now = Date.now()): string | null {
  if (!at || !Number.isFinite(at)) return null;
  const days = Math.floor(Math.max(0, now - at) / 86_400_000);
  return days === 0 ? "now" : `${days}d`;
}

const dateMs = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Header lines (title, company, location, details, apply link), a blank line, then the description. */
export function jobText(p: { title: string; company: string; location: string | null; details: (string | null)[]; applyUrl: string | null; description: string }): string {
  const head = [
    p.title,
    `Company: ${p.company}`,
    p.location ? `Location: ${p.location}` : null,
    ...p.details,
    p.applyUrl ? `Apply: ${p.applyUrl}` : null,
  ].filter((l): l is string => !!l);
  return `${head.join("\n")}\n\n${p.description}`.trim();
}

/** "acme-labs" → "Acme Labs", when the board doesn't say its company name. */
export const nameFromSlug = (slug: string): string => slug.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// ---------- Greenhouse ----------

export function parseGreenhouse(slug: string, company: string, json: unknown, now = Date.now()): SourceJob[] {
  return arr(obj(json).jobs).flatMap((raw) => {
    const j = obj(raw);
    const title = str(j.title);
    if (!title || j.id === undefined) return [];
    const location = str(obj(j.location).name);
    const url = str(j.absolute_url);
    const publishedAt = dateMs(j.first_published) ?? dateMs(j.updated_at);
    const dept = arr(j.departments).map((d) => str(obj(d).name)).filter(Boolean).join(", ");
    return [{
      key: `gh:${slug}:${String(j.id)}`, source: "greenhouse" as const, board: slug, company, title, location, url, applyUrl: url,
      publishedAt, postedLabel: ageLabel(publishedAt, now),
      text: jobText({ title, company, location, details: [dept ? `Team: ${dept}` : null], applyUrl: url, description: htmlToText(str(j.content)) }),
    }];
  });
}

// ---------- Lever ----------

export function parseLever(slug: string, company: string, json: unknown, now = Date.now()): SourceJob[] {
  return arr(json).flatMap((raw) => {
    const j = obj(raw);
    const title = str(j.text);
    const id = str(j.id);
    if (!title || !id) return [];
    const c = obj(j.categories);
    const all = arr(c.allLocations).map(str).filter(Boolean) as string[];
    const location = str(c.location) ?? (all.length ? all.join(" / ") : null);
    const url = str(j.hostedUrl);
    const applyUrl = str(j.applyUrl) ?? url;
    const publishedAt = dateMs(j.createdAt); // not in Lever's docs table; used when present
    const lists = arr(j.lists).map((l) => `${str(obj(l).text) ?? ""}\n${htmlToText(str(obj(l).content))}`).join("\n\n");
    const description = [str(j.descriptionPlain) ?? htmlToText(str(j.description)), lists, str(j.additionalPlain) ?? htmlToText(str(j.additional))]
      .filter(Boolean).join("\n\n");
    const workplace = str(j.workplaceType);
    return [{
      key: `lv:${slug}:${id}`, source: "lever" as const, board: slug, company, title, location, url, applyUrl, publishedAt, postedLabel: ageLabel(publishedAt, now),
      text: jobText({
        title, company, location, applyUrl, description,
        details: [str(c.team) ? `Team: ${str(c.team)}` : null, str(c.commitment) ? `Type: ${str(c.commitment)}` : null,
          workplace && workplace !== "unspecified" ? `Workplace: ${workplace}` : null, str(j.salaryDescriptionPlain)],
      }),
    }];
  });
}

// ---------- Ashby ----------

export function parseAshby(slug: string, company: string, json: unknown, now = Date.now()): SourceJob[] {
  return arr(obj(json).jobs).flatMap((raw) => {
    const j = obj(raw);
    const title = str(j.title);
    const url = str(j.jobUrl);
    if (!title || !url || j.isListed === false) return [];
    const secondary = arr(j.secondaryLocations).map((l) => str(obj(l).location)).filter(Boolean) as string[];
    const location = [str(j.location), ...secondary].filter(Boolean).join(" / ") || null;
    const publishedAt = dateMs(j.publishedAt);
    const applyUrl = str(j.applyUrl) ?? url;
    const id = str(j.id) ?? sha256(url).slice(0, 16); // Ashby's docs don't promise an id; the job URL is stable
    return [{
      key: `ab:${slug}:${id}`, source: "ashby" as const, board: slug, company, title, location, url, applyUrl, publishedAt, postedLabel: ageLabel(publishedAt, now),
      text: jobText({
        title, company, location, applyUrl, description: str(j.descriptionPlain) ?? htmlToText(str(j.descriptionHtml)),
        details: [str(j.team) ? `Team: ${str(j.team)}` : str(j.department) ? `Team: ${str(j.department)}` : null,
          str(j.employmentType) ? `Type: ${str(j.employmentType)}` : null, j.isRemote === true ? "Remote: yes" : str(j.workplaceType) ? `Workplace: ${str(j.workplaceType)}` : null],
      }),
    }];
  });
}

// ---------- fetchers ----------

export type BoardFetch = { jobs: SourceJob[]; company: string };

const enc = encodeURIComponent;

async function fetchGreenhouse(slug: string): Promise<BoardFetch> {
  const jobs = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${enc(slug)}/jobs?content=true`);
  let company = nameFromSlug(slug);
  try {
    company = str(obj(await getJSON(`https://boards-api.greenhouse.io/v1/boards/${enc(slug)}`)).name) ?? company;
  } catch {
    /* the name is nice to have */
  }
  return { jobs: parseGreenhouse(slug, company, jobs), company };
}

async function fetchLever(slug: string): Promise<BoardFetch> {
  const company = nameFromSlug(slug);
  try {
    return { jobs: parseLever(slug, company, await getJSON(`https://api.lever.co/v0/postings/${enc(slug)}?mode=json`)), company };
  } catch (err) {
    if (!(err instanceof SourceError) || err.status !== 404) throw err;
    return { jobs: parseLever(slug, company, await getJSON(`https://api.eu.lever.co/v0/postings/${enc(slug)}?mode=json`)), company }; // EU accounts
  }
}

async function fetchAshby(slug: string): Promise<BoardFetch> {
  const company = nameFromSlug(slug);
  return { jobs: parseAshby(slug, company, await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${enc(slug)}`)), company };
}

export const FETCH_BOARD: Record<Exclude<JobSource, "serpapi">, (slug: string) => Promise<BoardFetch>> = {
  greenhouse: fetchGreenhouse,
  lever: fetchLever,
  ashby: fetchAshby,
};
