// Typed wrappers around the Express API. All calls go to /api (proxied by Vite).

export type FileState = "ok" | "missing" | "template" | "invalid";

export type FileStatus = {
  state: FileState;
  path: string;
  reason?: string;
  fix?: string;
  warnings?: string[];
};

export type ProfileStatus = {
  ready: boolean;
  files: { profile: FileStatus; preferences: FileStatus; resume: FileStatus; email?: FileStatus };
};

export type Health = {
  ok: boolean;
  app: string;
  version: string;
  node: string;
  uptimeSec: number;
  db: { ok: boolean; schemaVersion: number; path: string; error?: string };
  profile: ProfileStatus;
  send?: SendStatus;
  llm?: { providers: { name: string; configured: boolean; model: string | null; coolingDownSec: number }[]; usedToday: number; budget: number };
};

/** Gmail sender (013). `blocker` = why the next approved email isn't going out right now. */
export type SendStatus = {
  configured: boolean;
  gmailUser: string | null;
  profileEmail: string | null;
  fromOk: boolean;
  paused: boolean;
  pausedReason: string | null;
  dryRun: boolean;
  window: { days: string[]; hours: [string, string]; timezone: string; open: boolean; nextOpenAt: number | null; nextOpenLabel: string | null } | null;
  sentToday: number;
  cap: number;
  queued: number;
  nextSendAt: number | null;
  blocker: string | null;
  lastError: string | null;
};

export type Note = { body: string; resume: string | null; warnings: string[]; hint: string | null; provider: string | null; updated_at: number; applied_at: number | null };

// ---------- profiles (030) ----------
// Which job seeker this browser tab is working as. Every API call sends it as X-Profile; the server's default is
// "default" (the files directly in profile/).

const PROFILE_KEY = "hireloop.profile";
export const currentProfile = (): string => localStorage.getItem(PROFILE_KEY) || "default";

/** Switches profile and reloads, so every page reads the other person's data. */
export function switchProfile(id: string): void {
  if (id === "default") localStorage.removeItem(PROFILE_KEY);
  else localStorage.setItem(PROFILE_KEY, id);
  location.hash = "#/today";
  location.reload();
}

/** server/.env variable this profile reads: GMAIL_USER, or GMAIL_USER__FRIEND for profile "friend". */
export const envVar = (name: string, id = currentProfile()): string => (id === "default" ? name : `${name}__${id.toUpperCase().replace(/-/g, "_")}`);
/** This profile's folder: profile, or profile/<id>. */
export const profileFolder = (id = currentProfile()): string => (id === "default" ? "profile" : `profile/${id}`);

const profileHeaders = (): Record<string, string> => ({ "X-Profile": currentProfile() });

/** The stored profile no longer exists (its folder was removed): go back to the default one. */
async function checkUnknownProfile(res: Response): Promise<void> {
  if (res.status !== 404 || currentProfile() === "default") return;
  const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
  if (body?.error?.startsWith("Unknown profile")) switchProfile("default");
}

export type ProfileInfo = { id: string; name: string; ready: boolean; isDefault: boolean };

async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: "application/json", ...profileHeaders() } });
  await checkUnknownProfile(res);
  const body = await res.json().catch(() => null);
  if (!res.ok && !body) throw new Error(`${res.status} ${res.statusText}`);
  return body as T;
}

export const api = {
  health: () => getJSON<Health>("/api/health"),
};

export type Post = {
  id: number;
  urn: string;
  author: string | null;
  author_headline: string | null;
  author_url: string | null;
  text: string;
  url: string | null;
  emails: string[];
  phones: string[]; // 021: HR phone numbers in the post
  posted_label: string | null;
  page_url: string | null;
  parse_quality: "ok" | "fallback" | "raw" | "truncated";
  status: string;
  reject_reason: string | null;
  seen_at: number;
  job_url: string | null;
  source: string | null;
  job: Job | null;
  flag: Flag | null;
  drafts: { id: number; status: string; role_index: number; replied_at: number | null; outcome: string | null; kind: string }[];
  note: Note | null;
  decision: "accepted" | "rejected" | null; // 025: your Accept / Reject (only accepted posts get an email drafted)
  decided_at: number | null;
  others: OtherFit[]; // 031: how this post did in each other profile
  source_links?: string | null; // 032: JSON [{source, url}]: every place a fetched job was seen
};

