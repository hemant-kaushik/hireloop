// Versioned schema migrations. PRAGMA user_version stores how many have run.
// To change the schema: APPEND a new entry. Never edit one that has shipped.

export const MIGRATIONS: string[] = [
  // v1 — base tables for Phase 1 capture
  `
  CREATE TABLE posts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    urn             TEXT NOT NULL UNIQUE,          -- urn:li:activity:… (LinkedIn post id)
    text_hash       TEXT NOT NULL,                 -- hash of normalized text, catches reposts
    author          TEXT,
    author_headline TEXT,
    author_url      TEXT,
    text            TEXT NOT NULL DEFAULT '',      -- best-effort post body
    raw_text        TEXT NOT NULL DEFAULT '',      -- whole post innerText (fallback)
    url             TEXT,                          -- permalink
    emails          TEXT NOT NULL DEFAULT '[]',    -- JSON array, extracted server-side
    posted_label    TEXT,                          -- e.g. "2h", "1d" as shown on LinkedIn
    page_url        TEXT,                          -- page it was captured from
    parse_quality   TEXT NOT NULL DEFAULT 'ok',    -- ok | fallback | raw | truncated
    status          TEXT NOT NULL DEFAULT 'new',   -- see PLAN.md lifecycle
    reject_reason   TEXT,
    seen_at         INTEGER NOT NULL               -- epoch ms
  );
  CREATE INDEX idx_posts_status    ON posts(status);
  CREATE INDEX idx_posts_text_hash ON posts(text_hash);
  CREATE INDEX idx_posts_seen_at   ON posts(seen_at DESC);

  CREATE TABLE events (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    at       INTEGER NOT NULL,                     -- epoch ms
    post_id  INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    type     TEXT NOT NULL,                        -- e.g. ingest_inserted, prefilter_reject
    data     TEXT                                  -- JSON
  );
  CREATE INDEX idx_events_post ON events(post_id);
  CREATE INDEX idx_events_at   ON events(at DESC);
  `,

  // v2 — capture details from the extension (004)
  `
  ALTER TABLE posts ADD COLUMN job_url TEXT;       -- LinkedIn job card link inside the post, if any
  ALTER TABLE posts ADD COLUMN source  TEXT;       -- feed | search | profile | other
  CREATE INDEX idx_posts_status_seen ON posts(status, seen_at DESC);
  `,

  // v3 — Phase 2: extracted jobs + LLM call log (007/008)
  `
  CREATE TABLE jobs (
    post_id         INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    is_job_post     INTEGER NOT NULL,              -- 0/1
    is_job_seeker   INTEGER NOT NULL DEFAULT 0,
    title           TEXT,
    other_titles    TEXT NOT NULL DEFAULT '[]',    -- JSON array (multi-role posts)
    company         TEXT,
    exp_min         REAL,
    exp_max         REAL,
    location        TEXT,
    work_mode       TEXT,                          -- onsite | hybrid | remote | null
    employment_type TEXT,                          -- full-time | contract | internship | part-time | null
    tech_stack      TEXT NOT NULL DEFAULT '[]',    -- JSON array
    emails          TEXT NOT NULL DEFAULT '[]',    -- JSON array, from the server regex (never the LLM)
    apply_url       TEXT,                          -- only if it appears in the post text
    summary         TEXT,
    score           INTEGER,                       -- 0–100, null if filtered before scoring
    match_reasons   TEXT NOT NULL DEFAULT '[]',    -- JSON array
    filter_reasons  TEXT NOT NULL DEFAULT '[]',    -- JSON array
    provider        TEXT,
    model           TEXT,
    extracted_at    INTEGER NOT NULL
  );
  CREATE INDEX idx_jobs_score ON jobs(score DESC);

  CREATE TABLE llm_calls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER NOT NULL,
    provider    TEXT NOT NULL,
    model       TEXT NOT NULL,
    task        TEXT NOT NULL,                     -- e.g. extract
    ok          INTEGER NOT NULL,                  -- 0/1
    latency_ms  INTEGER,
    error       TEXT,
    post_id     INTEGER REFERENCES posts(id) ON DELETE SET NULL
  );
  CREATE INDEX idx_llm_calls_at ON llm_calls(at DESC);
  `,

  // v4 — per-role extraction, "Wrong?" flags (010)
  `
  ALTER TABLE jobs ADD COLUMN roles TEXT NOT NULL DEFAULT '[]';         -- JSON: roles as extracted (job lists have many)
  ALTER TABLE jobs ADD COLUMN role_results TEXT NOT NULL DEFAULT '[]';  -- JSON: per role fit/score/reasons/emails (rules output)
  ALTER TABLE jobs ADD COLUMN best_role INTEGER;                        -- index into roles; the flat columns hold this role
  ALTER TABLE jobs ADD COLUMN extract_version INTEGER NOT NULL DEFAULT 1; -- 1 = before 010 (one role per post), 2 = per-role

  CREATE TABLE flags (
    post_id     INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    note        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL,                   -- post status when flagged
    reason      TEXT,                            -- reject_reason when flagged
    created_at  INTEGER NOT NULL
  );
  `,

  // v5 — Phase 3: email drafts + contacts (012)
  `
  CREATE TABLE drafts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id      INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    role_index   INTEGER NOT NULL DEFAULT 0,       -- which role of jobs.roles this email is for
    role_title   TEXT,
    to_email     TEXT NOT NULL,
    subject      TEXT NOT NULL DEFAULT '',
    body         TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL,                    -- drafted | approved | rejected | skipped (013 adds sending states)
    skip_reason  TEXT,
    resume       TEXT,                             -- resume name from profile/email.yaml
    hr_name      TEXT,                             -- greeting name
    parts        TEXT NOT NULL DEFAULT '{}',       -- JSON: LLM-written slots { intro, highlights }
    warnings     TEXT NOT NULL DEFAULT '[]',       -- JSON: local claim-check warnings
    edited       INTEGER NOT NULL DEFAULT 0,       -- 1 once the owner edited subject/body by hand
    hint         TEXT,                             -- last Regenerate hint
    provider     TEXT,
    model        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    approved_at  INTEGER,
    sent_at      INTEGER,
    message_id   TEXT,
    error        TEXT,
    UNIQUE (post_id, role_index)
  );
  CREATE INDEX idx_drafts_status ON drafts(status, updated_at DESC);
  CREATE INDEX idx_drafts_to     ON drafts(to_email);

  CREATE TABLE contacts (
    email              TEXT PRIMARY KEY,           -- lowercased
    last_contacted_at  INTEGER NOT NULL,
    times_contacted    INTEGER NOT NULL DEFAULT 0
  );
  `,

  // v6 — Phase 3: Gmail sender + notes for Apply-manually posts (013)
  `
  ALTER TABLE drafts ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;  -- failed SMTP tries (retry up to 3)
  ALTER TABLE drafts ADD COLUMN retry_at INTEGER;                     -- don't try again before this (epoch ms)

  CREATE TABLE notes (
    post_id     INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
    body        TEXT NOT NULL,
    resume      TEXT,
    parts       TEXT NOT NULL DEFAULT '{}',      -- JSON: LLM text
    warnings    TEXT NOT NULL DEFAULT '[]',
    hint        TEXT,
    provider    TEXT,
    model       TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    applied_at  INTEGER                          -- owner clicked "Mark applied"
  );

  CREATE TABLE app_state (
    key    TEXT PRIMARY KEY,                     -- e.g. send_paused
    value  TEXT
  );
  `,
];
