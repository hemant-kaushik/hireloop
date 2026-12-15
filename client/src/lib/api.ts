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

async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  const body = await res.json().catch(() => null);
  if (!res.ok && !body) throw new Error(`${res.status} ${res.statusText}`);
  return body as T;
}

export const api = {
  health: () => getJSON<Health>("/api/health"),
};

export type Post = {
  salary: string | null; // 035: as stated in the post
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
  source_links?: string | null; // 032: JSON [{source, url}]: every place a fetched job was seen
  country: Country | null; // 041
  japan: JapanFacts | null; // 041: Japan jobs only; shown, never used to filter
};

export type Country = "india" | "japan";
export type JapanFacts = { japanese: string | null; visa: "yes" | "no" | null; abroad: "yes" | "no" | null };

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
  country?: Country | null; // 041: the switch the counts are for (null = All)
  country_counts?: Record<Country, number>;
  has_counts?: Record<"email" | "phone" | "apply", number>; // 046: Matched filter chips
};

export type PostEvent = { id: number; at: number; type: string; data: Record<string, unknown> | null };

export const postsApi = {
  list: (params: { status?: string; q?: string; limit?: number; offset?: number; sort?: "recent" | "score"; flagged?: 1; country?: Country; has?: "email" | "phone" | "apply" }) => {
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
  const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}
const postJSON = <T>(path: string, body: unknown = {}) => sendJSON<T>("POST", path, body);

// ---------- tailored resume (039) ----------

export type ResumeEdit = { summary: string; sections: { id: string; title: string; bullets: { id: string; text: string; on: boolean }[] }[] };
export type ResumeView = {
  ok: boolean;
  tailoring: boolean;
  queue: { state: "waiting_jd" | "queued" | "running" | "failed"; error: string | null; note: string | null } | null;
  resume: {
    variant: string; status: "ready" | "needs_review"; pages: number; provider: string | null; created_at: number; note: string | null;
    changes: string[]; gaps: string[]; warnings: string[]; file: string; edit: ResumeEdit | null;
  } | null;
};
/** 050: is cv.yaml usable and finished (Settings → Profile). */
export type CvStatus = {
  ok: boolean;
  ready: boolean; // cv.yaml checked and finished
  chrome: boolean;
  file: { path: string; state: "ok" | "missing" | "invalid"; reason?: string; fix?: string; warnings?: string[]; checked: boolean; unfinished: string[] };
};
/** 049: the Japanese 履歴書 + 職務経歴書 of one Japan job. */
export type JaKind = "rirekisho" | "shokumu";
export type JaTexts = {
  motivation: string; pr: string; pr_highlights: string[]; summary: string; highlights: string[]; self_pr: { title: string; text: string }[];
};
export type ResumeJaView = {
  ok: boolean;
  tailoring: boolean;
  japan: boolean;
  ready: boolean; // resume_ja.yaml checked, finished, photo there
  wanted: boolean; // attached to this job's email
  queue: { state: "queued" | "running" | "failed"; error: string | null; note: string | null } | null;
  docs: {
    status: "ready" | "needs_review"; provider: string | null; created_at: number; note: string | null;
    pages: Record<JaKind, number>; files: Record<JaKind, string>;
    changes: string[]; gaps: string[]; warnings: string[];
    texts: JaTexts & { company_line: string };
    en: Partial<JaTexts> | null;
  } | null;
};
/** 050: which documents a job attaches. */
export type DocKind = "rirekisho" | "shokumu" | "resume_en" | "cv_en";
export type TicksView = {
  ok: boolean;
  japan: boolean;
  kinds: DocKind[];
  allowed: { kind: DocKind; title: string; ready: boolean }[];
};
/** 050: the English CV of one non-Japan job. */
export type CvTexts = { summary: string; highlights: string[]; project_order: string[]; self_pr: { title: string; text: string }[] };
export type CvView = {
  ok: boolean;
  tailoring: boolean;
  japan: boolean;
  ready: boolean; // cv.yaml checked and finished
  wanted: boolean; // ticked: attached to this job's email
  queue: { state: "queued" | "running" | "failed"; error: string | null; note: string | null } | null;
  cv: {
    status: "ready" | "needs_review"; pages: number; provider: string | null; created_at: number; note: string | null; file: string;
    changes: string[]; gaps: string[]; warnings: string[]; texts: CvTexts;
  } | null;
};
export type ResumeJaStatus = {
  ok: boolean;
  file: FileStatus & { checked: boolean; unfinished: string[]; photo: "found" | "missing" | "none" };
  ready: boolean;
  chrome: boolean;
};
export type ResumeStatus = {
  ok: boolean;
  file: FileStatus & { checked: boolean };
  variants: { id: string; name: string }[];
  claude: { enabled: boolean; model: string; found: boolean; version: string | null; error: string | null; usedToday: number; limit: number; pausedUntil: number | null; lastError: string | null };
  chrome: boolean;
  queue: Record<string, number>;
};

const one_ = (post: number, role: number) => `/api/resumes/${post}/${role}`;
export const resumeApi = {
  status: () => getJSON<ResumeStatus>("/api/resumes/status"),
  get: async (post: number, role: number) => {
    const r = await getJSON<ResumeView & { error?: string }>(one_(post, role));
    if (!r.ok) throw new Error(r.error ?? "Could not load the resume");
    return r;
  },
  tailor: (post: number, role: number, note: string) => postJSON<ResumeView>(`${one_(post, role)}/tailor`, { note }),
  base: (post: number, role: number) => postJSON<ResumeView>(`${one_(post, role)}/base`),
  accept: (post: number, role: number) => postJSON<ResumeView>(`${one_(post, role)}/accept`),
  save: (post: number, role: number, e: ResumeEdit) =>
    sendJSON<ResumeView>("PUT", one_(post, role), {
      summary: e.summary,
      sections: e.sections.map((s) => ({ id: s.id, bullets: s.bullets.filter((b) => b.on).map((b) => ({ id: b.id, text: b.text })) })),
    }),
  pdfUrl: (post: number, role: number, version?: number) => `${one_(post, role)}/pdf?v=${version ?? 0}`,
  previewUrl: (variant: string) => `/api/resumes/preview/${variant}`,
  // 048: Japanese 履歴書 / 職務経歴書
  jaStatus: () => getJSON<ResumeJaStatus>("/api/resumes/ja/status"),
  jaPreviewUrl: (kind: "rirekisho" | "shokumu") => `/api/resumes/ja/preview/${kind}`,
  // 050: English CV
  cvStatus: () => getJSON<CvStatus>("/api/resumes/cv/status"),
  cvPreviewUrl: () => "/api/resumes/cv/preview",
  // 049: per job
  ja: {
    get: async (post: number, role: number) => {
      const r = await getJSON<ResumeJaView & { error?: string }>(`${one_(post, role)}/ja`);
      if (!r.ok) throw new Error(r.error ?? "Could not load the Japanese documents");
      return r;
    },
    tailor: (post: number, role: number, note: string) => postJSON<ResumeJaView>(`${one_(post, role)}/ja/tailor`, { note }),
    base: (post: number, role: number) => postJSON<ResumeJaView>(`${one_(post, role)}/ja/base`),
    accept: (post: number, role: number) => postJSON<ResumeJaView>(`${one_(post, role)}/ja/accept`),
    pdfUrl: (post: number, role: number, kind: JaKind, version?: number) => `${one_(post, role)}/ja/${kind}/pdf?v=${version ?? 0}`,
  },
  // 050: ticks and the English CV, per job
  ticks: {
    get: (post: number, role: number) => getJSON<TicksView>(`${one_(post, role)}/ticks`),
    set: (post: number, role: number, kinds: DocKind[]) => sendJSON<TicksView>("PUT", `${one_(post, role)}/ticks`, { kinds }),
  },
  cv: {
    get: async (post: number, role: number) => {
      const r = await getJSON<CvView & { error?: string }>(`${one_(post, role)}/cv`);
      if (!r.ok) throw new Error(r.error ?? "Could not load the English CV");
      return r;
    },
    tailor: (post: number, role: number, note: string) => postJSON<CvView>(`${one_(post, role)}/cv/tailor`, { note }),
    base: (post: number, role: number) => postJSON<CvView>(`${one_(post, role)}/cv/base`),
    accept: (post: number, role: number) => postJSON<CvView>(`${one_(post, role)}/cv/accept`),
    pdfUrl: (post: number, role: number, version?: number) => `${one_(post, role)}/cv/pdf?v=${version ?? 0}`,
  },
  attachAll: () => postJSON<{ ok: boolean; switched: number }>("/api/drafts/attach-all"),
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
  resume_mode: "link" | "attach"; // 039
  attached: string[]; // file names frozen at approval
  tailored: Omit<ResumeView, "ok" | "tailoring"> | null;
  other_roles: { index: number; title: string | null; score: number | null; emails: string[]; same_email: boolean; draft: { id: number; status: string } | null }[];
};

export type DraftList = {
  ok: boolean;
  drafts: Draft[];
  counts: Record<string, number>;
  pending: number;
  linking: number; // 039: emails in To review that still link the resume
  tailoring: boolean;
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

export type SettingsName = "profile" | "preferences" | "email" | "resume" | "resume_ja" | "cv";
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
  countries: Country[]; // 041
  min_salary_lpa: number; // 041: India; 0 = off
  japan: JapanPrefs; // 041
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
/** 041: Japan jobs' filters (the top-level ones are India's). */
export type JapanPrefs = {
  roles: string[]; // empty = the India roles
  locations: string[];
  accept_exp_range: [number, number];
  must_have_any: string[];
  avoid: string[];
  min_score: number;
  min_salary_jpy: number; // yen a year; 0 = off
  drop_residents_only: boolean;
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

// ---------- job sources (032) ----------

export type SourcesSettings = { watchlist: string[]; serpapi_queries: string[]; title_keywords: string[]; fetch_at: string; japandev: boolean };
export type SourceRun = { run: string; at: number; trigger: string; source: string; target: string; found: number; kept: number; new_jobs: number; calls: number; error: string | null };
export type SourcesStatus = {
  ok: boolean;
  error?: string;
  running: boolean;
  startedAt: number | null;
  lastRun: { run: string; at: number; trigger: string; results: SourceRun[] } | null;
  targets: { source: string; target: string }[];
  keywords: string[]; // the title gate
  fetchAt: string;
  timezone: string;
  serpapi: { configured: boolean; usedThisMonth: number; cap: number };
  mine: SourcesSettings | null; // the `sources:` block of preferences.yaml
};

export const sourcesApi = {
  status: () => getJSON<SourcesStatus>("/api/sources/status"),
  fetch: () => postJSON<{ ok: boolean; started: boolean; targets: number }>("/api/sources/fetch"),
  save: (sources: SourcesSettings) => sendJSON<{ ok: boolean; check: FileStatus }>("PUT", "/api/sources/settings", { sources }),
};

// ---------- find-companies (047) ----------

export type CompanySuggestion = {
  id: number; board: "greenhouse" | "lever" | "ashby"; slug: string; company: string; country: "india" | "japan" | null; why: string | null; url: string | null;
  jobs_total: number; jobs_fit: number; sample_titles: string[]; created_at: number;
};
export type CompaniesState = {
  ok: boolean;
  running: { at: number } | null;
  last: { id: string; at: number; done: boolean; candidates: number; kept: number; dropped: { board: string; slug: string; why: string }[]; error: string | null } | null;
  counts: Record<string, number>;
  blocker: string | null;
  suggestions: CompanySuggestion[];
};
export const companiesApi = {
  get: () => getJSON<CompaniesState>("/api/sources/companies"),
  find: () => postJSON<{ ok: boolean; started: boolean }>("/api/sources/companies/find"),
  decide: (id: number, action: "add" | "dismiss") => postJSON<{ ok: boolean; status: string; entry?: string }>(`/api/sources/companies/${id}`, { action }),
};