/** 031: the same post in another profile. status null = that profile doesn't have it; fits = it suits them too. */
export type OtherFit = { profile: string; name: string; status: string | null; decision: "accepted" | "rejected" | null; fits: boolean };

/** 031: what one bulk decision did in one profile. */
export type BulkResult = { profile: string; name: string; done: number; skipped: { id: number; reason: string }[]; drafting: boolean; note: string | null };

/** "Wrong?" flag: the owner says this decision is wrong (010). */
export type Flag = { note: string; status: string; reason: string | null; created_at: number };

export type PostList = {
  ok: boolean;
  posts: Post[];
  total: number;
  limit: number;
  offset: number;
  counts: Record<string, number>;
  views?: Record<string, number>; // 031: counts of views that overlap the tabs (to_approve); not part of All
  flagged: number;
};

export type PostEvent = { id: number; at: number; type: string; data: Record<string, unknown> | null };

export const postsApi = {
  list: (params: { status?: string; q?: string; limit?: number; offset?: number; sort?: "recent" | "score"; flagged?: 1 }) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return getJSON<PostList>(`/api/posts?${qs}`);
  },
  get: (id: number) => getJSON<{ ok: boolean; post: Post & { raw_text: string }; events: PostEvent[] }>(`/api/posts/${id}`),
  reextract: (id: number) => postJSON<{ ok: boolean; status: string }>(`/api/posts/${id}/reextract`),
  flag: (id: number, note: string) => sendJSON<{ ok: boolean }>("PUT", `/api/posts/${id}/flag`, { note }),
  unflag: (id: number) => sendJSON<{ ok: boolean }>("DELETE", `/api/posts/${id}/flag`),
  writeNote: (id: number, hint = "") => postJSON<{ ok: boolean; note: Note }>(`/api/posts/${id}/note`, { hint }),
  saveNote: (id: number, body: string) => sendJSON<{ ok: boolean; note: Note }>("PUT", `/api/posts/${id}/note`, { body }),
  applied: (id: number, applied: boolean) => postJSON<{ ok: boolean; applied_at: number | null }>(`/api/posts/${id}/applied`, { applied }),
  /** 025: accepted drafts the email right away (1 LLM call); `note` says why there's no draft when there isn't one. */
  decide: (id: number, decision: "accepted" | "rejected" | null) =>
    postJSON<{ ok: boolean; decision: string | null; draft?: { id: number; status: string } | null; note?: string | null; rejected_drafts?: number }>(
      `/api/posts/${id}/decision`,
      { decision },
    ),
  /** 031: one decision for many posts; also_for = the same in other profiles where the job fits them. Drafts run in the background. */
  decideMany: (ids: number[], decision: "accepted" | "rejected" | null, alsoFor: string[] = []) =>
    postJSON<{ ok: boolean; decision: string | null; results: BulkResult[] }>("/api/posts/decisions", { ids, decision, also_for: alsoFor }),
};

/** One role in a post (job lists have many), merged with how your rules judged it. */
export type JobRole = {
  title: string | null;
  company: string | null;
  exp_min: number | null;
  exp_max: number | null;
  location: string | null;
  work_mode: string | null;
  employment_type: string | null;
  tech_stack: string[];
  apply_url: string | null;
  fit?: boolean;
  score?: number | null;
  match_reasons?: string[];
  filter_reasons?: string[];
  emails?: string[];
};

export type Job = {
  post_id: number;
  is_job_post: boolean;
  is_job_seeker: boolean;
  title: string | null;
  other_titles: string[];
  company: string | null;
  exp_min: number | null;
  exp_max: number | null;
  location: string | null;
  work_mode: string | null;
  employment_type: string | null;
  tech_stack: string[];
  emails: string[];
  apply_url: string | null;
  summary: string | null;
  score: number | null;
  match_reasons: string[];
  filter_reasons: string[];
  provider: string | null;
  model: string | null;
  roles: JobRole[]; // [] for posts extracted before 010 (one role, in the flat fields)
  best_role: number | null;
};

