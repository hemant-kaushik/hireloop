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

  // v7 — Phase 4: reply tracking (014)
  `
  ALTER TABLE drafts ADD COLUMN thread_id  TEXT;     -- Gmail thread (X-GM-THRID) of the sent email
  ALTER TABLE drafts ADD COLUMN replied_at INTEGER;  -- first real reply (not auto-replies / bounces)
  ALTER TABLE drafts ADD COLUMN outcome    TEXT;     -- interview | rejected | other | bounced (owner's tag)
  ALTER TABLE drafts ADD COLUMN outcome_at INTEGER;

  CREATE TABLE replies (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id     INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
    post_id      INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    msg_key      TEXT NOT NULL UNIQUE,           -- Message-ID of the reply (dedupe across checks)
    from_email   TEXT NOT NULL,
    from_name    TEXT,
    subject      TEXT,
    snippet      TEXT,                           -- plain text, quoted history removed, ≤ 600 chars; stored locally only
    kind         TEXT NOT NULL,                  -- reply | auto | bounce
    received_at  INTEGER NOT NULL,
    matched_by   TEXT NOT NULL,                  -- thread | address
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX idx_replies_draft ON replies(draft_id);
  `,

  // v8 — Phase 4: follow-ups (016). drafts gets kind + parent_id, and UNIQUE(post_id, role_index) becomes
  // UNIQUE(post_id, role_index, kind). SQLite can't drop a constraint, so the table is rebuilt (12-step procedure;
  // ids are kept, so replies.draft_id stays valid).
  `
  -- @fk-off
  CREATE TABLE drafts_v8 (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id      INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    role_index   INTEGER NOT NULL DEFAULT 0,
    role_title   TEXT,
    to_email     TEXT NOT NULL,
    subject      TEXT NOT NULL DEFAULT '',
    body         TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL,      -- drafted | approved | sending | sent | test_sent | failed | rejected | skipped
    skip_reason  TEXT,
    resume       TEXT,
    hr_name      TEXT,
    parts        TEXT NOT NULL DEFAULT '{}',
    warnings     TEXT NOT NULL DEFAULT '[]',
    edited       INTEGER NOT NULL DEFAULT 0,
    hint         TEXT,
    provider     TEXT,
    model        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    approved_at  INTEGER,
    sent_at      INTEGER,
    message_id   TEXT,
    error        TEXT,
    attempts     INTEGER NOT NULL DEFAULT 0,
    retry_at     INTEGER,
    thread_id    TEXT,
    replied_at   INTEGER,
    outcome      TEXT,
    outcome_at   INTEGER,
    kind         TEXT NOT NULL DEFAULT 'email',  -- email | followup (016)
    parent_id    INTEGER REFERENCES drafts(id) ON DELETE CASCADE,  -- followup → the email it follows up
    UNIQUE (post_id, role_index, kind)
  );
  INSERT INTO drafts_v8 (id, post_id, role_index, role_title, to_email, subject, body, status, skip_reason, resume, hr_name, parts, warnings, edited, hint, provider, model, created_at, updated_at, approved_at, sent_at, message_id, error, attempts, retry_at, thread_id, replied_at, outcome, outcome_at) SELECT id, post_id, role_index, role_title, to_email, subject, body, status, skip_reason, resume, hr_name, parts, warnings, edited, hint, provider, model, created_at, updated_at, approved_at, sent_at, message_id, error, attempts, retry_at, thread_id, replied_at, outcome, outcome_at FROM drafts;
  DROP TABLE drafts;
  ALTER TABLE drafts_v8 RENAME TO drafts;
  CREATE INDEX idx_drafts_status ON drafts(status, updated_at DESC);
  CREATE INDEX idx_drafts_to     ON drafts(to_email);
  CREATE UNIQUE INDEX idx_drafts_parent ON drafts(parent_id) WHERE parent_id IS NOT NULL;  -- one follow-up per email
  `,

  // v9 — 021: HR phone numbers found in the post text (JSON array). NULL = not computed yet (filled at startup).
  `
  ALTER TABLE posts ADD COLUMN phones TEXT;
  `,

  // v10 — 023: how the post asks to apply (instructions, subject format, details requested), JSON. NULL = not extracted.
  `
  ALTER TABLE jobs ADD COLUMN apply_info TEXT;
  `,

  // v11 — 025: your Accept / Reject on a post (NULL = not decided). Only accepted posts get an email drafted.
  // Posts drafted before 025 count as accepted (or rejected, if every email draft of theirs was rejected).
  `
  ALTER TABLE posts ADD COLUMN decision TEXT;
  ALTER TABLE posts ADD COLUMN decided_at INTEGER;
  UPDATE posts SET decision = 'accepted', decided_at = (SELECT MIN(d.created_at) FROM drafts d WHERE d.post_id = posts.id)
   WHERE EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = posts.id AND d.kind = 'email' AND d.status != 'rejected');
  UPDATE posts SET decision = 'rejected', decided_at = (SELECT MAX(d.updated_at) FROM drafts d WHERE d.post_id = posts.id)
   WHERE decision IS NULL AND EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = posts.id AND d.kind = 'email');
  `,

  // v12 — 032: jobs fetched from job boards / Google Jobs. dedupe_key = hash of company + normalized title + city, so
  // the same job seen in two sources is stored once; source_links = every place it was seen (JSON [{source, url}]).
  `
  ALTER TABLE posts ADD COLUMN dedupe_key TEXT;
  ALTER TABLE posts ADD COLUMN source_links TEXT;
  CREATE INDEX idx_posts_dedupe ON posts(dedupe_key) WHERE dedupe_key IS NOT NULL;
  `,

  // v13 — 036: source_runs moves here from the removed shared.db (one row per job board / Google Jobs query per fetch:
  // status card, SerpApi monthly count). db/index.ts copies the old rows once.
  `
  CREATE TABLE source_runs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    run       TEXT NOT NULL,                   -- one id per Fetch (all boards and queries of that fetch)
    at        INTEGER NOT NULL,
    trigger   TEXT NOT NULL,                   -- manual | daily
    source    TEXT NOT NULL,                   -- greenhouse | lever | ashby | serpapi
    target    TEXT NOT NULL,                   -- board slug or search query
    found     INTEGER NOT NULL DEFAULT 0,      -- jobs in the response
    kept      INTEGER NOT NULL DEFAULT 0,      -- passed the title gate
    new_jobs  INTEGER NOT NULL DEFAULT 0,      -- stored as new posts
    calls     INTEGER NOT NULL DEFAULT 0,      -- paid API calls (SerpApi searches)
    error     TEXT
  );
  CREATE INDEX idx_source_runs_at ON source_runs(at DESC);
  `,

  // v14 — 038 + 039: the Prepare queue, tailored resumes, and emails that attach the PDF.
  `
  CREATE TABLE prepare_queue (
    id          INTEGER PRIMARY KEY,
    post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    role_index  INTEGER NOT NULL,
    state       TEXT NOT NULL,                 -- waiting_jd | queued | running | done | failed
    note        TEXT,                          -- your "regenerate" note
    error       TEXT,
    rev         INTEGER NOT NULL DEFAULT 1,    -- bumped on every new request: an older run's result is dropped
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (post_id, role_index)
  );
  CREATE TABLE tailored_resumes (
    id          INTEGER PRIMARY KEY,
    post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    role_index  INTEGER NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'resume_en',
    variant     TEXT NOT NULL,
    status      TEXT NOT NULL,                 -- ready | needs_review
    choices     TEXT NOT NULL,                 -- JSON: what was picked from resume.yaml, with reworded text
    changes     TEXT NOT NULL DEFAULT '[]',
    gaps        TEXT NOT NULL DEFAULT '[]',
    warnings    TEXT NOT NULL DEFAULT '[]',
    pdf_path    TEXT NOT NULL,                 -- relative to data/resumes/
    pages       INTEGER NOT NULL,
    provider    TEXT,                          -- claude | gemini | groq | base | you
    model       TEXT,
    note        TEXT,
    created_at  INTEGER NOT NULL,
    UNIQUE (post_id, role_index, kind)
  );
  ALTER TABLE drafts ADD COLUMN resume_mode TEXT NOT NULL DEFAULT 'link';  -- link | attach
  ALTER TABLE drafts ADD COLUMN attachments TEXT;                          -- JSON [{path, filename}], frozen at approval
  `,

  // v15 — 041: the job's country (india | japan), from plain code (lib/country.ts). NULL = not set yet (startup backfill).
  `
  ALTER TABLE posts ADD COLUMN country TEXT;
  CREATE INDEX idx_posts_country ON posts(country);
  `,

  // v16 — 047: job boards find-companies suggested, after the server checked them. One row per board, ever:
  // added or dismissed boards are never suggested again.
  `
  CREATE TABLE company_suggestions (
    id            INTEGER PRIMARY KEY,
    board         TEXT NOT NULL,                       -- greenhouse | lever | ashby
    slug          TEXT NOT NULL,                       -- lower case
    company       TEXT NOT NULL,
    country       TEXT,                                -- india | japan
    why           TEXT,
    url           TEXT,                                -- the board page Claude saw
    jobs_total    INTEGER NOT NULL DEFAULT 0,
    jobs_fit      INTEGER NOT NULL DEFAULT 0,          -- titles that fit your roles
    sample_titles TEXT NOT NULL DEFAULT '[]',          -- JSON, up to 3
    status        TEXT NOT NULL DEFAULT 'suggested',   -- suggested | added | dismissed
    run_id        TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    decided_at    INTEGER,
    UNIQUE (board, slug)
  );
  `,

  // v17 — 049: the Japanese 履歴書 + 職務経歴書 for a Japan job, tailored in the same queue row after the English resume.
  // NULL = not wanted (not a Japan job, or resume_ja.yaml not ready when queued).
  `
  ALTER TABLE prepare_queue ADD COLUMN ja_state TEXT;   -- NULL | queued | running | done | failed
  ALTER TABLE prepare_queue ADD COLUMN ja_error TEXT;
  ALTER TABLE prepare_queue ADD COLUMN ja_note TEXT;    -- your "regenerate" note for the Japanese documents
  `,

  // v18 — 050: which documents a job attaches (tick boxes), and the English CV in the same queue row.
  `
  CREATE TABLE attach_choice (
    post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    role_index  INTEGER NOT NULL,
    kinds       TEXT NOT NULL,     -- JSON list of resume_en | cv_en | rirekisho | shokumu
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (post_id, role_index)
  );
  ALTER TABLE prepare_queue ADD COLUMN cv_state TEXT;   -- NULL | queued | running | done | failed
  ALTER TABLE prepare_queue ADD COLUMN cv_error TEXT;
  ALTER TABLE prepare_queue ADD COLUMN cv_note TEXT;    -- your "regenerate" note for the CV
  `,
];
