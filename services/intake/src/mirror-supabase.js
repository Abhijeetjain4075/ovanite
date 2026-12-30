/**
 * Supabase mirror for the intake service.
 *
 * The Worker's durable write path is D1 + R2: a submission is stored there in
 * one transaction and the visitor is only told "received" once that committed.
 * This module adds a second, off-host copy in Supabase — rows through PostgREST,
 * attachment bytes through Storage — so the records are queryable with SQL and
 * survive losing the hosting account.
 *
 * It is deliberately a *mirror*, not the write path. Supabase's free plan pauses
 * a project after a week without traffic and caps storage at 1 GB; making that
 * the only store would turn a pause or a full bucket into lost submissions. A
 * mirror can be behind, and a replay is idempotent, so every write here is an
 * upsert keyed by the record id.
 *
 * Security properties:
 *   - the service role key is read from the environment and never logged, never
 *     put in a URL, and never returned by a route;
 *   - Supabase is reached with `apikey` + `authorization`, never with a signed
 *     URL, so no object is publicly readable;
 *   - error messages carry a status code only — never a response body, which can
 *     quote the row PostgREST refused;
 *   - the mirror has no read route: an operator reads Supabase in its dashboard
 *     or through the export script, not through this service.
 */

export const DEFAULT_BUCKET = "intake-attachments";
/** 800 MiB of the free plan's 1 GB, leaving headroom for Postgres and overhead. */
export const DEFAULT_QUOTA_BYTES = 800 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;

export class SupabaseError extends Error {
  constructor(message, { status = 0, retryable = false, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SupabaseError";
    this.status = status;
    this.retryable = retryable;
  }
}

function assertConfig(url, serviceKey) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new SupabaseError("SUPABASE_URL is not a URL");
  }
  if (parsed.protocol !== "https:") {
    throw new SupabaseError("SUPABASE_URL must be an https origin");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SupabaseError("SUPABASE_URL must not include credentials, query, or hash");
  }
  if (typeof serviceKey !== "string" || serviceKey.trim().length < 20) {
    throw new SupabaseError("SUPABASE_SERVICE_ROLE_KEY is missing");
  }
  return parsed.origin;
}

/** Rows are snake_case because that is what PostgREST and SQL expect. */
export function toRecordRow(record) {
  const row = {
    id: record.id,
    kind: record.kind,
    name: record.name,
    email: record.email,
    message: record.message ?? null,
    note: record.note ?? null,
    project: record.project ?? null,
    stack: record.stack ?? null,
    repository: record.repository ?? null,
    status: record.status ?? null,
    created_at: record.createdAt,
    source_origin: record.sourceOrigin ?? null,
    review_status: record.reviewStatus ?? "pending",
    reviewed_at: record.reviewedAt ?? null,
    // `ip_hash` is intentionally absent: the mirror does not need the address
    // digest, so the second copy holds strictly less data than the first.
  };
  // Omit null values so `--sync` never overwrites an existing non-null
  // `dedupe_hash` or `request_id` on upsert conflict.
  if (record.dedupeHash !== null && record.dedupeHash !== undefined) {
    row.dedupe_hash = record.dedupeHash;
  }
  if (record.requestId !== null && record.requestId !== undefined) {
    row.request_id = record.requestId;
  }
  return row;
}

export function toFileRow(row) {
  return {
    id: row.id,
    submission_id: row.submissionId,
    object_key: row.objectKey,
    name: row.name,
    size: row.size,
    content_type: row.contentType,
    digest: row.digest,
    created_at: row.createdAt,
    review_status: row.reviewStatus ?? "pending",
    reviewed_at: row.reviewedAt ?? null,
  };
}

/**
 * Thin PostgREST + Storage client. Every method either resolves with the parsed
 * result or throws a `SupabaseError`.
 */