export type RunState = {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  total: number;
  done: number;
  counts: Record<string, number>;
  lastError: string | null;
  stoppedReason: string | null;
};

async function sendJSON<T>(method: string, path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json", ...profileHeaders() }, body: JSON.stringify(body) });
  await checkUnknownProfile(res);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}
const postJSON = <T>(path: string, body: unknown = {}) => sendJSON<T>("POST", path, body);

export const profilesApi = {
  list: () => getJSON<{ ok: boolean; current: string; profiles: ProfileInfo[] }>("/api/profiles"),
  create: (id: string) => postJSON<{ ok: boolean; profile: ProfileInfo }>("/api/profiles", { id }),
};

// ---------- drafts (012) ----------

export type Draft = {
  id: number;
  post_id: number;
  role_index: number;
  role_title: string | null;
  to_email: string;
  subject: string;
  body: string;
  status: "drafted" | "approved" | "sending" | "sent" | "test_sent" | "failed" | "rejected" | "skipped" | string;
  skip_reason: string | null;
  resume: string | null;
  hr_name: string | null;
  warnings: string[];
  edited: boolean;
  hint: string | null;
  provider: string | null;
  model: string | null;
  created_at: number;
  updated_at: number;
  approved_at: number | null;
  sent_at: number | null;
  message_id: string | null;
  error: string | null;
  attempts: number;
  replied_at: number | null;
  outcome: Outcome | null;
  replies: Reply[];
  kind: "email" | "followup"; // 016
  parent_id: number | null;
  parent: { id: number; subject: string; sent_at: number | null; replied_at: number | null; outcome: string | null } | null;
  post: { id: number; author: string | null; author_headline: string | null; author_url: string | null; url: string | null; job_url: string | null; text: string; posted_label: string | null; status: string; phones: string[] } | null;
  job: {
    title: string | null; company: string | null; exp_min: number | null; exp_max: number | null; location: string | null; work_mode: string | null;
    tech_stack: string[]; score: number | null; summary: string | null; apply_url: string | null; roles: number;
    nice_to_have: string[]; // 023
    stale: boolean; // 023: read before good-to-have / instructions existed; Regenerate re-reads the post (+1 LLM call)
  } | null;
  /** 023: how the post asks to apply (null when it gives only an address or link). */
  apply: { instructions: string | null; subject_format: string | null; details_requested: string[] } | null;
  other_roles: { index: number; title: string | null; score: number | null; emails: string[]; same_email: boolean; draft: { id: number; status: string } | null }[];
};

export type DraftList = {
  ok: boolean;
  drafts: Draft[];
  counts: Record<string, number>;
  pending: number;
  from: string | null;
  resumes: { name: string; link: string }[];
  settings: { state: FileState; reason: string | null; warnings: string[] };
};

export type Outcome = "interview" | "rejected" | "other" | "bounced";
export type Reply = {
  id: number; from_email: string; from_name: string | null; subject: string | null; snippet: string | null;
  kind: "reply" | "auto" | "bounce"; received_at: number; matched_by: "thread" | "address";
};
export type ReplyCheck = { at: number; checked: number; found: { reply: number; auto: number; bounce: number }; ms: number; error: string | null };

export const repliesApi = {
  status: () => getJSON<{ ok: boolean; running: boolean; last: ReplyCheck | null }>("/api/replies/status"),
  check: () => postJSON<{ ok: boolean; result: ReplyCheck }>("/api/replies/check"),
};

