-- Ovanite intake store.
--
-- Personal data is limited to what the published privacy notice describes and
-- is retained under the retention window documented in
-- docs/operations/backup-and-retention.md. The raw client address is never
-- stored: `ip_hash` is a salted digest used only for rate limiting.

CREATE TABLE IF NOT EXISTS intake (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  message TEXT,
  note TEXT,
  project TEXT,
  stack TEXT,
  repository TEXT,
  status TEXT,
  dedupe_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  source_origin TEXT,
  ip_hash TEXT NOT NULL,
  request_id TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS intake_dedupe
  ON intake (kind, dedupe_hash);

CREATE INDEX IF NOT EXISTS intake_created
  ON intake (created_at DESC);

CREATE TABLE IF NOT EXISTS intake_rate (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS intake_rate_window
  ON intake_rate (window_start);

-- Attachments for a submission. Objects live in the R2 binding `FILES` under a
-- generated key; this table is the only index to them, and the key is never
-- derived from a visitor-supplied name.
CREATE TABLE IF NOT EXISTS intake_file (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES intake(id),
  object_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  digest TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS intake_file_submission
  ON intake_file (submission_id);

-- Review decisions. `review_status` is `pending`, `approved` or `rejected`;
-- existing rows read as `pending` through the default. The Worker's
-- `ensureSchema` checks `PRAGMA table_info` first so cold-start application is
-- idempotent; when applying this SQL file manually, run the ALTER statements
-- only once against a pre-review database.
ALTER TABLE intake ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE intake ADD COLUMN reviewed_at TEXT;
ALTER TABLE intake_file ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE intake_file ADD COLUMN reviewed_at TEXT;

-- One row per decision. No name or email: a reference, an optional file id,
-- the decision, the acting owner email and a timestamp.
CREATE TABLE IF NOT EXISTS intake_review_audit (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL,
  file_id TEXT,
  decision TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS intake_review_audit_submission
  ON intake_review_audit (submission_id, created_at);

-- Owner console sessions: only the SHA-256 digest of the cookie token is stored.
CREATE TABLE IF NOT EXISTS intake_admin_session (
  id_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS intake_admin_session_expires
  ON intake_admin_session (expires_at);

-- Small key/value state for replay protection (last accepted TOTP step).
CREATE TABLE IF NOT EXISTS intake_admin_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
