// POST /api/ingest — the extension delivers captured posts here. Accept fast, process later:
// this only stores and dedupes, it never calls an LLM.

import { Router } from "express";
import { db, sharedDb } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { currentProfileId, listProfileIds, withProfile } from "../profiles/index.js";
import { requestedProfile } from "./profiles.js";
import { SOURCE_NAMES, type SiteSource, type SourceJob } from "../sources/types.js";
import { ageLabel, jobText } from "../sources/boards.js";
import { googleAge } from "../sources/serpapi.js";
import { cleanText, extractEmails, extractPhones, sha256, textHash } from "../lib/text.js";

export const MAX_BATCH = 100;
const MAX_TEXT = 20_000;
const KEY_RE = /^(urn:li:(activity|ugcPost|share):\d{5,25}|ck:[A-Za-z0-9_-]{16,128})$/;
const QUALITIES = new Set(["ok", "fallback", "raw", "truncated"]);
const SOURCES = new Set(["feed", "search", "profile", "other"]);

export type IncomingPost = {
  key?: unknown;
  author?: unknown;
  authorHeadline?: unknown;
  authorUrl?: unknown;
  text?: unknown;
  rawText?: unknown;
  url?: unknown;
  postedLabel?: unknown;
  pageUrl?: unknown;
  parseQuality?: unknown;
  jobUrl?: unknown;
  source?: unknown;
};

type CleanPost = {
  key: string;
  author: string | null;
  authorHeadline: string | null;
  authorUrl: string | null;
  text: string;
  rawText: string;
  url: string | null;
  postedLabel: string | null;
  pageUrl: string | null;
  parseQuality: string;
  jobUrl: string | null;
  source: string;
};

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
};