type One = { ok: boolean; draft: Draft };
export const draftsApi = {
  list: (status: string) => getJSON<DraftList>(`/api/drafts?status=${encodeURIComponent(status)}`),
  create: (post_id: number, role_index?: number) => postJSON<One>("/api/drafts", { post_id, role_index }),
  run: () => postJSON<{ ok: boolean; state: RunState }>("/api/drafts/run"),
  save: (id: number, fields: { to_email?: string; subject?: string; body?: string; resume?: string }) => sendJSON<One>("PUT", `/api/drafts/${id}`, fields),
  regenerate: (id: number, hint: string) => postJSON<One>(`/api/drafts/${id}/regenerate`, { hint }),
  approve: (id: number) => postJSON<One>(`/api/drafts/${id}/approve`),
  reject: (id: number) => postJSON<One>(`/api/drafts/${id}/reject`),
  reopen: (id: number) => postJSON<One>(`/api/drafts/${id}/reopen`),
  retry: (id: number) => postJSON<One>(`/api/drafts/${id}/retry`),
  sendReal: (id: number) => postJSON<One>(`/api/drafts/${id}/send-real`),
  setOutcome: (id: number, outcome: Outcome | null) => sendJSON<{ ok: boolean; outcome: Outcome | null }>("PUT", `/api/drafts/${id}/outcome`, { outcome }),
};

export const sendApi = {
  status: () => getJSON<{ ok: boolean } & SendStatus>("/api/send/status"),
  pause: () => postJSON<{ ok: boolean } & SendStatus>("/api/send/pause"),
  resume: () => postJSON<{ ok: boolean } & SendStatus>("/api/send/resume"),
  test: () => postJSON<{ ok: boolean; to: string }>("/api/send/test"),
};

export const processApi = {
  status: () => getJSON<{ ok: boolean; state: RunState; legacy: number }>("/api/process/status"),
  start: (opts: { reextract_legacy?: boolean } = {}) => postJSON<{ ok: boolean; state: RunState }>("/api/process", opts),
  reapply: () => postJSON<{ ok: boolean; total: number; counts: Record<string, number> }>("/api/process/reapply"),
};

// ---------- stats (017) ----------

export type Stats = {
  ok: boolean;
  range: { days: number; since: number | null; timezone: string };
  funnel: { id: string; label: string; count: number }[];
  tiles: {
    sent: number; replied: number; replyRate: number | null; interviews: number; rejected: number; bounced: number; testSent: number;
    followupsSent: number; repliedAfterFollowup: number; queued: number; toReview: number; notesWritten: number; applied: number; waiting: number;
  };
  daily: { days: string[]; captured: number[]; sent: { email: number[]; followup: number[] }; llm: Record<string, number[]>; llmFailed: number[] };
  resumes: { resume: string; sent: number; replied: number; interviews: number }[];
  reasons: { stage: string; reason: string; count: number }[];
  llm: { byTask: { task: string; ok: number; failed: number }[]; usedToday: number; budget: number };
};

export const statsApi = { get: (days: number) => getJSON<Stats>(`/api/stats?days=${days}`) };

// ---------- settings + wizard (018) ----------

export type SettingsName = "profile" | "preferences" | "email";
export type PrefsValues = {
  roles: string[];
  my_experience_years: number;
  accept_exp_range: [number, number];
  min_score: number;
  locations: string[];
  must_have_any: string[];
  avoid: string[];
  block_authors: string[];
  disable_rules: string[];
  max_post_age_days: number | null;
  send: {
    daily_cap: number;
    gap_seconds: [number, number];
    recontact_after_days: number;
    dry_run: boolean;
    days: string[];
    hours: [string, string];
    timezone: string;
  };
};
export type Secrets = {
  envFile: boolean;
  llm: { name: string; configured: boolean; model: string | null }[];
  gmail: { user: string | null; passwordSet: boolean; profileEmail: string | null; fromOk: boolean };
};

export const settingsApi = {
  getFile: (name: SettingsName) =>
    getJSON<{ ok: boolean; content: string; exists: boolean; fromExample: boolean; check: FileStatus }>(`/api/settings/files/${name}`),
  check: (name: SettingsName, content: string) => postJSON<{ ok: boolean; check: FileStatus }>(`/api/settings/files/${name}/check`, { content }),
  save: (name: SettingsName, content: string) => sendJSON<{ ok: boolean; check: FileStatus }>("PUT", `/api/settings/files/${name}`, { content }),
  prefs: () => getJSON<{ ok: boolean; values: PrefsValues | null; check: FileStatus; fromExample: boolean; error?: string }>("/api/settings/preferences"),
  savePrefs: (values: PrefsValues) => sendJSON<{ ok: boolean; check: FileStatus }>("PUT", "/api/settings/preferences", { values }),
  secrets: () => getJSON<{ ok: boolean } & Secrets>("/api/settings/secrets"),
  testLlm: () =>
    postJSON<{ ok: boolean; none: boolean; results: { name: string; ok: boolean; model: string; modelAvailable?: boolean; models?: number; error?: string }[] }>(
      "/api/settings/test/llm",
    ),
  testGmail: () => postJSON<{ ok: boolean; user: string }>("/api/settings/test/gmail"),
};

