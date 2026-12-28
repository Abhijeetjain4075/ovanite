/**
 * D1 implementation of the intake store contract.
 *
 * Every statement is parameterized; no SQL is assembled from request data. The
 * duplicate path relies on the unique index rather than a read-then-write
 * check, so two simultaneous identical submissions can never both be stored.
 */

const INSERT_SUBMISSION = `INSERT INTO intake
   (id, kind, name, email, message, note, project, stack, repository,
    status, dedupe_hash, created_at, source_origin, ip_hash, request_id)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_FILE = `INSERT INTO intake_file
   (id, submission_id, object_key, name, size, content_type, digest, created_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

function submissionStatement(db, record) {
  return db.prepare(INSERT_SUBMISSION).bind(
    record.id,
    record.kind,
    record.name,
    record.email,
    record.message ?? null,
    record.note ?? null,
    record.project ?? null,
    record.stack ?? null,
    record.repository ?? null,
    record.status ?? null,
    record.dedupeHash,
    record.createdAt,
    record.sourceOrigin,
    record.ipHash,
    record.requestId ?? null,
  );
}

function fileStatement(db, row) {
  return db.prepare(INSERT_FILE).bind(
    row.id,
    row.submissionId,
    row.objectKey,
    row.name,
    row.size,
    row.contentType,
    row.digest,
    row.createdAt,
  );
}

function asDuplicateError(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/UNIQUE constraint failed/i.test(message)) {
    const duplicate = new Error("duplicate submission");
    duplicate.code = "DUPLICATE";
    return duplicate;
  }
  return null;
}