export function createSupabaseClient({
  url,
  serviceKey,
  bucket = DEFAULT_BUCKET,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const origin = assertConfig(url, serviceKey);
  const key = serviceKey.trim();

  function timeoutSignal() {
    if (typeof AbortSignal?.timeout === "function") {
      return AbortSignal.timeout(timeoutMs);
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), timeoutMs).unref?.();
    return controller.signal;
  }

  async function request(
    path,
    { method = "GET", json, bytes, headers = {}, accept = [200, 201, 204] } = {},
  ) {
    const requestHeaders = {
      apikey: key,
      authorization: `Bearer ${key}`,
      ...headers,
    };
    let body;
    if (json !== undefined) {
      requestHeaders["content-type"] = "application/json";
      body = JSON.stringify(json);
    } else if (bytes !== undefined) {
      body = bytes;
    }

    let response;
    try {
      response = await fetcher(`${origin}${path}`, {
        method,
        headers: requestHeaders,
        body,
        cache: "no-store",
        redirect: "error",
        signal: timeoutSignal(),
      });
    } catch (error) {
      // Network failure, DNS failure or our own deadline. The caller decides
      // whether to retry; nothing about the destination is echoed.
      throw new SupabaseError("supabase request failed", {
        status: 0,
        retryable: true,
        cause: error,
      });
    }

    if (!accept.includes(response.status)) {
      // Drain so the connection can be reused, then throw without the body:
      // a PostgREST error body quotes the statement that failed.
      try {
        await response.arrayBuffer();
      } catch {
        // The status is the whole message.
      }
      throw new SupabaseError(`supabase responded ${response.status}`, {
        status: response.status,
        retryable: response.status === 429 || response.status >= 500,
      });
    }
    return response;
  }

  async function upsert(table, rows, conflictColumn) {
    if (rows.length === 0) return;
    await request(`/rest/v1/${table}?on_conflict=${conflictColumn}`, {
      method: "POST",
      json: rows,
      headers: { prefer: "resolution=merge-duplicates,return=minimal" },
    });
  }

  function objectPath(objectKey) {
    const raw = String(objectKey ?? "");
    if (!raw || raw.length > 512 || raw.startsWith("/") || raw.includes("\\")) {
      throw new Error("Invalid mirror object key.");
    }
    const rawSegments = raw.split("/");
    if (rawSegments.length < 2) {
      throw new Error("Invalid mirror object key layout.");
    }
    const segments = rawSegments.map((segment) => {
      if (!segment || segment === "." || segment === ".." || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) {
        throw new Error("Invalid mirror object key segment.");
      }
      return encodeURIComponent(segment);
    });
    return `/storage/v1/object/${encodeURIComponent(bucket)}/${segments.join("/")}`;
  }

  async function countRows(table) {
    const response = await request(`/rest/v1/${table}?select=id`, {
      method: "HEAD",
      headers: { prefer: "count=exact", range: "0-0", "range-unit": "items" },
      accept: [200, 206, 416],
    });
    const contentRange = response.headers.get("content-range") ?? "";
    const total = Number(contentRange.split("/")[1]);
    return Number.isFinite(total) ? total : null;
  }

  return {
    origin,
    bucket,

    upsertRecords(rows) {
      return upsert("intake", rows, "id");
    },

    upsertFiles(rows) {
      return upsert("intake_file", rows, "id");
    },

    async     deleteSubmission(id) {
      // Attachment rows cascade from the record, so one delete is enough; the
      // objects are removed first by the caller.
      await request(`/rest/v1/intake?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { prefer: "return=minimal" },
      });
    },

    /** Copies one review decision to the off-host row. */
    async updateRecordReview(id, reviewStatus, reviewedAt) {
      await request(`/rest/v1/intake?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        json: { review_status: reviewStatus, reviewed_at: reviewedAt },
        headers: { prefer: "return=minimal" },
        accept: [200, 204],
      });
    },

    async updateFileReview(id, reviewStatus, reviewedAt) {
      await request(`/rest/v1/intake_file?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        json: { review_status: reviewStatus, reviewed_at: reviewedAt },
        headers: { prefer: "return=minimal" },
        accept: [200, 204],
      });
    },

    async uploadObject(objectKey, bytes, contentType) {
      await request(objectPath(objectKey), {
        method: "POST",
        bytes,
        headers: {
          "content-type": contentType || "application/octet-stream",
          "x-upsert": "true",
          "cache-control": "max-age=0, no-store",
        },
      });
    },

    async downloadObject(objectKey) {
      const response = await request(objectPath(objectKey), {
        accept: [200, 404],
      });
      return response.status === 404 ? null : response;
    },

    async deleteObject(objectKey) {
      await request(objectPath(objectKey), {
        method: "DELETE",
        accept: [200, 204, 404],
      });
    },

    async usage() {
      const response = await request("/rest/v1/rpc/intake_usage", {
        method: "POST",
        json: {},
      });
      const data = await response.json().catch(() => null);
      const objects = Number(data?.objects);
      const bytes = Number(data?.bytes);
      if (!data || typeof data !== "object" || !Number.isFinite(objects) || objects < 0 || !Number.isFinite(bytes) || bytes < 0) {
        throw new Error("mirror_usage_invalid");
      }
      return { objects, bytes };
    },

    countRecords() {
      return countRows("intake");
    },

    countFiles() {
      return countRows("intake_file");
    },

    async ping() {
      await request("/rest/v1/intake?select=id&limit=1", { accept: [200, 206] });
      return true;
    },
  };
}

/**
 * The mirror the Worker and the sync script share.
 *
 * `store` never throws because of quota: an object that would cross the free
 * plan's ceiling is reported as skipped instead of failing a submission that is
 * already durable in R2. A skipped object is still in R2 and `--sync` retries it
 * once space is freed.
 */
export function createSupabaseMirror({
  url,
  serviceKey,
  bucket = DEFAULT_BUCKET,
  quotaBytes = DEFAULT_QUOTA_BYTES,
  fetcher,
  timeoutMs,
  log = () => {},
} = {}) {
  const client = createSupabaseClient({
    url,
    serviceKey,
    bucket,
    fetcher,
    timeoutMs,
  });
  const limit = Number.isFinite(quotaBytes) && quotaBytes > 0 ? quotaBytes : DEFAULT_QUOTA_BYTES;

  return {
    bucket: client.bucket,
    quotaBytes: limit,

    /**
     * Copies one submission: the record row first (so attachment rows have a
     * parent), then its attachment rows, then the bytes.
     */
    async store({ record, files = [], objects = [] }) {
      await client.upsertRecords([toRecordRow(record)]);

      // Fail closed on quota check errors so unknown usage never bypasses quotaBytes.
      let used = null;
      const skipped = [];
      const uploadedKeys = new Set();
      let uploaded = 0;
      let bytes = 0;
      if (objects.length > 0) {
        try {
          const reported = (await client.usage()).bytes;
          used = Number.isFinite(reported) && reported >= 0 ? reported : null;
        } catch {
          used = null;
        }
        try {
          for (const object of objects) {
            if (used === null || used + object.bytes.length > limit) {
              skipped.push(object.key);
              continue;
            }
            await client.uploadObject(
              object.key,
              object.bytes,
              object.contentType,
            );
            uploaded += 1;
            bytes += object.bytes.length;
            uploadedKeys.add(object.key);
            used += object.bytes.length;
            log({
              event: "intake_mirror_object_stored",
              key: object.key,
              bytes: object.bytes.length,
            });
          }
          const filesToRecord = files.filter((file) =>
            uploadedKeys.has(file.objectKey ?? file.object_key ?? file.key),
          );
          if (filesToRecord.length > 0) {
            await client.upsertFiles(filesToRecord.map(toFileRow));
          }
        } catch (error) {
          for (const key of uploadedKeys) {
            await client.deleteObject(key).catch(() => {});
          }
          throw error;
        }
      } else if (files.length > 0) {
        await client.upsertFiles(files.map(toFileRow));
      }
      return { uploaded, bytes, skipped };
    },

    /** Erasure: objects first, then the record (its file rows cascade). */
    async remove(id, objectKeys = []) {
      for (const objectKey of objectKeys) {
        await client.deleteObject(objectKey);
      }
      await client.deleteSubmission(id);
    },

    /**
     * Mirrors one owner decision. The D1 write already succeeded; a mirror
     * failure is logged by the caller and `--sync` repairs the row.
     */
    async updateReview({ submissionId, fileId = null, reviewStatus, reviewedAt }) {
      if (fileId) {
        await client.updateFileReview(fileId, reviewStatus, reviewedAt);
      } else {
        await client.updateRecordReview(submissionId, reviewStatus, reviewedAt);
      }
    },

    getObject(objectKey) {
      return client.downloadObject(objectKey);
    },

    async status() {
      const [records, files, usage] = await Promise.all([
        client.countRecords(),
        client.countFiles(),
        client.usage(),
      ]);
      return {
        reachable: true,
        records,
        files,
        objects: usage.objects,
        bytes: usage.bytes,
        quotaBytes: limit,
      };
    },

    ping() {
      return client.ping();
    },
  };
}

/**
 * Builds the mirror from the deployment environment, or `null` when Supabase is
 * not configured. A half-configured pair is a misconfiguration: it is reported
 * as such rather than silently degrading to "no mirror".
 */
export function mirrorFromEnv(env, { log = () => {} } = {}) {
  const rawUrl = String(env.SUPABASE_URL ?? "").trim();
  const rawKey = String(env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const switchValue = String(env.SUPABASE_MIRROR ?? "").trim().toLowerCase();

  if (switchValue === "off" || switchValue === "false" || switchValue === "0") {
    return null;
  }
  if (!rawUrl && !rawKey) return null;
  if (!rawUrl || !rawKey) {
    log({
      level: "error",
      event: "intake_mirror_config_incomplete",
      missing: !rawUrl ? "SUPABASE_URL" : "SUPABASE_SERVICE_ROLE_KEY",
    });
    return null;
  }

  const quota = Number(env.SUPABASE_MIRROR_QUOTA_BYTES);
  return createSupabaseMirror({
    url: rawUrl,
    serviceKey: rawKey,
    bucket: String(env.SUPABASE_BUCKET ?? "").trim() || DEFAULT_BUCKET,
    quotaBytes: Number.isFinite(quota) && quota > 0 ? quota : DEFAULT_QUOTA_BYTES,
    log,
  });
}
