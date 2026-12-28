/**
 * Idempotent schema bootstrap.
 *
 * D1 has no migration runner in this deployment path, so the Worker applies the
 * same `CREATE ... IF NOT EXISTS` statements in `schema.sql` once per isolate.
 * They are additive only: this code never drops, alters or truncates an existing
 * table, so a redeploy cannot destroy stored submissions.
 */
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS intake (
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
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS intake_dedupe
    ON intake (kind, dedupe_hash)`,
  `CREATE INDEX IF NOT EXISTS intake_created
    ON intake (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS intake_rate (
    bucket TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS intake_rate_window
    ON intake_rate (window_start)`,
  `CREATE TABLE IF NOT EXISTS intake_file (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL REFERENCES intake(id),
    object_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    content_type TEXT NOT NULL,
    digest TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS intake_file_submission
    ON intake_file (submission_id)`,
  // Review decisions and their audit trail. `intake_review_audit` carries no
  // name or email: a reference, an optional file id, the decision, the acting
  // owner email and a timestamp.
  `CREATE TABLE IF NOT EXISTS intake_review_audit (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    file_id TEXT,
    decision TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS intake_review_audit_submission
    ON intake_review_audit (submission_id, created_at)`,
  // Owner console sessions: only the SHA-256 digest of the cookie token is
  // stored. Expiry is absolute, in epoch milliseconds.
  `CREATE TABLE IF NOT EXISTS intake_admin_session (
    id_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS intake_admin_session_expires
    ON intake_admin_session (expires_at)`,
  // Small key/value state for replay protection (last accepted TOTP step).
  `CREATE TABLE IF NOT EXISTS intake_admin_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

// Columns added after the first release. SQLite has no
// `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so each column is checked with
// PRAGMA table_info first. Additive only.
const ADDITIVE_COLUMNS = [
  ["intake", "review_status", "TEXT NOT NULL DEFAULT 'pending'"],
  ["intake", "reviewed_at", "TEXT"],
  ["intake_file", "review_status", "TEXT NOT NULL DEFAULT 'pending'"],
  ["intake_file", "reviewed_at", "TEXT"],
  ["intake_admin_session", "role", "TEXT NOT NULL DEFAULT 'owner'"],
];

async function ensureColumn(db, table, column, definition) {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all();
  const columns = info.results ?? [];
  if (columns.some((row) => row.name === column)) return;
  try {
    await db
      .prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      .run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/duplicate column name/i.test(message)) throw error;
  }
}

const ready = new WeakSet();

export async function ensureSchema(db) {
  if (ready.has(db)) return;
  for (const statement of SCHEMA_STATEMENTS) {
    await db.prepare(statement).run();
  }
  for (const [table, column, definition] of ADDITIVE_COLUMNS) {
    await ensureColumn(db, table, column, definition);
  }
  ready.add(db);
}
