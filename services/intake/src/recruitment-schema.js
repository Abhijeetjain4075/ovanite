/**
 * Recruitment schema bootstrap and seed for D1.
 *
 * Additive only: `CREATE TABLE IF NOT EXISTS` everywhere, no drops or rewrites.
 * Seeds run with `INSERT OR IGNORE` keyed on stable slugs/keys, so a redeploy
 * never duplicates or overwrites an edited vacancy, rubric or template. Seeded
 * vacancies are drafts: nothing is public until an owner publishes it.
 */
import {
  DEFAULT_BANDS,
  DEFAULT_CRITERIA,
  SEED_TEMPLATES,
  SEED_VACANCIES,
} from "./recruitment-data.js";

export const RECRUITMENT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rec_vacancy (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    role_purpose TEXT NOT NULL,
    responsibilities TEXT NOT NULL,
    required_skills TEXT NOT NULL,
    preferred_skills TEXT NOT NULL,
    evidence_expectations TEXT NOT NULL,
    qualification_criteria TEXT NOT NULL,
    assessment_expectations TEXT NOT NULL,
    compensation_amount INTEGER,
    compensation_currency TEXT,
    compensation_note TEXT,
    compensation_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (compensation_confirmed IN (0, 1)),
    employment_type TEXT,
    location TEXT,
    work_model TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'published', 'paused', 'closed', 'archived')),
    priority INTEGER NOT NULL DEFAULT 99,
    version INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    published_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS rec_vacancy_status ON rec_vacancy (status, priority)`,
  `CREATE TABLE IF NOT EXISTS rec_vacancy_event (
    id TEXT PRIMARY KEY,
    vacancy_id TEXT NOT NULL,
    action TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_vacancy_event_vacancy
    ON rec_vacancy_event (vacancy_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_application (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    vacancy_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    portfolio_url TEXT,
    repository_url TEXT,
    demo_url TEXT,
    project_description TEXT NOT NULL,
    contribution TEXT NOT NULL,
    collaboration_context TEXT,
    assessment_route TEXT,
    technical_explanation TEXT NOT NULL,
    availability TEXT,
    compensation_expectation TEXT,
    consent INTEGER NOT NULL CHECK (consent IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'submitted',
    dedupe_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_origin TEXT,
    ip_hash TEXT NOT NULL,
    request_id TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS rec_application_dedupe
    ON rec_application (vacancy_id, dedupe_hash)`,
  `CREATE INDEX IF NOT EXISTS rec_application_status
    ON rec_application (status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS rec_application_created
    ON rec_application (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS rec_application_vacancy
    ON rec_application (vacancy_id)`,
  `CREATE TABLE IF NOT EXISTS rec_application_artifact (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size > 0),
    content_type TEXT NOT NULL,
    digest TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_artifact_application
    ON rec_application_artifact (application_id)`,
  `CREATE TABLE IF NOT EXISTS rec_application_event (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    action TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    note TEXT,
    internal_note TEXT,
    candidate_visible INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_application_event_application
    ON rec_application_event (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_rubric_version (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL UNIQUE,
    role_family TEXT NOT NULL DEFAULT 'general',
    criteria TEXT NOT NULL,
    bands TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
    created_by TEXT,
    created_at TEXT NOT NULL,
    published_by TEXT,
    published_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS rec_assessment_template (
    id TEXT PRIMARY KEY,
    route TEXT NOT NULL CHECK (route IN ('existing_product', 'controlled_build')),
    key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    version INTEGER NOT NULL,
    scope TEXT NOT NULL,
    workflows TEXT NOT NULL,
    acceptance_criteria TEXT NOT NULL,
    technical_expectations TEXT NOT NULL,
    security_expectations TEXT NOT NULL,
    required_artifacts TEXT NOT NULL,
    rules TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    published_by TEXT,
    published_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS rec_template_route
    ON rec_assessment_template (route, status)`,
  `CREATE TABLE IF NOT EXISTS rec_assessment_run (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    rubric_version_id TEXT NOT NULL,
    route TEXT NOT NULL CHECK (route IN ('existing_product', 'controlled_build')),
    status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'in_progress', 'submitted', 'reviewing', 'completed', 'cancelled')),
    invited_by TEXT,
    invited_at TEXT,
    due_at TEXT,
    submitted_at TEXT,
    submission_summary TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_run_application
    ON rec_assessment_run (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_reviewer_assignment (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    reviewer_email TEXT NOT NULL,
    assignment_role TEXT NOT NULL DEFAULT 'reviewer' CHECK (assignment_role IN ('reviewer', 'adjudicator')),
    assigned_by TEXT NOT NULL,
    assigned_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'assigned',
    UNIQUE (run_id, reviewer_email)
  )`,
  `CREATE INDEX IF NOT EXISTS rec_assignment_reviewer
    ON rec_reviewer_assignment (reviewer_email, status)`,
  `CREATE TABLE IF NOT EXISTS rec_scorecard (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    rubric_version_id TEXT NOT NULL,
    reviewer_email TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    supersedes_id TEXT,
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'amended')),
    ratings TEXT NOT NULL,
    evidence TEXT NOT NULL,
    notes TEXT,
    total REAL NOT NULL CHECK (total >= 0 AND total <= 100),
    scoring_version INTEGER NOT NULL,
    submitted_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_scorecard_run
    ON rec_scorecard (run_id, reviewer_email, revision)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS rec_scorecard_active_unique
    ON rec_scorecard (run_id, reviewer_email) WHERE status = 'submitted'`,
  `CREATE TABLE IF NOT EXISTS rec_critical_gate (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    code TEXT NOT NULL,
    finding TEXT NOT NULL,
    evidence TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    verification TEXT,
    reviewer_email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'cleared', 'dismissed')),
    resolution_note TEXT,
    adjudication_note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_gate_run ON rec_critical_gate (run_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_adjudication (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    adjudicator_email TEXT NOT NULL,
    rationale TEXT NOT NULL,
    resolved_scorecard_ids TEXT,
    resolved_gate_ids TEXT,
    outcome TEXT NOT NULL,
    final_score REAL CHECK (final_score IS NULL OR (final_score >= 0 AND final_score <= 100)),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_adjudication_run
    ON rec_adjudication (run_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_interview (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    scheduled_at TEXT,
    interviewer_email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_interview_application
    ON rec_interview (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_interview_feedback (
    id TEXT PRIMARY KEY,
    interview_id TEXT NOT NULL,
    interviewer_email TEXT NOT NULL,
    criteria TEXT NOT NULL,
    strengths TEXT,
    concerns TEXT,
    follow_up TEXT,
    recommendation TEXT NOT NULL CHECK (recommendation IN ('advance', 'hold', 'not_progressing')),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_feedback_interview
    ON rec_interview_feedback (interview_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_decision (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    recommendation TEXT NOT NULL CHECK (recommendation IN ('hire', 'reject', 'hold')),
    rationale TEXT NOT NULL,
    approver_email TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_decision_application
    ON rec_decision (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_offer (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    compensation_amount INTEGER,
    compensation_currency TEXT,
    engagement_type TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'accepted', 'declined', 'withdrawn')),
    issued_by TEXT,
    issued_at TEXT,
    responded_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (application_id, version)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS rec_offer_app_version
    ON rec_offer (application_id, version)`,
  `CREATE INDEX IF NOT EXISTS rec_offer_application
    ON rec_offer (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_communication (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL,
    template TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'portal',
    delivery_status TEXT NOT NULL,
    failure_reason TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_communication_application
    ON rec_communication (application_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS rec_privacy_request (
    id TEXT PRIMARY KEY,
    application_id TEXT,
    requester_email TEXT NOT NULL,
    request_type TEXT NOT NULL CHECK (request_type IN ('access', 'correction', 'withdrawal', 'deletion')),
    note TEXT,
    status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'in_progress', 'completed', 'refused')),
    resolution_note TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS rec_privacy_created
    ON rec_privacy_request (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rec_staff (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    invited_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS rec_staff_token (
    id TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_staff_token_staff
    ON rec_staff_token (staff_id, expires_at)`,
  `CREATE TABLE IF NOT EXISTS rec_audit_event (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    actor_email TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    payload TEXT,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rec_audit_entity
    ON rec_audit_event (entity_type, entity_id, seq)`,
];

const ADDITIVE_COLUMNS = [
  ["rec_adjudication", "resolved_gate_ids", "TEXT"],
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

const prepared = new WeakSet();

function json(value) {
  return JSON.stringify(value ?? []);
}

async function seedVacancies(db, nowIso) {
  for (const [index, item] of SEED_VACANCIES.entries()) {
    const id = `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    await db
      .prepare(
        `INSERT OR IGNORE INTO rec_vacancy
          (id, slug, code, title, summary, role_purpose, responsibilities,
           required_skills, preferred_skills, evidence_expectations,
           qualification_criteria, assessment_expectations,
           compensation_amount, compensation_currency, compensation_note,
           compensation_confirmed, employment_type, location, work_model,
           status, priority, version, created_by, created_at, updated_by,
           updated_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, 1, ?, ?, ?, ?, NULL)`,
      )
      .bind(
        id,
        item.slug,
        item.code,
        item.title,
        item.summary,
        item.role_purpose,
        json(item.responsibilities),
        json(item.required_skills),
        json(item.preferred_skills),
        json(item.evidence_expectations),
        json(item.qualification_criteria),
        item.assessment_expectations,
        item.compensation_amount,
        item.compensation_currency,
        item.compensation_note,
        item.compensation_confirmed,
        item.employment_type,
        item.location,
        item.work_model,
        item.status,
        item.priority,
        "system:seed",
        nowIso,
        "system:seed",
        nowIso,
      )
      .run();
  }
}

async function seedRubric(db, nowIso) {
  const existing = await db
    .prepare("SELECT id FROM rec_rubric_version WHERE version = 1")
    .first();
  if (existing) return;
  await db
    .prepare(
      `INSERT OR IGNORE INTO rec_rubric_version
        (id, version, role_family, criteria, bands, status, created_by,
         created_at, published_by, published_at)
       VALUES (?, 1, 'general', ?, ?, 'published', ?, ?, ?, ?)`,
    )
    .bind(
      "20000000-0000-4000-8000-000000000001",
      JSON.stringify(DEFAULT_CRITERIA),
      JSON.stringify(DEFAULT_BANDS),
      "system:seed",
      nowIso,
      "system:seed",
      nowIso,
    )
    .run();
}

async function seedTemplates(db, nowIso) {
  for (const [index, template] of SEED_TEMPLATES.entries()) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO rec_assessment_template
          (id, route, key, title, version, scope, workflows,
           acceptance_criteria, technical_expectations, security_expectations,
           required_artifacts, rules, status, created_by, created_at,
           updated_at, published_by, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, ?)`,
      )
      .bind(
        `30000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        template.route,
        template.key,
        template.title,
        template.version,
        template.scope,
        json(template.workflows),
        json(template.acceptance_criteria),
        json(template.technical_expectations),
        json(template.security_expectations),
        json(template.required_artifacts),
        template.rules,
        "system:seed",
        nowIso,
        nowIso,
        "system:seed",
        nowIso,
      )
      .run();
  }
}

/**
 * Applies the schema and seeds once per database object. Safe to call on every
 * request: later calls are a no-op for that object.
 */
export async function ensureRecruitmentSchema(db) {
  if (prepared.has(db)) return;
  for (const statement of RECRUITMENT_SCHEMA) {
    await db.prepare(statement).run();
  }
  for (const [table, column, definition] of ADDITIVE_COLUMNS) {
    await ensureColumn(db, table, column, definition);
  }
  const nowIso = new Date().toISOString();
  await seedVacancies(db, nowIso);
  await seedRubric(db, nowIso);
  await seedTemplates(db, nowIso);
  prepared.add(db);
}

export function resetRecruitmentSchemaMarker(db) {
  prepared.delete(db);
}