/** Only LinkedIn https links are stored (they are rendered as links in the UI). */
export function linkedinUrl(v: unknown, opts: { keepQuery?: boolean } = {}): string | null {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || !/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    if (!opts.keepQuery) u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/** Validates and normalizes one post. Returns a reason string if it can't be used. */
export function cleanPost(p: IncomingPost): CleanPost | string {
  if (!p || typeof p !== "object") return "not an object";
  const text = cleanText(str(p.text, MAX_TEXT) ?? "");
  const rawText = cleanText(str(p.rawText, MAX_TEXT) ?? "");
  const author = str(p.author, 200);
  if (!text && !rawText) return "no text";

  let key = str(p.key, 200);
  if (key && !KEY_RE.test(key)) return `bad key: ${key.slice(0, 40)}`;
  // No LinkedIn id at all: derive a stable one from author + text.
  if (!key) key = `tx:${sha256(`${(author ?? "").toLowerCase()}\n${textHash(text || rawText)}`).slice(0, 32)}`;

  const quality = typeof p.parseQuality === "string" && QUALITIES.has(p.parseQuality) ? p.parseQuality : "ok";
  const source = typeof p.source === "string" && SOURCES.has(p.source) ? p.source : "other";
  return {
    key,
    author,
    authorHeadline: str(p.authorHeadline, 300),
    authorUrl: linkedinUrl(p.authorUrl),
    text,
    rawText,
    url: linkedinUrl(p.url),
    postedLabel: str(p.postedLabel, 40),
    pageUrl: linkedinUrl(p.pageUrl),
    parseQuality: quality,
    jobUrl: linkedinUrl(p.jobUrl),
    source,
  };
}

type ExistingRow = { id: number; urn: string; author: string | null; text: string; raw_text: string; status: string; job_url: string | null };

const q = {
  byKey: db.prepare("SELECT id, urn, author, text, raw_text, status, job_url FROM posts WHERE urn = ?"),
  byHash: db.prepare(
    "SELECT id, urn, author, text, raw_text, status, job_url FROM posts WHERE text_hash = ? AND text_hash != ? ORDER BY id LIMIT 20",
  ),
  insert: db.prepare(`
    INSERT INTO posts (urn, text_hash, author, author_headline, author_url, text, raw_text, url, emails,
                       posted_label, page_url, parse_quality, status, reject_reason, seen_at, job_url, source, phones)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  updateText: db.prepare(`
    UPDATE posts SET text = ?, raw_text = ?, text_hash = ?, emails = ?, parse_quality = ?, job_url = COALESCE(job_url, ?), phones = ?
    WHERE id = ?`),
  setKey: db.prepare("UPDATE posts SET urn = ? WHERE id = ?"),
  // Fill fields an older parser version missed (e.g. headline/time before 005).
  fillMeta: db.prepare(`
    UPDATE posts SET author_headline = COALESCE(author_headline, ?), posted_label = COALESCE(posted_label, ?),
                     author_url = COALESCE(author_url, ?), job_url = COALESCE(job_url, ?)
    WHERE id = ?`),
};

const EMPTY_HASH = textHash("");

export type IngestResult = { received: number; inserted: number; updated: number; duplicates: number; seen: number; invalid: number; errors: string[] };

/** Stores a batch in one transaction. Exported for tests. */
export function ingestPosts(posts: IncomingPost[]): IngestResult {
  const r: IngestResult = { received: posts.length, inserted: 0, updated: 0, duplicates: 0, seen: 0, invalid: 0, errors: [] };
  db.exec("BEGIN");
  try {
    for (const raw of posts) {
      const p = cleanPost(raw);
      if (typeof p === "string") {
        r.invalid++;
        if (r.errors.length < 10) r.errors.push(p);
        continue;
      }
      const body = p.text || p.rawText;
      const hash = textHash(body);
      const emails = JSON.stringify(extractEmails(body));
      const phones = JSON.stringify(extractPhones(body)); // 021

      // 1. Same key: already stored. Keep the longer text (the user may have expanded "…more").
      const existing = q.byKey.get(p.key) as ExistingRow | undefined;
      if (existing) {
        const oldBody = existing.text || existing.raw_text;
        if (body.length > oldBody.length && (existing.status === "new" || existing.status === "duplicate")) {
          q.updateText.run(p.text, p.rawText, hash, emails, p.parseQuality, p.jobUrl, phones, existing.id);
          logEvent(existing.id, "ingest_updated", { oldLength: oldBody.length, newLength: body.length });
          r.updated++;
        } else {
          q.fillMeta.run(p.authorHeadline, p.postedLabel, p.authorUrl, p.jobUrl, existing.id);
          r.seen++;
        }
        continue;
      }

      // 2. Same text under another key.
      let status = "new";
      let rejectReason: string | null = null;
      const sameText = q.byHash.all(hash, EMPTY_HASH) as ExistingRow[];
      if (sameText.length) {
        const sameAuthor = sameText.find((s) => (s.author ?? "").toLowerCase() === (p.author ?? "").toLowerCase());
        if (sameAuthor) {
          // Same post, new key: don't store it twice. If the stored key was only derived from the
          // text (tx:) and LinkedIn's real key is known now, upgrade it, so later text growth
          // ("…more") matches by key instead of creating a second row.
          const upgrade = sameAuthor.urn.startsWith("tx:") && !p.key.startsWith("tx:");
          if (upgrade) q.setKey.run(p.key, sameAuthor.id);
          q.fillMeta.run(p.authorHeadline, p.postedLabel, p.authorUrl, p.jobUrl, sameAuthor.id);
          logEvent(sameAuthor.id, "ingest_rekey", upgrade ? { from: sameAuthor.urn, to: p.key } : { key: p.key });
          r.seen++;
          continue;
        }
        status = "duplicate";
        rejectReason = `same text as post #${sameText[0].id}`;
      }

      const res = q.insert.run(
        p.key, hash, p.author, p.authorHeadline, p.authorUrl, p.text, p.rawText, p.url, emails,
        p.postedLabel, p.pageUrl, p.parseQuality, status, rejectReason, Date.now(), p.jobUrl, p.source, phones,
      );
      const id = Number(res.lastInsertRowid);
      if (status === "duplicate") {
        logEvent(id, "ingest_duplicate", { of: sameText[0].id });
        r.duplicates++;
      } else {
        logEvent(id, "ingest_inserted", { key: p.key, parseQuality: p.parseQuality, source: p.source });
        r.inserted++;
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return r;
}

// ---------- 032: jobs fetched from job boards / Google Jobs ----------

const qj = {
  byKey: db.prepare("SELECT id FROM posts WHERE urn = ?"),
  byDedupe: db.prepare("SELECT id, urn, source_links FROM posts WHERE dedupe_key = ? ORDER BY id LIMIT 1"),
  current: db.prepare(
    "SELECT id, text, status, decision, parse_quality, (SELECT COUNT(*) FROM drafts d WHERE d.post_id = posts.id) AS drafts FROM posts WHERE id = ?",
  ),
  upgrade: db.prepare(
    `UPDATE posts SET text = ?, text_hash = ?, emails = ?, phones = ?, parse_quality = ?, posted_label = COALESCE(posted_label, ?),
       job_url = COALESCE(job_url, ?) WHERE id = ?`,
  ),
  reopen: db.prepare("UPDATE posts SET status = 'new', reject_reason = NULL WHERE id = ?"),
  insert: db.prepare(`
    INSERT INTO posts (urn, text_hash, author, author_headline, text, raw_text, url, emails, posted_label, parse_quality,
                       status, seen_at, job_url, source, phones, dedupe_key, source_links)
    VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?)`),
  setLinks: db.prepare("UPDATE posts SET source_links = ? WHERE id = ?"),
};

/** Only http(s) links are stored for job-board posts (they're rendered as links). */
export function webUrl(v: unknown): string | null {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Same company + title + city = the same job, whichever source it came from. */
export const dedupeKey = (j: Pick<SourceJob, "company" | "title" | "location">): string =>
  sha256(`${norm(j.company)}|${norm(j.title)}|${norm((j.location ?? "").split(/[,;/(|]/)[0])}`).slice(0, 32);

type Link = { source: string; url: string | null };

/** 033: a longer text than this replaces a stored one (search snippet → the job's full description). */
const UPGRADE_MIN_CHARS = 50;

/**
 * 033: you opened a job whose search card was stored earlier: its full text replaces the snippet. A job already
 * processed but not decided (no drafts) goes back to `new`, so Process reads the full description (1 LLM call).
 * A job you decided on keeps its status. Returns true if the text changed.
 */
function upgradeText(id: number, j: SourceJob, text: string): boolean {
  const cur = qj.current.get(id) as { id: number; text: string; status: string; decision: string | null; parse_quality: string; drafts: number } | undefined;
  if (!cur || text.length < cur.text.length + UPGRADE_MIN_CHARS) return false;
  qj.upgrade.run(text, textHash(text), JSON.stringify(extractEmails(text)), JSON.stringify(extractPhones(text)), j.partial ? "truncated" : "ok", j.postedLabel, webUrl(j.applyUrl), id);
  const reopen = !["new", "duplicate"].includes(cur.status) && cur.decision === null && cur.drafts === 0;
  if (reopen) qj.reopen.run(id);
  logEvent(id, "ingest_updated", {
    source: j.source, key: j.key, oldLength: cur.text.length, newLength: text.length,
    ...(j.via ? { via: j.via } : {}), ...(reopen ? { reprocess: true, was: cur.status } : {}),
  });
  return true;
}

/**
 * Stores fetched jobs (032) in the current profile. Same key → already stored (seen). Same company + title + city
 * from another source → its link is added to the stored post (seen), not a second row. Exported for tests.
 */
export function ingestJobs(jobs: SourceJob[]): IngestResult {
  const r: IngestResult = { received: jobs.length, inserted: 0, updated: 0, duplicates: 0, seen: 0, invalid: 0, errors: [] };
  db.exec("BEGIN");
  try {
    for (const j of jobs) {
      if (!j.key || !j.title || !j.company) {
        r.invalid++;
        continue;
      }
      const text = cleanText(j.text).slice(0, MAX_TEXT);
      const known = qj.byKey.get(j.key) as { id: number } | undefined;
      if (known) {
        if (upgradeText(known.id, j, text)) r.updated++;
        else r.seen++;
        continue;
      }
      const link: Link = { source: j.source, url: webUrl(j.url) ?? webUrl(j.applyUrl) };
      const dk = dedupeKey(j);
      const same = qj.byDedupe.get(dk) as { id: number; urn: string; source_links: string | null } | undefined;
      if (same) {
        const links = JSON.parse(same.source_links ?? "[]") as Link[];
        if (!links.some((l) => l.source === link.source && l.url === link.url)) {
          qj.setLinks.run(JSON.stringify([...links, link]), same.id);
          logEvent(same.id, "source_also_seen", { source: j.source, key: j.key, url: link.url });
        }
        if (upgradeText(same.id, j, text)) r.updated++;
        else r.duplicates++;
        continue;
      }
      const res = qj.insert.run(
        j.key, textHash(text), j.company.slice(0, 200), `${SOURCE_NAMES[j.source]}${j.location ? ` · ${j.location}` : ""}`.slice(0, 300),
        text, webUrl(j.url), JSON.stringify(extractEmails(text)), j.postedLabel, j.partial ? "truncated" : "ok", Date.now(), webUrl(j.applyUrl), j.source,
        JSON.stringify(extractPhones(text)), dk, JSON.stringify([link]),
      );
      logEvent(Number(res.lastInsertRowid), "ingest_inserted", { key: j.key, source: j.source, board: j.board });
      r.inserted++;
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return r;
}

// ---------- 033: jobs the extension read on Naukri, Indeed, Wellfound, Instahyre ----------

/** Each site's key format and the hosts its job links may point to. */
const SITES: Record<SiteSource, { key: RegExp; host: RegExp }> = {
  naukri: { key: /^nk:\d{6,16}$/, host: /(^|\.)naukri\.com$/i },
  indeed: { key: /^in:[0-9a-f]{12,20}$/, host: /(^|\.)indeed\.com$/i },
  wellfound: { key: /^wf:\d{3,12}$/, host: /(^|\.)wellfound\.com$/i },
  instahyre: { key: /^ih:[0-9a-f]{8}$/, host: /(^|\.)instahyre\.com$/i },
};
const listOf = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter((x): x is string => !!x).slice(0, n) : []);

/** One job from the extension → SourceJob (text built like 032's), or why it can't be used. */
export function cleanSiteJob(raw: unknown): SourceJob | string {
  if (!raw || typeof raw !== "object") return "not an object";
  const o = raw as Record<string, unknown>;
  const site = String(o.site ?? "") as SiteSource;
  const rule = SITES[site];
  if (!rule) return `unknown site: ${String(o.site).slice(0, 20)}`;
  const key = str(o.key, 40);
  if (!key || !rule.key.test(key)) return `bad key for ${site}: ${String(o.key).slice(0, 40)}`;
  const title = str(o.title, 200);
  const company = str(o.company, 200);
  if (!title || !company) return "title and company are required";
  const url = webUrl(o.url);
  let host = "";
  try {
    host = url ? new URL(url).hostname : "";
  } catch {
    /* checked below */
  }
  if (!url || !url.startsWith("https:") || !rule.host.test(host)) return `the job link must be on ${site}`;
  const location = str(o.location, 200);
  const description = cleanText(str(o.description, MAX_TEXT) ?? "");
  const skills = listOf(o.skills, 30, 60);
  const postedAt = typeof o.postedAt === "string" ? Date.parse(o.postedAt) : NaN;
  const postedText = str(o.postedText, 40);
  const experience = str(o.experience, 60);
  const salary = str(o.salary, 80);
  return {
    key, source: site, board: site, company, title, location, url, applyUrl: webUrl(o.applyUrl),
    publishedAt: Number.isFinite(postedAt) ? postedAt : null,
    postedLabel: Number.isFinite(postedAt) ? ageLabel(postedAt) : googleAge(postedText),
    partial: o.partial === true,
    ...(o.via === "jd_fetch" ? { via: "jd_fetch" as const } : {}),
    text: jobText({
      title, company, location, applyUrl: url, description,
      details: [experience ? `Experience: ${experience}` : null, salary ? `Salary: ${salary}` : null, skills.length ? `Skills: ${skills.join(", ")}` : null],
    }),
  };
}

/** Stores extension jobs in every profile (like a capture). Exported for tests. */
export function ingestSiteJobs(rawJobs: unknown[]): IngestResult & { profiles?: Record<string, IngestResult> } {
  const jobs: SourceJob[] = [];
  const errors: string[] = [];
  for (const raw of rawJobs) {
    const j = cleanSiteJob(raw);
    if (typeof j === "string") errors.push(j);
    else jobs.push(j);
  }
  const ids = listProfileIds();
  const byProfile: Record<string, IngestResult> = {};
  for (const id of ids) byProfile[id] = withProfile(id, () => ingestJobs(jobs));
  const first = byProfile[ids[0]];
  return { ...first, received: rawJobs.length, invalid: errors.length, errors: errors.slice(0, 10), ...(ids.length > 1 ? { profiles: byProfile } : {}) };
}

export const ingestRouter = Router();

// ---------- 034: full JD for approved job-site jobs (read by the extension while you're on that site) ----------

/** Sites whose jobs have their own page the extension can read (Instahyre's open in a pop-up: none). */
export const JD_FETCH_SITES = ["naukri", "indeed", "wellfound"] as const;
export const JD_MAX_ATTEMPTS = 3;
export const JD_COOLDOWN_MS = 30 * 60_000;

export type PendingJd = { key: string; url: string; title: string; company: string };

/**
 * Approved (accepted), snippet-only jobs of one site, from every profile, one entry per key. Jobs tried
 * JD_MAX_ATTEMPTS times, or tried in the last JD_COOLDOWN_MS, are left out.
 */
export function pendingJd(site: string, limit = 10, now = Date.now()): PendingJd[] {
  if (!(JD_FETCH_SITES as readonly string[]).includes(site)) return [];
  const tries = new Map(
    (sharedDb().prepare("SELECT key, attempts, last_at FROM jd_fetch").all() as { key: string; attempts: number; last_at: number }[]).map((t) => [t.key, t]),
  );
  const out = new Map<string, PendingJd>();
  for (const id of listProfileIds()) {
    const rows = withProfile(id, () =>
      db.prepare(
        `SELECT urn AS key, url, author AS company, text FROM posts
         WHERE source = ? AND decision = 'accepted' AND parse_quality = 'truncated' AND url IS NOT NULL ORDER BY decided_at`,
      ).all(site),
    ) as { key: string; url: string; company: string; text: string }[];
    for (const r of rows) {
      const t = tries.get(r.key);
      if (out.has(r.key) || (t && (t.attempts >= JD_MAX_ATTEMPTS || now - t.last_at < JD_COOLDOWN_MS))) continue;
      out.set(r.key, { key: r.key, url: r.url, company: r.company, title: r.text.split("\n")[0] });
    }
  }
  return [...out.values()].slice(0, limit);
}

/** A failed try: counted (after JD_MAX_ATTEMPTS the job is no longer offered) and logged in each profile that has it. */
export function jdFailed(keyRaw: unknown, reasonRaw: unknown, now = Date.now()): { attempts: number } {
  const key = str(keyRaw, 40);
  if (!key || !Object.values(SITES).some((s) => s.key.test(key))) throw Object.assign(new Error("bad key"), { status: 400 });
  const reason = (str(reasonRaw, 300) ?? "unknown").slice(0, 300);
  sharedDb()
    .prepare(
      `INSERT INTO jd_fetch (key, attempts, last_at, last_error) VALUES (?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1, last_at = excluded.last_at, last_error = excluded.last_error`,
    )
    .run(key, now, reason);
  const { attempts } = sharedDb().prepare("SELECT attempts FROM jd_fetch WHERE key = ?").get(key) as { attempts: number };
  for (const id of listProfileIds()) {
    withProfile(id, () => {
      const p = qj.byKey.get(key) as { id: number } | undefined;
      if (p) logEvent(p.id, "jd_fetch_failed", { key, reason, attempts, gave_up: attempts >= JD_MAX_ATTEMPTS });
    });
  }
  return { attempts };
}

ingestRouter.get("/jobs/pending-jd", (req, res) => {
  const site = typeof req.query.site === "string" ? req.query.site : "";
  res.json({ ok: true, site, jobs: pendingJd(site) });
});

ingestRouter.post("/jobs/jd-failed", (req, res) => {
  try {
    const b = (req.body ?? {}) as { key?: unknown; reason?: unknown };
    res.json({ ok: true, ...jdFailed(b.key, b.reason) });
  } catch (err) {
    res.status((err as { status?: number }).status ?? 400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

ingestRouter.post("/jobs", (req, res) => {
  const jobs = (req.body as { jobs?: unknown })?.jobs;
  if (!Array.isArray(jobs)) return void res.status(400).json({ ok: false, error: "Body must be { jobs: [...] }" });
  if (jobs.length > MAX_BATCH) return void res.status(413).json({ ok: false, error: `At most ${MAX_BATCH} jobs per request` });
  const r = ingestSiteJobs(jobs);
  if (r.inserted || r.updated || r.invalid) {
    console.log(`[ingest:jobs] ${r.received} received · ${r.inserted} new · ${r.updated} fuller text · ${r.duplicates} also seen · ${r.seen} seen · ${r.invalid} invalid`);
  }
  res.json({ ok: true, ...r });
});

ingestRouter.post("/", (req, res) => {
  const posts = (req.body as { posts?: unknown })?.posts;
  if (!Array.isArray(posts)) {
    res.status(400).json({ ok: false, error: "Body must be { posts: [...] }" });
    return;
  }
  if (posts.length > MAX_BATCH) {
    res.status(413).json({ ok: false, error: `At most ${MAX_BATCH} posts per request` });
    return;
  }
  // 030: the extension sends no X-Profile, so a capture is stored for every profile (each filters it its own way).
  // A request that names a profile stores it there only.
  const ids = requestedProfile(req) ? [currentProfileId()] : listProfileIds();
  const byProfile: Record<string, IngestResult> = {};
  for (const id of ids) {
    const result = withProfile(id, () => ingestPosts(posts as IncomingPost[]));
    byProfile[id] = result;
    if (result.inserted || result.updated || result.duplicates || result.invalid) {
      console.log(
        `[ingest${ids.length > 1 ? `:${id}` : ""}] ${result.received} received · ${result.inserted} new · ${result.updated} updated · ${result.duplicates} dup · ${result.seen} seen · ${result.invalid} invalid`,
      );
    }
  }
  // The counts the extension shows are the first profile's (`default` for the extension); every profile's are in `profiles`.
  res.json({ ok: true, ...byProfile[ids[0]], ...(ids.length > 1 ? { profiles: byProfile } : {}) });
});