// ---------- today (019) ----------

export type Today = {
  ok: boolean;
  counts: { newPosts: number; toReview: number; queued: number; replies: number; interviews: number; needsDraft: number; toDecide: number };
  funnel: { id: string; label: string; count: number }[];
  upNext: { id: number; kind: string; role_title: string | null; to_email: string; company: string | null; location: string | null; exp_min: number | null; exp_max: number | null; score: number | null }[];
  activity: { at: number; text: string; tone: "ok" | "accent" | "warn" | "bad" | "muted" }[];
  progress: {
    posts: number; processed: number; lastCapturedAt: number | null; drafts: number; testSent: number; sent: number; replies: number;
    replyChecks: number; outcomes: number; followups: number; notes: number; noEmail: number;
  };
  send: { configured: boolean; dryRun: boolean; paused: boolean; open: boolean; until: string | null; nextOpen: string | null; queued: number; blocker: string | null };
};

export const todayApi = { get: () => getJSON<Today>("/api/today") };

// ---------- auto search runner (027) ----------

export type SearchSettings = {
  queries: string[];
  date_posted: "past-24h" | "past-week" | "past-month";
  posts_per_query: number;
  max_minutes_per_query: number;
  max_queries_per_run: number;
  max_runs_per_day: number;
  min_hours_between_runs: number;
  active_hours: [string, string];
  auto_scroll: boolean;
  auto_start: boolean;
};
export type SearchStatus = {
  ok: boolean;
  error?: string;
  settings: SearchSettings;
  timezone: string;
  runsToday: number;
  lastRunAt: number | null;
  activeNow: boolean;
  locked: { at: number; reason: string; unlockableAt: number } | null;
  canStart: boolean;
  reason: string | null;
  nextAllowedAt: number | null;
  nextAllowedLabel: string | null;
  lastRuns: { run: string; at: number; trigger: string; queries: string[]; done: { query: string; captured: number; minutes: number; stop: string }[]; end: string | null }[];
};
// ---------- job sources (032) ----------

export type SourcesSettings = { watchlist: string[]; serpapi_queries: string[]; title_keywords: string[]; fetch_at: string };
export type SourceRun = { run: string; at: number; trigger: string; source: string; target: string; found: number; kept: number; new_jobs: number; calls: number; error: string | null };
export type SourcesStatus = {
  ok: boolean;
  error?: string;
  running: boolean;
  startedAt: number | null;
  lastRun: { run: string; at: number; trigger: string; results: SourceRun[] } | null;
  targets: { source: string; target: string }[]; // every profile's, merged
  keywords: string[]; // the title gate
  fetchAt: string;
  timezone: string;
  problems: string[];
  serpapi: { configured: boolean; usedThisMonth: number; cap: number };
  mine: SourcesSettings | null; // this profile's own block
};

export const sourcesApi = {
  status: () => getJSON<SourcesStatus>("/api/sources/status"),
  fetch: () => postJSON<{ ok: boolean; started: boolean; targets: number }>("/api/sources/fetch"),
  save: (sources: SourcesSettings) => sendJSON<{ ok: boolean; check: FileStatus }>("PUT", "/api/sources/settings", { sources }),
};

export const searchApi = {
  status: () => getJSON<SearchStatus>("/api/search/status"),
  save: (search: SearchSettings) => sendJSON<{ ok: boolean; check: FileStatus }>("PUT", "/api/search/settings", { search }),
  unlock: () => postJSON<{ ok: boolean }>("/api/search/unlock"),
};
