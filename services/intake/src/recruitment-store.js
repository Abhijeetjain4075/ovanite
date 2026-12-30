/**
 * D1 store for the recruitment domain.
 *
 * Every statement is parameterized. Rows are mapped to camelCase objects so the
 * handlers never depend on column names. `ip_hash` is never selected by any
 * method used for admin or public read paths.
 */

function parseJson(value, fallback) {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function vacancyFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    code: row.code,
    title: row.title,
    summary: row.summary,
    rolePurpose: row.role_purpose,
    responsibilities: parseJson(row.responsibilities, []),
    requiredSkills: parseJson(row.required_skills, []),
    preferredSkills: parseJson(row.preferred_skills, []),
    evidenceExpectations: parseJson(row.evidence_expectations, []),
    qualificationCriteria: parseJson(row.qualification_criteria, []),
    assessmentExpectations: row.assessment_expectations,
    compensationAmount: row.compensation_amount === null ? null : Number(row.compensation_amount),
    compensationCurrency: row.compensation_currency ?? null,
    compensationNote: row.compensation_note ?? null,
    compensationConfirmed: Number(row.compensation_confirmed) === 1,
    employmentType: row.employment_type ?? null,
    location: row.location ?? null,
    workModel: row.work_model ?? null,
    status: row.status,
    priority: Number(row.priority),
    version: Number(row.version),
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedBy: row.updated_by ?? null,
    updatedAt: row.updated_at,
    publishedAt: row.published_at ?? null,
  };
}

function applicationFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    reference: row.reference,
    vacancyId: row.vacancy_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone ?? null,
    portfolioUrl: row.portfolio_url ?? null,
    repositoryUrl: row.repository_url ?? null,
    demoUrl: row.demo_url ?? null,
    projectDescription: row.project_description,
    contribution: row.contribution,
    collaborationContext: row.collaboration_context ?? null,
    assessmentRoute: row.assessment_route ?? null,
    technicalExplanation: row.technical_explanation,
    availability: row.availability ?? null,
    compensationExpectation: row.compensation_expectation ?? null,
    consent: Number(row.consent) === 1,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sourceOrigin: row.source_origin ?? null,
  };
}

const APPLICATION_COLUMNS = `id, reference, vacancy_id, full_name, email, phone,
  portfolio_url, repository_url, demo_url, project_description, contribution,
  collaboration_context, assessment_route, technical_explanation, availability,
  compensation_expectation, consent, status, created_at, updated_at, source_origin`;

function artifactFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    objectKey: row.object_key,
    name: row.name,
    size: Number(row.size),
    contentType: row.content_type,
    digest: row.digest,
    createdAt: row.created_at,
  };
}

function variantFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    action: row.action,
    fromStatus: row.from_status ?? null,
    toStatus: row.to_status,
    actorType: row.actor_type,
    actorEmail: row.actor_email,
    note: row.note ?? null,
    internalNote: row.internal_note ?? null,
    candidateVisible: Number(row.candidate_visible) === 1,
    createdAt: row.created_at,
  };
}

function runFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    templateId: row.template_id,
    rubricVersionId: row.rubric_version_id,
    route: row.route,
    status: row.status,
    invitedBy: row.invited_by ?? null,
    invitedAt: row.invited_at ?? null,
    dueAt: row.due_at ?? null,
    submittedAt: row.submitted_at ?? null,
    submissionSummary: row.submission_summary ?? null,
    completedAt: row.completed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function scorecardFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    rubricVersionId: row.rubric_version_id,
    reviewerEmail: row.reviewer_email,
    revision: Number(row.revision),
    supersedesId: row.supersedes_id ?? null,
    status: row.status,
    ratings: parseJson(row.ratings, {}),
    evidence: parseJson(row.evidence, {}),
    notes: row.notes ?? null,
    total: Number(row.total),
    scoringVersion: Number(row.scoring_version),
    submittedAt: row.submitted_at,
    createdAt: row.created_at,
  };
}

function gateFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    code: row.code,
    finding: row.finding,
    evidence: row.evidence,
    severity: row.severity,
    verification: row.verification ?? null,
    reviewerEmail: row.reviewer_email,
    status: row.status,
    resolutionNote: row.resolution_note ?? null,
    adjudicationNote: row.adjudication_note ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function interviewFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    stage: row.stage,
    scheduledAt: row.scheduled_at ?? null,
    interviewerEmail: row.interviewer_email,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function feedbackFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    interviewId: row.interview_id,
    interviewerEmail: row.interviewer_email,
    criteria: parseJson(row.criteria, {}),
    strengths: row.strengths ?? null,
    concerns: row.concerns ?? null,
    followUp: row.follow_up ?? null,
    recommendation: row.recommendation,
    createdAt: row.created_at,
  };
}

function offerFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    version: Number(row.version),
    compensationAmount: row.compensation_amount === null ? null : Number(row.compensation_amount),
    compensationCurrency: row.compensation_currency ?? null,
    engagementType: row.engagement_type ?? null,
    status: row.status,
    issuedBy: row.issued_by ?? null,
    issuedAt: row.issued_at ?? null,
    respondedAt: row.responded_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function communicationFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    template: row.template,
    subject: row.subject,
    body: row.body,
    channel: row.channel,
    deliveryStatus: row.delivery_status,
    failureReason: row.failure_reason ?? null,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
  };
}

function staffFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? null,
  };
}

function templateFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    route: row.route,
    key: row.key,
    title: row.title,
    version: Number(row.version),
    scope: row.scope,
    workflows: parseJson(row.workflows, []),
    acceptanceCriteria: parseJson(row.acceptance_criteria, []),
    technicalExpectations: parseJson(row.technical_expectations, []),
    securityExpectations: parseJson(row.security_expectations, []),
    requiredArtifacts: parseJson(row.required_artifacts, []),
    rules: row.rules,
    status: row.status,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedBy: row.published_by ?? null,
    publishedAt: row.published_at ?? null,
  };
}

function rubricFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    version: Number(row.version),
    roleFamily: row.role_family,
    criteria: parseJson(row.criteria, []),
    bands: parseJson(row.bands, []),
    status: row.status,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    publishedBy: row.published_by ?? null,
    publishedAt: row.published_at ?? null,
  };
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const TERMINAL_FOR_ATTENTION = ["closed", "declined", "withdrawn", "offer_declined", "joined"];

