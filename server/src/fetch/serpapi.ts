// 032: Google Jobs through SerpApi (optional; SERPAPI_KEY in server/.env). One search = one paid call, first page
// (up to 10 jobs). The free plan has 250 searches a month; SERPAPI_MONTHLY_CAP stops fetching before that.
//   GET https://serpapi.com/search.json?engine=google_jobs&q=…&location=…&hl=en&api_key=…

import { sha256 } from "../lib/text.js";
import { jobText } from "./boards.js";
import { htmlToText } from "./html.js";
import { getJSON, SourceError } from "./http.js";
import type { SourceJob } from "./types.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "node developer | Bengaluru, India" → query + location. */
export function splitQuery(q: string): { q: string; location: string | null } {
  const [query, ...rest] = q.split("|");
  const location = rest.join("|").trim();
  return { q: query.trim(), location: location || null };
}

/**
 * "3 days ago" / "5 hours ago" / "30+ days ago" / "3+ weeks ago" / "Posted 2 days ago" / "today" / "yesterday"
 * → "3d" / "now" / "30d" / "21d" / "2d" / "now" / "1d" (Google Jobs; 033: Naukri, Indeed, Wellfound too).
 */
export function googleAge(v: string | null): string | null {
  if (!v) return null;
  const t = v.toLowerCase();
  if (/\b(today|just now|just posted|few (hours|minutes) ago)\b/.test(t)) return "now";
  if (/\byesterday\b/.test(t)) return "1d";
  const m = t.match(/(\d+)\+?\s*(minute|hour|day|week|month)s?\s+ago/);
  if (!m) return null;
  const n = Number(m[1]);
  const days = m[2] === "day" ? n : m[2] === "week" ? n * 7 : m[2] === "month" ? n * 30 : 0;
  return days === 0 ? "now" : `${days}d`;
}

/** Apply links often carry tracking parameters; they're not needed. */
export function stripTracking(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

export function parseSerpapi(query: string, json: unknown): SourceJob[] {
  return arr(obj(json).jobs_results).flatMap((raw) => {
    const j = obj(raw);
    const title = str(j.title);
    const company = str(j.company_name);
    if (!title || !company) return [];
    const location = str(j.location);
    const ext = obj(j.detected_extensions);
    const apply = arr(j.apply_options).map((a) => ({ title: str(obj(a).title), link: stripTracking(str(obj(a).link)) })).filter((a) => a.link);
    const applyUrl = apply[0]?.link ?? null;
    const via = str(j.via);
    const highlights = arr(j.job_highlights)
      .map((h) => `${str(obj(h).title) ?? ""}\n${arr(obj(h).items).map((i) => `- ${String(i)}`).join("\n")}`.trim())
      .filter(Boolean)
      .join("\n\n");
    const description = [htmlToText(str(j.description)), highlights].filter(Boolean).join("\n\n");
    return [{
      // Google's job_id isn't promised to stay the same between searches; company + title + location is.
      key: `sa:${sha256(`${company}|${title}|${location ?? ""}`.toLowerCase()).slice(0, 24)}`,
      source: "serpapi" as const, board: query, company, title, location,
      url: str(j.share_link) ?? applyUrl, applyUrl, publishedAt: null, postedLabel: googleAge(str(ext.posted_at)),
      text: jobText({
        title, company, location, applyUrl, description,
        details: [via ? `Listed ${via.toLowerCase().startsWith("via") ? via : `via ${via}`}` : null, str(ext.schedule_type) ? `Type: ${str(ext.schedule_type)}` : null,
          str(ext.salary) ? `Salary: ${str(ext.salary)}` : null, apply.length > 1 ? `Also on: ${apply.slice(1, 4).map((a) => a.title).filter(Boolean).join(", ")}` : null],
      }),
    }];
  });
}

/** 040: a location in Japan → Google's Japan results (gl=jp). */
const JAPAN_PLACE = /\b(japan|tokyo|osaka|kyoto|yokohama|nagoya|fukuoka|sapporo|kobe|sendai)\b/i;
export const googleCountry = (location: string | null): string | null => (location && JAPAN_PLACE.test(location) ? "jp" : null);

/** A failed search, with how many searches it used (they may count toward the SerpApi plan). */
export class SerpapiError extends Error {
  constructor(message: string, readonly calls: number) {
    super(message);
  }
}

/**
 * One Google Jobs search. A new (uncached) search often takes SerpApi 20–40 s, so it gets SERPAPI_TIMEOUT_MS
 * (60 s), and a timeout is retried once: SerpApi usually finishes the first one meanwhile and answers the retry
 * from its cache. `calls` counts both tries toward the monthly cap, to stay on the safe side.
 */
export async function fetchSerpapi(query: string, apiKey: string, timeoutMs = 60_000): Promise<{ jobs: SourceJob[]; calls: number }> {
  const { q, location } = splitQuery(query);
  const params = new URLSearchParams({ engine: "google_jobs", q, hl: "en", api_key: apiKey });
  if (location) params.set("location", location);
  const gl = googleCountry(location);
  if (gl) params.set("gl", gl);
  const url = `https://serpapi.com/search.json?${params}`;
  let calls = 0;
  let json: unknown;
  for (;;) {
    calls++;
    try {
      json = await getJSON(url, timeoutMs);
      break;
    } catch (err) {
      if (err instanceof SourceError && err.timedOut && calls < 2) continue;
      throw new SerpapiError(`${err instanceof Error ? err.message : String(err)}${calls > 1 ? " (tried twice)" : ""}`, calls);
    }
  }
  const err = str(obj(json).error);
  if (err && !/hasn't returned any results/i.test(err)) throw new SerpapiError(`SerpApi: ${err}`, calls);
  return { jobs: parseSerpapi(query, json), calls };
}