export function createD1Store(db) {
  return {
    async findByDedupe(kind, dedupeHash) {
      const row = await db
        .prepare("SELECT id FROM intake WHERE kind = ? AND dedupe_hash = ?")
        .bind(kind, dedupeHash)
        .first();
      return row?.id ?? null;
    },

    async insert(record) {
      try {
        await submissionStatement(db, record).run();
      } catch (error) {
        const duplicate = asDuplicateError(error);
        if (duplicate) throw duplicate;
        throw error;
      }
    },

    /**
     * The submission and its attachment rows land in one batch: D1 applies the
     * batch as a transaction, so a submission can never point at a file row that
     * was rolled back, and vice versa.
     */
    async insertWithFiles(record, files) {
      const statements = [
        submissionStatement(db, record),
        ...files.map((row) => fileStatement(db, row)),
      ];
      try {
        await db.batch(statements);
      } catch (error) {
        const duplicate = asDuplicateError(error);
        if (duplicate) throw duplicate;
        throw error;
      }
    },

    async insertFiles(files) {
      await db.batch(files.map((row) => fileStatement(db, row)));
    },

    async listFiles(submissionId) {
      const result = await db
        .prepare(
          `SELECT id, submission_id, object_key, name, size, content_type,
                  digest, created_at, review_status, reviewed_at
             FROM intake_file
            WHERE submission_id = ?
            ORDER BY created_at ASC`,
        )
        .bind(submissionId)
        .all();
      return (result.results ?? []).map((row) => ({
        id: row.id,
        submissionId: row.submission_id,
        objectKey: row.object_key,
        name: row.name,
        size: Number(row.size),
        contentType: row.content_type,
        digest: row.digest,
        createdAt: row.created_at,
        reviewStatus: row.review_status ?? "pending",
        reviewedAt: row.reviewed_at ?? null,
      }));
    },

    async findFile(fileId) {
      const row = await db
        .prepare(
          `SELECT id, submission_id, object_key, name, size, content_type,
                  digest, created_at, review_status, reviewed_at
             FROM intake_file
            WHERE id = ?`,
        )
        .bind(fileId)
        .first();
      if (!row) return null;
      return {
        id: row.id,
        submissionId: row.submission_id,
        objectKey: row.object_key,
        name: row.name,
        size: Number(row.size),
        contentType: row.content_type,
        digest: row.digest,
        createdAt: row.created_at,
        reviewStatus: row.review_status ?? "pending",
        reviewedAt: row.reviewed_at ?? null,
      };
    },

    /** One submission with its review state, or null. Never returns `ip_hash`. */
    async findSubmission(submissionId) {
      const row = await db
        .prepare(
          `SELECT id, kind, name, email, message, note, project, stack,
                  repository, status, created_at, source_origin,
                  review_status, reviewed_at
             FROM intake WHERE id = ?`,
        )
        .bind(submissionId)
        .first();
      if (!row) return null;
      return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        email: row.email,
        message: row.message,
        note: row.note,
        project: row.project,
        stack: row.stack,
        repository: row.repository,
        status: row.status,
        createdAt: row.created_at,
        sourceOrigin: row.source_origin,
        reviewStatus: row.review_status ?? "pending",
        reviewedAt: row.reviewed_at ?? null,
      };
    },

    async updateSubmissionReview(submissionId, reviewStatus, reviewedAt) {
      const result = await db
        .prepare(
          "UPDATE intake SET review_status = ?, reviewed_at = ? WHERE id = ?",
        )
        .bind(reviewStatus, reviewedAt, submissionId)
        .run();
      return Number(result?.meta?.changes ?? 0) > 0;
    },

    async updateFileReview(fileId, reviewStatus, reviewedAt) {
      const result = await db
        .prepare(
          "UPDATE intake_file SET review_status = ?, reviewed_at = ? WHERE id = ?",
        )
        .bind(reviewStatus, reviewedAt, fileId)
        .run();
      if (Number(result?.meta?.changes ?? 0) === 0) return null;
      return this.findFile(fileId);
    },

    async reviewSubmission(submissionId, reviewStatus, reviewedAt, auditEntry) {
      const results = await db.batch([
        db
          .prepare(
            "UPDATE intake SET review_status = ?, reviewed_at = ? WHERE id = ?",
          )
          .bind(reviewStatus, reviewedAt, submissionId),
        db
          .prepare(
            `INSERT INTO intake_review_audit
               (id, submission_id, file_id, decision, actor_email, created_at)
             SELECT ?, ?, NULL, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM intake WHERE id = ?)`,
          )
          .bind(
            auditEntry.id,
            submissionId,
            auditEntry.decision,
            auditEntry.actorEmail,
            auditEntry.createdAt,
            submissionId,
          ),
      ]);
      return Number(results?.[0]?.meta?.changes ?? 0) > 0;
    },

    async reviewFile(fileId, reviewStatus, reviewedAt, auditEntry) {
      const results = await db.batch([
        db
          .prepare(
            "UPDATE intake_file SET review_status = ?, reviewed_at = ? WHERE id = ?",
          )
          .bind(reviewStatus, reviewedAt, fileId),
        db
          .prepare(
            `INSERT INTO intake_review_audit
               (id, submission_id, file_id, decision, actor_email, created_at)
             SELECT ?, ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM intake_file WHERE id = ?)`,
          )
          .bind(
            auditEntry.id,
            auditEntry.submissionId,
            fileId,
            auditEntry.decision,
            auditEntry.actorEmail,
            auditEntry.createdAt,
            fileId,
          ),
      ]);
      if (Number(results?.[0]?.meta?.changes ?? 0) === 0) return null;
      return this.findFile(fileId);
    },

    async insertReviewAudit(entry) {
      await db
        .prepare(
          `INSERT INTO intake_review_audit
             (id, submission_id, file_id, decision, actor_email, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          entry.id,
          entry.submissionId,
          entry.fileId ?? null,
          entry.decision,
          entry.actorEmail,
          entry.createdAt,
        )
        .run();
    },

    async createAdminSession(idHash, email, createdAt, expiresAt, role = "owner") {
      await db
        .prepare(
          `INSERT INTO intake_admin_session
             (id_hash, email, role, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(idHash, email, role, createdAt, expiresAt)
        .run();
    },

    async findAdminSession(idHash) {
      const row = await db
        .prepare(
          `SELECT id_hash, email, role, created_at, expires_at
             FROM intake_admin_session WHERE id_hash = ?`,
        )
        .bind(idHash)
        .first();
      if (!row) return null;
      return {
        idHash: row.id_hash,
        email: row.email,
        role: row.role ?? null,
        createdAt: row.created_at,
        expiresAt: Number(row.expires_at),
      };
    },

    async deleteAdminSessionsByEmail(email) {
      const result = await db
        .prepare("DELETE FROM intake_admin_session WHERE email = ?")
        .bind(email)
        .run();
      return Number(result?.meta?.changes ?? 0);
    },

    async deleteAdminSession(idHash) {
      const result = await db
        .prepare("DELETE FROM intake_admin_session WHERE id_hash = ?")
        .bind(idHash)
        .run();
      return Number(result?.meta?.changes ?? 0) > 0;
    },

    async deleteExpiredAdminSessions(now) {
      await db
        .prepare("DELETE FROM intake_admin_session WHERE expires_at <= ?")
        .bind(now)
        .run();
    },

    async getAdminState(key) {
      const row = await db
        .prepare("SELECT value FROM intake_admin_state WHERE key = ?")
        .bind(key)
        .first();
      return row?.value ?? null;
    },

    async setAdminState(key, value) {
      await db
        .prepare(
          `INSERT INTO intake_admin_state (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .bind(key, value)
        .run();
    },

    /**
     * Atomically records a TOTP step only when it is newer than the stored one.
     * A single SQLite upsert makes two concurrent logins with the same code
     * race safely: exactly one sees a change, the other gets false.
     */
    async claimAdminCounter(key, counter) {
      const result = await db
        .prepare(
          `INSERT INTO intake_admin_state (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value
           WHERE CAST(intake_admin_state.value AS INTEGER) < CAST(excluded.value AS INTEGER)`,
        )
        .bind(key, String(counter))
        .run();
      return Number(result?.meta?.changes ?? 0) > 0;
    },

    async pruneRateTokens(beforeWindowStart) {
      const cutoff = Math.trunc(Number(beforeWindowStart));
      if (!Number.isFinite(cutoff) || cutoff <= 0) return;
      try {
        await db
          .prepare("DELETE FROM intake_rate WHERE window_start < ?")
          .bind(cutoff)
          .run();
      } catch {
        // Best-effort cleanup; never fail a live request.
      }
    },

    async takeRateToken(bucket, windowStart) {
      const row = await db
        .prepare(
          `INSERT INTO intake_rate (bucket, window_start, count)
           VALUES (?, ?, 1)
           ON CONFLICT(bucket) DO UPDATE SET count = count + 1
           RETURNING count`,
        )
        .bind(bucket, windowStart)
        .first();
      if (Math.random() < 0.02) {
        await this.pruneRateTokens(Number(windowStart) - 48 * 60 * 60 * 1000);
      }
      return Number(row?.count ?? 1);
    },

    /**
     * Removes a submission and its file rows in one batch, so neither can
     * outlive the other. Returns false when the record did not exist.
     */
    async deleteSubmission(submissionId) {
      const results = await db.batch([
        db
          .prepare("DELETE FROM intake_file WHERE submission_id = ?")
          .bind(submissionId),
        db.prepare("DELETE FROM intake WHERE id = ?").bind(submissionId),
      ]);
      return Number(results?.[1]?.meta?.changes ?? 0) > 0;
    },

    /**
     * Atomically reserves one slot in a fixed window. Returns `{ allowed,
     * count }`; when the window is full no row is updated and `allowed` is
     * false. Concurrent callers cannot pass the limit.
     */
    async claimRateToken(bucket, windowStart, max) {
      const row = await db
        .prepare(
          `INSERT INTO intake_rate (bucket, window_start, count)
           VALUES (?, ?, 1)
           ON CONFLICT(bucket) DO UPDATE SET count = count + 1
           WHERE count < ?
           RETURNING count`,
        )
        .bind(bucket, windowStart, max)
        .first();
      if (Math.random() < 0.02) {
        await this.pruneRateTokens(Number(windowStart) - 48 * 60 * 60 * 1000);
      }
      if (!row) return { allowed: false, count: Number(max) };
      const count = Number(row.count);
      return { allowed: count <= Number(max), count };
    },

    /** Returns a reserved slot after a successful check; never goes below 0. */
    async releaseRateToken(bucket) {
      await db
        .prepare(
          `UPDATE intake_rate
              SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END
            WHERE bucket = ?`,
        )
        .bind(bucket)
        .run();
    },

    /** Reads a counter without consuming it, so a lockout can be checked first. */
    async readRateToken(bucket) {
      const row = await db
        .prepare("SELECT count FROM intake_rate WHERE bucket = ?")
        .bind(bucket)
        .first();
      return Number(row?.count ?? 0);
    },

    async list(limit, offset = 0) {
      const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50)));
      const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
      const result = await db
        .prepare(
          `SELECT id, kind, name, email, message, note, project, stack,
                  repository, status, created_at, source_origin,
                  review_status, reviewed_at
           FROM intake ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        )
        .bind(safeLimit, safeOffset)
        .all();
      return result.results ?? [];
    },

    /** Total stored submissions. Used by the operator status view. */
    async count() {
      const row = await db
        .prepare("SELECT COUNT(*) AS total FROM intake")
        .first();
      return Number(row?.total ?? 0);
    },

    async countFiles() {
      const row = await db
        .prepare("SELECT COUNT(*) AS total FROM intake_file")
        .first();
      return Number(row?.total ?? 0);
    },

    async ping() {
      await db.prepare("SELECT 1").first();
      return true;
    },
  };
}