function auditFromRow(row) {
  return {
    seq: Number(row.seq),
    id: row.id,
    actorEmail: row.actor_email,
    actorRole: row.actor_role,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    payload: parseJson(row.payload, null),
    prevHash: row.prev_hash,
    hash: row.hash,
    createdAt: row.created_at,
  };
}

export function createRecruitmentStore(db) {
  const all = async (sql, ...params) => {
    const result = await db.prepare(sql).bind(...params).all();
    return result.results ?? [];
  };
  const one = async (sql, ...params) => db.prepare(sql).bind(...params).first();
  const run = async (sql, ...params) => db.prepare(sql).bind(...params).run();

  return {
    // ---------- vacancies ----------
    async listVacancies() {
      const rows = await all(
        "SELECT * FROM rec_vacancy ORDER BY priority ASC, created_at ASC",
      );
      return rows.map(vacancyFromRow);
    },
    async listPublishedVacancies() {
      const rows = await all(
        "SELECT * FROM rec_vacancy WHERE status = 'published' ORDER BY priority ASC, created_at ASC",
      );
      return rows.map(vacancyFromRow);
    },
    async findVacancyById(id) {
      return vacancyFromRow(await one("SELECT * FROM rec_vacancy WHERE id = ?", id));
    },
    async findVacancyBySlug(slug) {
      return vacancyFromRow(await one("SELECT * FROM rec_vacancy WHERE slug = ?", slug));
    },
    async insertVacancy(record) {
      await run(
        `INSERT INTO rec_vacancy
          (id, slug, code, title, summary, role_purpose, responsibilities,
           required_skills, preferred_skills, evidence_expectations,
           qualification_criteria, assessment_expectations,
           compensation_amount, compensation_currency, compensation_note,
           compensation_confirmed, employment_type, location, work_model,
           status, priority, version, created_by, created_at, updated_by,
           updated_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 'draft', ?, 1, ?, ?, ?, ?, NULL)`,
        record.id,
        record.slug,
        record.code,
        record.title,
        record.summary,
        record.rolePurpose,
        JSON.stringify(record.responsibilities ?? []),
        JSON.stringify(record.requiredSkills ?? []),
        JSON.stringify(record.preferredSkills ?? []),
        JSON.stringify(record.evidenceExpectations ?? []),
        JSON.stringify(record.qualificationCriteria ?? []),
        record.assessmentExpectations ?? "",
        record.compensationAmount ?? null,
        record.compensationCurrency ?? null,
        record.compensationNote ?? null,
        record.compensationConfirmed ? 1 : 0,
        record.employmentType ?? null,
        record.location ?? null,
        record.workModel ?? null,
        record.priority ?? 99,
        record.createdBy,
        record.createdAt,
        record.createdBy,
        record.createdAt,
      );
    },
    async updateVacancy(id, expectedVersion, fields, actorEmail, nowIso) {
      const result = await run(
        `UPDATE rec_vacancy SET
           title = ?, summary = ?, role_purpose = ?, responsibilities = ?,
           required_skills = ?, preferred_skills = ?, evidence_expectations = ?,
           qualification_criteria = ?, assessment_expectations = ?,
           compensation_amount = ?, compensation_currency = ?,
           compensation_note = ?, compensation_confirmed = ?,
           employment_type = ?, location = ?, work_model = ?, priority = ?,
           version = version + 1, updated_by = ?, updated_at = ?
         WHERE id = ? AND version = ?`,
        fields.title,
        fields.summary,
        fields.rolePurpose,
        JSON.stringify(fields.responsibilities ?? []),
        JSON.stringify(fields.requiredSkills ?? []),
        JSON.stringify(fields.preferredSkills ?? []),
        JSON.stringify(fields.evidenceExpectations ?? []),
        JSON.stringify(fields.qualificationCriteria ?? []),
        fields.assessmentExpectations ?? "",
        fields.compensationAmount ?? null,
        fields.compensationCurrency ?? null,
        fields.compensationNote ?? null,
        fields.compensationConfirmed ? 1 : 0,
        fields.employmentType ?? null,
        fields.location ?? null,
        fields.workModel ?? null,
        fields.priority ?? 99,
        actorEmail,
        nowIso,
        id,
        expectedVersion,
      );
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findVacancyById(id);
    },
    async updateVacancyStatus(id, status, publishedAt, actorEmail, nowIso, options = {}) {
      let sql = `UPDATE rec_vacancy
            SET status = ?, published_at = COALESCE(?, published_at),
                updated_by = ?, updated_at = ?, version = version + 1
          WHERE id = ?`;
      const params = [status, publishedAt ?? null, actorEmail, nowIso, id];
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        params.push(options.expectedStatus);
      }
      const result = await run(sql, ...params);
      return Number(result?.meta?.changes ?? 0) > 0;
    },
    async insertVacancyEvent(entry) {
      await run(
        `INSERT INTO rec_vacancy_event
          (id, vacancy_id, action, from_status, to_status, actor_email, note, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_vacancy WHERE id = ?)`,
        entry.id,
        entry.vacancyId,
        entry.action,
        entry.fromStatus ?? null,
        entry.toStatus,
        entry.actorEmail,
        entry.note ?? null,
        entry.createdAt,
        entry.vacancyId,
      );
    },
    async listVacancyEvents(vacancyId) {
      const rows = await all(
        "SELECT * FROM rec_vacancy_event WHERE vacancy_id = ? ORDER BY created_at ASC",
        vacancyId,
      );
      return rows.map((row) => ({
        id: row.id,
        vacancyId: row.vacancy_id,
        action: row.action,
        fromStatus: row.from_status ?? null,
        toStatus: row.to_status,
        actorEmail: row.actor_email,
        note: row.note ?? null,
        createdAt: row.created_at,
      }));
    },

    // ---------- applications ----------
    async insertApplication(record, artifacts) {
      const statements = [
        db
          .prepare(
            `INSERT INTO rec_application
              (id, reference, vacancy_id, full_name, email, phone, portfolio_url,
               repository_url, demo_url, project_description, contribution,
               collaboration_context, assessment_route, technical_explanation,
               availability, compensation_expectation, consent, status,
               dedupe_hash, created_at, updated_at, source_origin, ip_hash,
               request_id)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1,
                    'submitted', ?, ?, ?, ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM rec_vacancy WHERE id = ? AND status = 'published'
             )`,
          )
          .bind(
            record.id,
            record.reference,
            record.vacancyId,
            record.fullName,
            record.email,
            record.phone ?? null,
            record.portfolioUrl ?? null,
            record.repositoryUrl ?? null,
            record.demoUrl ?? null,
            record.projectDescription,
            record.contribution,
            record.collaborationContext ?? null,
            record.assessmentRoute ?? null,
            record.technicalExplanation,
            record.availability ?? null,
            record.compensationExpectation ?? null,
            record.dedupeHash,
            record.createdAt,
            record.createdAt,
            record.sourceOrigin ?? null,
            record.ipHash,
            record.requestId ?? null,
            record.vacancyId,
          ),
        ...artifacts.map((row) =>
          db
            .prepare(
              `INSERT INTO rec_application_artifact
                (id, application_id, object_key, name, size, content_type, digest, created_at)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
            )
            .bind(
              row.id,
              record.id,
              row.objectKey,
              row.name,
              row.size,
              row.contentType,
              row.digest,
              row.createdAt,
              record.id,
            ),
        ),
      ];
      const results = await db.batch(statements);
      return Number(results?.[0]?.meta?.changes ?? 0) > 0;
    },
    async findApplicationByDedupe(vacancyId, dedupeHash) {
      const row = await one(
        "SELECT id, reference FROM rec_application WHERE vacancy_id = ? AND dedupe_hash = ?",
        vacancyId,
        dedupeHash,
      );
      return row ? { id: row.id, reference: row.reference } : null;
    },
    async findApplicationById(id) {
      return applicationFromRow(
        await one(`SELECT ${APPLICATION_COLUMNS} FROM rec_application WHERE id = ?`, id),
      );
    },
    async findApplicationByReference(reference) {
      return applicationFromRow(
        await one(
          `SELECT ${APPLICATION_COLUMNS} FROM rec_application WHERE reference = ?`,
          reference,
        ),
      );
    },
    async listApplications({ status, vacancyId, q, limit = 50, offset = 0 } = {}) {
      const where = [];
      const params = [];
      if (status) {
        where.push("status = ?");
        params.push(status);
      }
      if (vacancyId) {
        where.push("vacancy_id = ?");
        params.push(vacancyId);
      }
      if (q) {
        where.push(
          "(reference LIKE ? ESCAPE '\\' OR full_name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR project_description LIKE ? ESCAPE '\\')",
        );
        const escaped = String(q).replace(/[\\%_]/g, "\\$&");
        const like = `%${escaped}%`;
        params.push(like, like, like, like);
      }
      const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      const totalRow = await one(
        `SELECT COUNT(*) AS total FROM rec_application ${clause}`,
        ...params,
      );
      const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
      const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
      const rows = await all(
        `SELECT ${APPLICATION_COLUMNS} FROM rec_application ${clause}
          ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        ...params,
        safeLimit,
        safeOffset,
      );
      return { rows: rows.map(applicationFromRow), total: Number(totalRow?.total ?? 0) };
    },
    async updateApplicationStatus(id, status, nowIso, options = {}) {
      let sql = "UPDATE rec_application SET status = ?, updated_at = ? WHERE id = ?";
      const params = [status, nowIso, id];
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        params.push(options.expectedStatus);
      }
      const result = await run(sql, ...params);
      return Number(result?.meta?.changes ?? 0) > 0;
    },
    async listApplicationArtifacts(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_application_artifact WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows.map(artifactFromRow);
    },
    async findApplicationArtifact(id) {
      return artifactFromRow(
        await one("SELECT * FROM rec_application_artifact WHERE id = ?", id),
      );
    },
    async insertApplicationEvent(entry) {
      await run(
        `INSERT INTO rec_application_event
          (id, application_id, action, from_status, to_status, actor_type,
           actor_email, note, internal_note, candidate_visible, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        entry.id,
        entry.applicationId,
        entry.action,
        entry.fromStatus ?? null,
        entry.toStatus,
        entry.actorType,
        entry.actorEmail,
        entry.note ?? null,
        entry.internalNote ?? null,
        entry.candidateVisible === false ? 0 : 1,
        entry.createdAt,
        entry.applicationId,
      );
    },
    async listApplicationEvents(applicationId, { includeInternal = true } = {}) {
      const rows = await all(
        "SELECT * FROM rec_application_event WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows
        .map(variantFromRow)
        .filter((event) => includeInternal || event.candidateVisible);
    },
    async countApplicationsByStatus() {
      const rows = await all(
        "SELECT status, COUNT(*) AS total FROM rec_application GROUP BY status",
      );
      const counts = {};
      for (const row of rows) counts[row.status] = Number(row.total);
      return counts;
    },
    async countApplications() {
      const row = await one("SELECT COUNT(*) AS total FROM rec_application");
      return Number(row?.total ?? 0);
    },
    async countVacanciesByStatus() {
      const rows = await all(
        "SELECT status, COUNT(*) AS total FROM rec_vacancy GROUP BY status",
      );
      const counts = {};
      for (const row of rows) counts[row.status] = Number(row.total);
      return counts;
    },
    async countAttentionApplications(olderThanIso) {
      const placeholders = TERMINAL_FOR_ATTENTION.map(() => "?").join(", ");
      const row = await one(
        `SELECT COUNT(*) AS total FROM rec_application
          WHERE status = 'hold'
             OR (updated_at < ? AND status NOT IN (${placeholders}))`,
        olderThanIso,
        ...TERMINAL_FOR_ATTENTION,
      );
      return Number(row?.total ?? 0);
    },
    async deleteApplication(id, nowIso = new Date().toISOString()) {
      // Audit rows are deliberately kept: erasure removes personal data, and
      // the audit trail carries only the reference. Privacy request rows are
      // also kept as compliance evidence, detached from the erased application.
      // Everything runs in one D1 batch, so a failure rolls the whole erase
      // back and a retry starts from the same intact state.
      const runAll = [
        ["UPDATE rec_privacy_request SET application_id = NULL, updated_at = ? WHERE application_id = ?", nowIso, id],
        ["DELETE FROM rec_interview_feedback WHERE interview_id IN (SELECT id FROM rec_interview WHERE application_id = ?)", id],
        ["DELETE FROM rec_interview WHERE application_id = ?", id],
        ["DELETE FROM rec_decision WHERE application_id = ?", id],
        ["DELETE FROM rec_offer WHERE application_id = ?", id],
        ["DELETE FROM rec_communication WHERE application_id = ?", id],
        ["DELETE FROM rec_application_event WHERE application_id = ?", id],
        ["DELETE FROM rec_application_artifact WHERE application_id = ?", id],
        [
          `DELETE FROM rec_scorecard WHERE run_id IN
             (SELECT id FROM rec_assessment_run WHERE application_id = ?)`,
          id,
        ],
        [
          `DELETE FROM rec_critical_gate WHERE run_id IN
             (SELECT id FROM rec_assessment_run WHERE application_id = ?)`,
          id,
        ],
        [
          `DELETE FROM rec_adjudication WHERE run_id IN
             (SELECT id FROM rec_assessment_run WHERE application_id = ?)`,
          id,
        ],
        [
          `DELETE FROM rec_reviewer_assignment WHERE run_id IN
             (SELECT id FROM rec_assessment_run WHERE application_id = ?)`,
          id,
        ],
        ["DELETE FROM rec_assessment_run WHERE application_id = ?", id],
        ["DELETE FROM rec_application WHERE id = ?", id],
      ];
      const results = await db.batch(
        runAll.map(([sql, ...params]) => db.prepare(sql).bind(...params)),
      );
      return Number(results[results.length - 1]?.meta?.changes ?? 0) > 0;
    },

    // ---------- rubrics ----------
    async listRubrics() {
      const rows = await all("SELECT * FROM rec_rubric_version ORDER BY version DESC");
      return rows.map(rubricFromRow);
    },
    async findRubricById(id) {
      return rubricFromRow(
        await one("SELECT * FROM rec_rubric_version WHERE id = ?", id),
      );
    },
    async findPublishedRubric(roleFamily = "general") {
      return rubricFromRow(
        await one(
          "SELECT * FROM rec_rubric_version WHERE status = 'published' AND role_family = ? ORDER BY version DESC LIMIT 1",
          roleFamily,
        ),
      );
    },
    async insertRubric(record) {
      await run(
        `INSERT INTO rec_rubric_version
          (id, version, role_family, criteria, bands, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
        record.id,
        record.version,
        record.roleFamily ?? "general",
        JSON.stringify(record.criteria),
        JSON.stringify(record.bands),
        record.createdBy,
        record.createdAt,
      );
    },
    async publishRubric(id, actorEmail, nowIso) {
      const rubric = await this.findRubricById(id);
      if (!rubric) return null;
      await db.batch([
        db
          .prepare(
            "UPDATE rec_rubric_version SET status = 'retired' WHERE role_family = ? AND status = 'published' AND id <> ?",
          )
          .bind(rubric.roleFamily, id),
        db
          .prepare(
            "UPDATE rec_rubric_version SET status = 'published', published_by = ?, published_at = ? WHERE id = ?",
          )
          .bind(actorEmail, nowIso, id),
      ]);
      return this.findRubricById(id);
    },

    // ---------- templates ----------
    async listTemplates() {
      const rows = await all(
        "SELECT * FROM rec_assessment_template ORDER BY route ASC, version DESC",
      );
      return rows.map(templateFromRow);
    },
    async findTemplateById(id) {
      return templateFromRow(
        await one("SELECT * FROM rec_assessment_template WHERE id = ?", id),
      );
    },
    async findPublishedTemplateByRoute(route) {
      return templateFromRow(
        await one(
          "SELECT * FROM rec_assessment_template WHERE route = ? AND status = 'published' ORDER BY version DESC LIMIT 1",
          route,
        ),
      );
    },
    async insertTemplate(record) {
      await run(
        `INSERT INTO rec_assessment_template
          (id, route, key, title, version, scope, workflows, acceptance_criteria,
           technical_expectations, security_expectations, required_artifacts,
           rules, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
        record.id,
        record.route,
        record.key,
        record.title,
        record.version,
        record.scope,
        JSON.stringify(record.workflows ?? []),
        JSON.stringify(record.acceptanceCriteria ?? []),
        JSON.stringify(record.technicalExpectations ?? []),
        JSON.stringify(record.securityExpectations ?? []),
        JSON.stringify(record.requiredArtifacts ?? []),
        record.rules,
        record.createdBy,
        record.createdAt,
        record.createdAt,
      );
    },
    async publishTemplate(id, actorEmail, nowIso) {
      const template = await this.findTemplateById(id);
      if (!template) return null;
      await db.batch([
        db
          .prepare(
            "UPDATE rec_assessment_template SET status = 'retired' WHERE route = ? AND status = 'published' AND id <> ?",
          )
          .bind(template.route, id),
        db
          .prepare(
            "UPDATE rec_assessment_template SET status = 'published', published_by = ?, published_at = ? WHERE id = ?",
          )
          .bind(actorEmail, nowIso, id),
      ]);
      return this.findTemplateById(id);
    },

    // ---------- assessment runs ----------
    async countRunsByStatus() {
      const rows = await all(
        "SELECT status, COUNT(*) AS total FROM rec_assessment_run GROUP BY status",
      );
      const counts = {};
      for (const row of rows) counts[row.status] = Number(row.total);
      return counts;
    },
    async countOffersByStatus() {
      const rows = await all(
        "SELECT status, COUNT(*) AS total FROM rec_offer GROUP BY status",
      );
      const counts = {};
      for (const row of rows) counts[row.status] = Number(row.total);
      return counts;
    },
    async insertRun(record) {
      await run(
        `INSERT INTO rec_assessment_run
          (id, application_id, template_id, rubric_version_id, route, status,
           invited_by, invited_at, due_at, submitted_at, submission_summary,
           completed_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        record.id,
        record.applicationId,
        record.templateId,
        record.rubricVersionId,
        record.route,
        record.status ?? "invited",
        record.invitedBy,
        record.invitedAt,
        record.dueAt ?? null,
        record.createdAt,
        record.createdAt,
        record.applicationId,
      );
    },
    async findRunById(id) {
      return runFromRow(
        await one("SELECT * FROM rec_assessment_run WHERE id = ?", id),
      );
    },
    async listRunsByApplication(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_assessment_run WHERE application_id = ? ORDER BY created_at DESC",
        applicationId,
      );
      return rows.map(runFromRow);
    },
    async listRuns() {
      const rows = await all(
        "SELECT * FROM rec_assessment_run ORDER BY created_at DESC LIMIT 200",
      );
      return rows.map(runFromRow);
    },
    async updateRun(id, fields, nowIso, options = {}) {
      const updates = [];
      const values = [];
      const map = {
        status: "status",
        dueAt: "due_at",
        submittedAt: "submitted_at",
        submissionSummary: "submission_summary",
        completedAt: "completed_at",
      };
      for (const [key, column] of Object.entries(map)) {
        if (Object.hasOwn(fields, key)) {
          updates.push(`${column} = ?`);
          values.push(fields[key] ?? null);
        }
      }
      updates.push("updated_at = ?");
      values.push(nowIso, id);
      let sql = `UPDATE rec_assessment_run SET ${updates.join(", ")} WHERE id = ?`;
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        values.push(options.expectedStatus);
      }
      const result = await run(sql, ...values);
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findRunById(id);
    },

    // ---------- reviewer assignments ----------
    async insertAssignment(record) {
      await run(
        `INSERT INTO rec_reviewer_assignment
          (id, run_id, reviewer_email, assignment_role, assigned_by, assigned_at, status)
         SELECT ?, ?, ?, ?, ?, ?, 'assigned'
         WHERE EXISTS (SELECT 1 FROM rec_assessment_run WHERE id = ?)`,
        record.id,
        record.runId,
        record.reviewerEmail,
        record.assignmentRole ?? "reviewer",
        record.assignedBy,
        record.assignedAt,
        record.runId,
      );
    },
    async findAssignment(runId, reviewerEmail) {
      const row = await one(
        "SELECT * FROM rec_reviewer_assignment WHERE run_id = ? AND reviewer_email = ?",
        runId,
        reviewerEmail,
      );
      if (!row) return null;
      return {
        id: row.id,
        runId: row.run_id,
        reviewerEmail: row.reviewer_email,
        assignmentRole: row.assignment_role,
        assignedBy: row.assigned_by,
        assignedAt: row.assigned_at,
        status: row.status,
      };
    },
    async listAssignments(runId) {
      const rows = await all(
        "SELECT * FROM rec_reviewer_assignment WHERE run_id = ? ORDER BY assigned_at ASC",
        runId,
      );
      return rows.map((row) => ({
        id: row.id,
        runId: row.run_id,
        reviewerEmail: row.reviewer_email,
        assignmentRole: row.assignment_role,
        assignedBy: row.assigned_by,
        assignedAt: row.assigned_at,
        status: row.status,
      }));
    },
    async updateAssignmentStatus(runId, reviewerEmail, status) {
      await run(
        "UPDATE rec_reviewer_assignment SET status = ? WHERE run_id = ? AND reviewer_email = ?",
        status,
        runId,
        reviewerEmail,
      );
    },

    // ---------- scorecards ----------
    async insertScorecard(record) {
      const insertStmt = record.supersedesId
        ? db
            .prepare(
              `INSERT INTO rec_scorecard
                (id, run_id, rubric_version_id, reviewer_email, revision, supersedes_id,
                 status, ratings, evidence, notes, total, scoring_version,
                 submitted_at, created_at)
               SELECT ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM rec_assessment_run
                  WHERE id = ? AND status IN ('submitted', 'reviewing')
               )`,
            )
            .bind(
              record.id,
              record.runId,
              record.rubricVersionId,
              record.reviewerEmail,
              record.revision,
              record.supersedesId,
              JSON.stringify(record.ratings),
              JSON.stringify(record.evidence),
              record.notes ?? null,
              record.total,
              record.scoringVersion,
              record.createdAt,
              record.createdAt,
              record.runId,
            )
        : db
            .prepare(
              `INSERT INTO rec_scorecard
                (id, run_id, rubric_version_id, reviewer_email, revision, supersedes_id,
                 status, ratings, evidence, notes, total, scoring_version,
                 submitted_at, created_at)
               SELECT ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM rec_assessment_run
                  WHERE id = ? AND status IN ('submitted', 'reviewing')
               )`,
            )
            .bind(
              record.id,
              record.runId,
              record.rubricVersionId,
              record.reviewerEmail,
              record.revision,
              null,
              JSON.stringify(record.ratings),
              JSON.stringify(record.evidence),
              record.notes ?? null,
              record.total,
              record.scoringVersion,
              record.createdAt,
              record.createdAt,
              record.runId,
            );
      if (record.supersedesId) {
        const results = await db.batch([
          db
            .prepare(
              `UPDATE rec_scorecard
                  SET status = 'amended'
                WHERE id = ? AND status = 'submitted'
                  AND EXISTS (
                    SELECT 1 FROM rec_assessment_run
                     WHERE id = ? AND status IN ('submitted', 'reviewing')
                  )`,
            )
            .bind(record.supersedesId, record.runId),
          insertStmt,
        ]);
        return Number(results?.[1]?.meta?.changes ?? 0) > 0;
      }
      const result = await insertStmt.run();
      return Number(result?.meta?.changes ?? 0) > 0;
    },
    async listScorecards(runId, { activeOnly = true } = {}) {
      const rows = await all(
        `SELECT * FROM rec_scorecard WHERE run_id = ?
          ${activeOnly ? "AND status = 'submitted'" : ""}
          ORDER BY created_at ASC`,
        runId,
      );
      return rows.map(scorecardFromRow);
    },
    async findScorecardById(id) {
      return scorecardFromRow(
        await one("SELECT * FROM rec_scorecard WHERE id = ?", id),
      );
    },
    async listScorecardsByReviewer(reviewerEmail) {
      const rows = await all(
        "SELECT * FROM rec_scorecard WHERE reviewer_email = ? ORDER BY created_at DESC",
        reviewerEmail,
      );
      return rows.map(scorecardFromRow);
    },

    // ---------- critical gates ----------
    async insertGate(record) {
      await run(
        `INSERT INTO rec_critical_gate
          (id, run_id, code, finding, evidence, severity, verification,
           reviewer_email, status, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_assessment_run WHERE id = ?)`,
        record.id,
        record.runId,
        record.code,
        record.finding,
        record.evidence,
        record.severity,
        record.verification ?? null,
        record.reviewerEmail,
        record.createdAt,
        record.createdAt,
        record.runId,
      );
    },
    async listGates(runId) {
      const rows = await all(
        "SELECT * FROM rec_critical_gate WHERE run_id = ? ORDER BY created_at ASC",
        runId,
      );
      return rows.map(gateFromRow);
    },
    async findGateById(id) {
      return gateFromRow(
        await one("SELECT * FROM rec_critical_gate WHERE id = ?", id),
      );
    },
    async updateGate(id, fields, nowIso, options = {}) {
      const updates = [];
      const values = [];
      const map = {
        status: "status",
        resolutionNote: "resolution_note",
        adjudicationNote: "adjudication_note",
      };
      for (const [key, column] of Object.entries(map)) {
        if (Object.hasOwn(fields, key)) {
          updates.push(`${column} = ?`);
          values.push(fields[key] ?? null);
        }
      }
      updates.push("updated_at = ?");
      values.push(nowIso, id);
      let sql = `UPDATE rec_critical_gate SET ${updates.join(", ")} WHERE id = ?`;
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        values.push(options.expectedStatus);
      }
      const result = await run(sql, ...values);
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findGateById(id);
    },

    // ---------- adjudication ----------
    async insertAdjudication(record) {
      await run(
        `INSERT INTO rec_adjudication
          (id, run_id, adjudicator_email, rationale, resolved_scorecard_ids,
           resolved_gate_ids, outcome, final_score, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_assessment_run WHERE id = ?)`,
        record.id,
        record.runId,
        record.adjudicatorEmail,
        record.rationale,
        JSON.stringify(record.resolvedScorecardIds ?? []),
        JSON.stringify(record.resolvedGateIds ?? []),
        record.outcome,
        record.finalScore ?? null,
        record.createdAt,
        record.runId,
      );
    },
    async listAdjudications(runId) {
      const rows = await all(
        "SELECT * FROM rec_adjudication WHERE run_id = ? ORDER BY created_at ASC",
        runId,
      );
      return rows.map((row) => ({
        id: row.id,
        runId: row.run_id,
        adjudicatorEmail: row.adjudicator_email,
        rationale: row.rationale,
        resolvedScorecardIds: parseJson(row.resolved_scorecard_ids, []),
        resolvedGateIds: parseJson(row.resolved_gate_ids, []),
        outcome: row.outcome,
        finalScore: row.final_score === null ? null : Number(row.final_score),
        createdAt: row.created_at,
      }));
    },

    // ---------- interviews ----------
    async insertInterview(record) {
      await run(
        `INSERT INTO rec_interview
          (id, application_id, stage, scheduled_at, interviewer_email, status,
           created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, 'scheduled', ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        record.id,
        record.applicationId,
        record.stage,
        record.scheduledAt ?? null,
        record.interviewerEmail,
        record.createdAt,
        record.createdAt,
        record.applicationId,
      );
    },
    async findInterviewById(id) {
      return interviewFromRow(
        await one("SELECT * FROM rec_interview WHERE id = ?", id),
      );
    },
    async listInterviews(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_interview WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows.map(interviewFromRow);
    },
    async updateInterview(id, fields, nowIso, options = {}) {
      const updates = [];
      const values = [];
      if (Object.hasOwn(fields, "status")) {
        updates.push("status = ?");
        values.push(fields.status);
      }
      if (Object.hasOwn(fields, "scheduledAt")) {
        updates.push("scheduled_at = ?");
        values.push(fields.scheduledAt ?? null);
      }
      updates.push("updated_at = ?");
      values.push(nowIso, id);
      let sql = `UPDATE rec_interview SET ${updates.join(", ")} WHERE id = ?`;
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        values.push(options.expectedStatus);
      }
      const result = await run(sql, ...values);
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findInterviewById(id);
    },
    async insertFeedback(record) {
      await run(
        `INSERT INTO rec_interview_feedback
          (id, interview_id, interviewer_email, criteria, strengths, concerns,
           follow_up, recommendation, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_interview WHERE id = ?)`,
        record.id,
        record.interviewId,
        record.interviewerEmail,
        JSON.stringify(record.criteria ?? {}),
        record.strengths ?? null,
        record.concerns ?? null,
        record.followUp ?? null,
        record.recommendation,
        record.createdAt,
        record.interviewId,
      );
    },
    async listFeedback(interviewId) {
      const rows = await all(
        "SELECT * FROM rec_interview_feedback WHERE interview_id = ? ORDER BY created_at ASC",
        interviewId,
      );
      return rows.map(feedbackFromRow);
    },

    // ---------- decisions & offers ----------
    async insertDecision(record) {
      await run(
        `INSERT INTO rec_decision
          (id, application_id, recommendation, rationale, approver_email, created_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        record.id,
        record.applicationId,
        record.recommendation,
        record.rationale,
        record.approverEmail,
        record.createdAt,
        record.applicationId,
      );
    },
    async listDecisions(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_decision WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows.map((row) => ({
        id: row.id,
        applicationId: row.application_id,
        recommendation: row.recommendation,
        rationale: row.rationale,
        approverEmail: row.approver_email,
        createdAt: row.created_at,
      }));
    },
    async insertOffer(record) {
      await run(
        `INSERT INTO rec_offer
          (id, application_id, version, compensation_amount, compensation_currency,
           engagement_type, status, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 'draft', ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        record.id,
        record.applicationId,
        record.version,
        record.compensationAmount ?? null,
        record.compensationCurrency ?? null,
        record.engagementType ?? null,
        record.createdAt,
        record.createdAt,
        record.applicationId,
      );
    },
    async findOfferById(id) {
      return offerFromRow(await one("SELECT * FROM rec_offer WHERE id = ?", id));
    },
    async listOffers(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_offer WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows.map(offerFromRow);
    },
    async updateOffer(id, fields, nowIso, options = {}) {
      const updates = [];
      const values = [];
      const map = {
        status: "status",
        issuedBy: "issued_by",
        issuedAt: "issued_at",
        respondedAt: "responded_at",
      };
      for (const [key, column] of Object.entries(map)) {
        if (Object.hasOwn(fields, key)) {
          updates.push(`${column} = ?`);
          values.push(fields[key] ?? null);
        }
      }
      updates.push("updated_at = ?");
      values.push(nowIso, id);
      let sql = `UPDATE rec_offer SET ${updates.join(", ")} WHERE id = ?`;
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        values.push(options.expectedStatus);
      }
      const result = await run(sql, ...values);
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findOfferById(id);
    },

    // ---------- communications ----------
    async insertCommunication(record) {
      await run(
        `INSERT INTO rec_communication
          (id, application_id, template, subject, body, channel, delivery_status,
           failure_reason, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM rec_application WHERE id = ?)`,
        record.id,
        record.applicationId,
        record.template,
        record.subject,
        record.body,
        record.channel ?? "portal",
        record.deliveryStatus,
        record.failureReason ?? null,
        record.createdBy ?? null,
        record.createdAt,
        record.applicationId,
      );
    },
    async listCommunications(applicationId) {
      const rows = await all(
        "SELECT * FROM rec_communication WHERE application_id = ? ORDER BY created_at ASC",
        applicationId,
      );
      return rows.map(communicationFromRow);
    },

    // ---------- privacy requests ----------
    async insertPrivacyRequest(record) {
      await run(
        `INSERT INTO rec_privacy_request
          (id, application_id, requester_email, request_type, note, status,
           created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?)`,
        record.id,
        record.applicationId ?? null,
        record.requesterEmail,
        record.requestType,
        record.note ?? null,
        record.createdBy,
        record.createdAt,
        record.createdAt,
      );
    },
    async listPrivacyRequests() {
      const rows = await all(
        "SELECT * FROM rec_privacy_request ORDER BY created_at DESC LIMIT 200",
      );
      return rows.map((row) => ({
        id: row.id,
        applicationId: row.application_id ?? null,
        requesterEmail: row.requester_email,
        requestType: row.request_type,
        note: row.note ?? null,
        status: row.status,
        resolutionNote: row.resolution_note ?? null,
        createdBy: row.created_by ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at ?? null,
      }));
    },
    async findPrivacyRequestById(id) {
      const row = await one("SELECT * FROM rec_privacy_request WHERE id = ?", id);
      if (!row) return null;
      return {
        id: row.id,
        applicationId: row.application_id ?? null,
        requesterEmail: row.requester_email,
        requestType: row.request_type,
        note: row.note ?? null,
        status: row.status,
        resolutionNote: row.resolution_note ?? null,
        createdAt: row.created_at,
      };
    },
    async updatePrivacyRequest(id, fields, nowIso, options = {}) {
      const current = await this.findPrivacyRequestById(id);
      if (!current) return null;
      const next = { ...current, ...fields };
      let sql = `UPDATE rec_privacy_request
            SET status = ?, resolution_note = ?, updated_at = ?, completed_at = ?
          WHERE id = ?`;
      const params = [
        next.status,
        next.resolutionNote ?? null,
        nowIso,
        next.completedAt ?? null,
        id,
      ];
      if (options.expectedStatus !== undefined) {
        sql += " AND status = ?";
        params.push(options.expectedStatus);
      }
      const result = await run(sql, ...params);
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findPrivacyRequestById(id);
    },

    // ---------- staff ----------
    async listStaff() {
      const rows = await all("SELECT * FROM rec_staff ORDER BY created_at ASC");
      return rows.map(staffFromRow);
    },
    async findStaffByEmail(email) {
      return staffFromRow(
        await one("SELECT * FROM rec_staff WHERE email = ?", email),
      );
    },
    async findStaffById(id) {
      return staffFromRow(await one("SELECT * FROM rec_staff WHERE id = ?", id));
    },
    async insertStaff(record) {
      await run(
        `INSERT INTO rec_staff (id, email, role, status, invited_by, created_at)
         VALUES (?, ?, ?, 'active', ?, ?)`,
        record.id,
        record.email,
        record.role,
        record.invitedBy,
        record.createdAt,
      );
    },
    async updateStaffStatus(id, status, revokedAt) {
      await run(
        "UPDATE rec_staff SET status = ?, revoked_at = ? WHERE id = ?",
        status,
        revokedAt ?? null,
        id,
      );
    },
    async setStaffRole(id, role) {
      await run("UPDATE rec_staff SET role = ? WHERE id = ?", role, id);
    },
    async insertStaffToken(record) {
      await run(
        `INSERT INTO rec_staff_token
          (id, staff_id, token_hash, expires_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        record.id,
        record.staffId,
        record.tokenHash,
        record.expiresAt,
        record.createdBy,
        record.createdAt,
      );
    },
    async findStaffTokenByHash(tokenHash) {
      const row = await one(
        "SELECT * FROM rec_staff_token WHERE token_hash = ?",
        tokenHash,
      );
      if (!row) return null;
      return {
        id: row.id,
        staffId: row.staff_id,
        tokenHash: row.token_hash,
        expiresAt: Number(row.expires_at),
        usedAt: row.used_at ?? null,
        createdAt: row.created_at,
      };
    },
    async markStaffTokenUsed(id, usedAt) {
      const result = await run(
        "UPDATE rec_staff_token SET used_at = ? WHERE id = ? AND used_at IS NULL",
        usedAt,
        id,
      );
      return Number(result?.meta?.changes ?? 0) > 0;
    },
    async deleteStaffTokens(staffId) {
      await run("DELETE FROM rec_staff_token WHERE staff_id = ?", staffId);
    },

    // ---------- audit (hash-chained, append-only) ----------
    //
    // Each event names its own `seq` explicitly. Two concurrent appends read
    // the same tail, but only one can insert that `seq`; the loser gets a
    // constraint error and retries from the new tail. The hash covers `seq`
    // (v2), so reordering or removing a row breaks verification too. Old v1
    // rows (hashed without `seq`) stay verifiable.
    async appendAudit(entry) {
      const id = entry.id ?? crypto.randomUUID();
      const payload = entry.payload ?? null;
      const payloadText = payload === null ? null : JSON.stringify(payload);
      // One writer wins each round, so N concurrent writers may need up to N
      // rounds. The cap leaves headroom and the small jitter spreads retries.
      const maxAttempts = 64;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const tail = await one(
          "SELECT seq, hash FROM rec_audit_event ORDER BY seq DESC LIMIT 1",
        );
        const seq = (tail ? Number(tail.seq) : 0) + 1;
        const prevHash = tail?.hash ?? "genesis";
        const canonical = JSON.stringify([
          "v2",
          prevHash,
          seq,
          entry.actorEmail,
          entry.actorRole,
          entry.action,
          entry.entityType,
          entry.entityId,
          payload,
          entry.createdAt,
        ]);
        const hash = await sha256Hex(canonical);
        try {
          await run(
            `INSERT INTO rec_audit_event
              (seq, id, actor_email, actor_role, action, entity_type, entity_id,
               payload, prev_hash, hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            seq,
            id,
            entry.actorEmail,
            entry.actorRole,
            entry.action,
            entry.entityType,
            entry.entityId,
            payloadText,
            prevHash,
            hash,
            entry.createdAt,
          );
          return { id, hash, prevHash, seq };
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (
            attempt + 1 < maxAttempts &&
            /constraint failed|UNIQUE|PRIMARY KEY/i.test(message)
          ) {
            await new Promise((resolve) =>
              setTimeout(resolve, Math.floor(Math.random() * 4)),
            );
            continue;
          }
          throw error;
        }
      }
      throw new Error("audit_append_conflict");
    },
    async listAudit(limit = 100, offset = 0) {
      const safeLimit = Math.min(500, Math.max(1, Math.trunc(Number(limit) || 100)));
      const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
      const rows = await all(
        "SELECT * FROM rec_audit_event ORDER BY seq DESC LIMIT ? OFFSET ?",
        safeLimit,
        safeOffset,
      );
      return rows.map(auditFromRow);
    },
    async verifyAudit() {
      const pageSize = 500;
      let offset = 0;
      let prevHash = "genesis";
      let count = 0;
      let legacyCount = 0;
      while (true) {
        const raw = await all(
          "SELECT * FROM rec_audit_event ORDER BY seq ASC LIMIT ? OFFSET ?",
          pageSize,
          offset,
        );
        for (const row of raw) {
          let payloadCorrupt = false;
          if (row.payload !== null && row.payload !== undefined && row.payload !== "") {
            try {
              JSON.parse(row.payload);
            } catch {
              payloadCorrupt = true;
            }
          }
          const event = auditFromRow(row);
          if (payloadCorrupt) {
            return {
              valid: false,
              count,
              legacyCount,
              brokenAtId: event.id,
              brokenAtSeq: event.seq,
              reason: "corrupt_payload",
            };
          }
          if (event.seq !== count + 1) {
            return {
              valid: false,
              count,
              legacyCount,
              brokenAtId: event.id,
              brokenAtSeq: event.seq,
              reason: "sequence_gap",
            };
          }
          if (event.prevHash !== prevHash) {
            return {
              valid: false,
              count,
              legacyCount,
              brokenAtId: event.id,
              brokenAtSeq: event.seq,
              reason: "missing_predecessor",
            };
          }
          const v2 = await sha256Hex(
            JSON.stringify([
              "v2",
              prevHash,
              event.seq,
              event.actorEmail,
              event.actorRole,
              event.action,
              event.entityType,
              event.entityId,
              event.payload,
              event.createdAt,
            ]),
          );
          if (event.hash === v2) {
            // current hash format
          } else {
            const v1 = await sha256Hex(
              JSON.stringify([
                prevHash,
                event.actorEmail,
                event.actorRole,
                event.action,
                event.entityType,
                event.entityId,
                event.payload,
                event.createdAt,
              ]),
            );
            if (event.hash === v1) {
              legacyCount += 1;
            } else {
              return {
                valid: false,
                count,
                legacyCount,
                brokenAtId: event.id,
                brokenAtSeq: event.seq,
                reason: "hash_mismatch",
              };
            }
          }
          prevHash = event.hash;
          count += 1;
        }
        offset += raw.length;
        if (raw.length < pageSize) break;
      }
      return { valid: true, count, legacyCount, headHash: prevHash };
    },

    async takeRateToken(bucket, windowStart) {
      const row = await one(
        `INSERT INTO intake_rate (bucket, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT(bucket) DO UPDATE SET count = count + 1
         RETURNING count`,
        bucket,
        windowStart,
      );
      if (Math.random() < 0.05) {
        await run("DELETE FROM intake_rate WHERE window_start < ?", windowStart - 48 * 60 * 60 * 1000).catch(() => {});
      }
      return Number(row?.count ?? 1);
    },
    async claimRateToken(bucket, windowStart, max) {
      const row = await one(
        `INSERT INTO intake_rate (bucket, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT(bucket) DO UPDATE SET count = count + 1
         WHERE count < ?
         RETURNING count`,
        bucket,
        windowStart,
        max,
      );
      if (Math.random() < 0.05) {
        await run("DELETE FROM intake_rate WHERE window_start < ?", windowStart - 48 * 60 * 60 * 1000).catch(() => {});
      }
      if (!row) return { allowed: false, count: Number(max) };
      const count = Number(row.count);
      return { allowed: count <= Number(max), count };
    },
    async releaseRateToken(bucket) {
      await run(
        `UPDATE intake_rate
            SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END
          WHERE bucket = ?`,
        bucket,
      );
    },
    async readRateToken(bucket) {
      const row = await one(
        "SELECT count FROM intake_rate WHERE bucket = ?",
        bucket,
      );
      return Number(row?.count ?? 0);
    },

    async ping() {
      await db.prepare("SELECT 1").first();
      return true;
    },
  };
}
