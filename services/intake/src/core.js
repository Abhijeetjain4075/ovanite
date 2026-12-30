/**
 * Ovanite intake API — request handling.
 *
 * One endpoint serves every public intake surface on the site (contact,
 * waitlist, participant submission). It is deliberately transport-agnostic: the
 * Worker entrypoint supplies a store, an object bucket, a clock and an origin
 * allowlist, so the whole contract — validation, attachments, rate limiting,
 * duplicate detection, error shapes — is testable without a database or a
 * network.
 *
 * Guarantees:
 *   - nothing from the request is echoed back except field names;
 *   - unexpected failures return a generic `unavailable` error, never a stack,
 *     SQL fragment, host name or provider detail;
 *   - a visitor gets `received` only after the record and its attachments are
 *     durably stored;
 *   - attachments are stored under generated keys, never unpacked and never
 *     reachable without the operator token.
 */
import {
  actualContentLength,
  mediaTypeOf,
  parseBoundedFormData,
  readBoundedBytes,
  readBoundedJson,
  utf8ByteLength,
} from "./body.js";
import {
  MAX_FILES,
  MAX_TOTAL_BYTES,
  MULTIPART_OVERHEAD_BYTES,
  contentTypeFor,
  extensionOf,
  inspectAttachment,
  objectKeyFor,
  sanitizeFileName,
  validateAttachment,
} from "./files.js";
import {
  clientAddressFrom,
  recordRateFailure,
  releaseRateSlot,
  reserveRateSlot,
  retryAfterSeconds,
} from "./rate-limit.js";

export const INTAKE_KINDS = ["contact", "waitlist", "participant"];

const MAX_BODY_BYTES = 16 * 1024;
const MAX_MULTIPART_BYTES = MAX_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_HOME_FIELD = "website";

const LIMITS = {
  name: 120,
  email: 254,
  message: 4000,
  note: 500,
  project: 120,
  stack: 300,
  repository: 500,
  status: 60,
};

const REQUIRED = {
  contact: ["name", "email", "message"],
  waitlist: ["name", "email"],
  participant: ["name", "email", "project", "message"],
};

const MESSAGES = {
  name: "Please enter your name.",
  email: "Please enter a valid email address.",
  message: "Please provide at least 10 characters of detail.",
  note: "Please keep this note shorter.",
  project: "Please name the project.",
  stack: "Please keep the stack description shorter.",
  repository: "Please provide an HTTPS link.",
  status: "Please keep the status shorter.",
};

const INGRESS_LIMIT = { bucket: "ingress", windowMs: 60 * 60 * 1000, max: 30 };

const RATE_LIMITS = [
  { bucket: "hour", windowMs: 60 * 60 * 1000, max: 5 },
  { bucket: "day", windowMs: 24 * 60 * 60 * 1000, max: 20 },
];

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // No response from this service is a document, a frame or a shared
      // resource: it is JSON read by one caller and nothing else.
      "cross-origin-resource-policy": "same-origin",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      ...extraHeaders,
    },
  });
}

async function sha256Hex(value) {
  const input =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isHttpsUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * Returns `{ fields, values }` — `fields` maps an invalid field to a visitor
 * message, `values` holds the normalized record when validation passes.
 */
export function validateSubmission(kind, body) {
  const fields = {};
  if (!INTAKE_KINDS.includes(kind)) {
    return { fields: { kind: "Unknown submission type." }, values: null };
  }

  const values = {};
  for (const [field, limit] of Object.entries(LIMITS)) {
    const value = cleanString(body[field]);
    if (value.length > limit) {
      fields[field] = MESSAGES[field] ?? "This field is too long.";
      continue;
    }
    if (value) values[field] = value;
  }

  for (const field of REQUIRED[kind]) {
    if (!values[field]) fields[field] = MESSAGES[field] ?? "Required.";
  }

  if (values.name && values.name.length < 2) {
    fields.name = "Name must be at least 2 characters.";
  }
  if (values.email && !EMAIL_PATTERN.test(values.email)) {
    fields.email = MESSAGES.email;
  }
  if (values.message && values.message.length < 10) {
    fields.message = MESSAGES.message;
  }
  if (values.repository && !isHttpsUrl(values.repository)) {
    fields.repository = MESSAGES.repository;
  }

  if (Object.keys(fields).length > 0) return { fields, values: null };
  return { fields, values };
}

function dedupeMaterial(kind, values, attachmentDigests) {
  return JSON.stringify([
    kind,
    values.email.toLowerCase(),
    values.name,
    values.message ?? "",
    values.project ?? "",
    attachmentDigests,
  ]);
}

async function applyRateLimit(store, fingerprint, now) {
  for (const rule of RATE_LIMITS) {
    const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
    const bucket = `${fingerprint}:${rule.bucket}:${windowStart}`;
    const count = await store.takeRateToken(bucket, windowStart);
    if (count > rule.max) {
      return retryAfterSeconds(windowStart, rule.windowMs, now);
    }
  }
  return null;
}

async function applyIngressRateLimit(store, fingerprint, now) {
  if (typeof store?.takeRateToken !== "function") return null;
  const windowStart = Math.floor(now / INGRESS_LIMIT.windowMs) * INGRESS_LIMIT.windowMs;
  const bucket = `${fingerprint}:${INGRESS_LIMIT.bucket}:${windowStart}`;
  const count = await store.takeRateToken(bucket, windowStart);
  if (count > INGRESS_LIMIT.max) {
    return retryAfterSeconds(windowStart, INGRESS_LIMIT.windowMs, now);
  }
  return null;
}

function isMultipart(contentType) {
  return mediaTypeOf(contentType) === "multipart/form-data";
}

/**
 * Reads the submission envelope. JSON keeps the original single-part contract;
 * a multipart request carries the same JSON in a `payload` field plus zero or
 * more `files` parts.
 */
async function readSubmission(request, contentType) {
  if (isMultipart(contentType)) {
    // The body is read through a byte cap, not `request.formData()` directly,
    // so a missing or understated Content-Length cannot buffer an unbounded
    // body in memory.
    const bounded = await readBoundedBytes(request, MAX_MULTIPART_BYTES);
    if (!bounded.ok) {
      return {
        errorResponse:
          bounded.reason === "too_large"
            ? json(413, { ok: false, error: "payload_too_large" })
            : json(400, { ok: false, error: "invalid_payload" }),
      };
    }
    // Release the raw request buffer immediately after parsing so we do not
    // retain 25.5 MiB while hashing and reading individual File entries.
    let rawBytes = bounded.bytes;
    bounded.bytes = null;
    const form = await parseBoundedFormData(rawBytes, contentType);
    rawBytes = null;
    if (!form) {
      return { errorResponse: json(400, { ok: false, error: "invalid_payload" }) };
    }
    const payloads = form.getAll("payload");
    if (payloads.length !== 1 || typeof payloads[0] !== "string" || utf8ByteLength(payloads[0]) > MAX_BODY_BYTES) {
      return { errorResponse: json(400, { ok: false, error: "invalid_payload" }) };
    }
    let body;
    try {
      body = JSON.parse(payloads[0]);
    } catch {
      return { errorResponse: json(400, { ok: false, error: "invalid_json" }) };
    }
    const rawFiles = form.getAll("files");
    if (rawFiles.some((entry) => typeof entry !== "object" || entry === null || typeof entry.arrayBuffer !== "function")) {
      return { errorResponse: json(400, { ok: false, error: "invalid_payload" }) };
    }
    return { body, files: rawFiles };
  }

  if (mediaTypeOf(contentType) !== "application/json") {
    return { errorResponse: json(415, { ok: false, error: "unsupported_media_type" }) };
  }
  const bounded = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!bounded.ok) {
    return {
      errorResponse:
        bounded.reason === "too_large"
          ? json(413, { ok: false, error: "payload_too_large" })
          : json(400, { ok: false, error: "invalid_json" }),
    };
  }
  return { body: bounded.value, files: [] };
}

/**
 * Validates every attached file and turns it into an upload candidate.
 * Returns `{ problem, fieldError }` on rejection.
 */
export async function prepareAttachments(files) {
  if (files.length > MAX_FILES) {
    return { fieldError: `Attach at most ${MAX_FILES} files.` };
  }

  let total = 0;
  const prepared = [];
  for (const entry of files) {
    const name = sanitizeFileName(entry.name);
    const size = typeof entry.size === "number" ? entry.size : 0;
    total += size;

    const declaredProblem = validateAttachment(name, size);
    if (declaredProblem) return { fieldError: declaredProblem };

    let bytes;
    try {
      bytes = new Uint8Array(await entry.arrayBuffer());
    } catch {
      return { fieldError: "That file could not be read." };
    }
    if (bytes.length !== size) {
      return { fieldError: "That file could not be read completely. Please try again." };
    }
    const byteProblem = inspectAttachment(name, bytes);
    if (byteProblem) return { fieldError: byteProblem };

    const extension = extensionOf(name);
    prepared.push({
      name,
      size: bytes.length,
      extension,
      contentType: contentTypeFor(extension),
      bytes,
      digest: await sha256Hex(bytes),
    });
  }

  if (total > MAX_TOTAL_BYTES) {
    return { fieldError: "Attachments must total 25 MB or less." };
  }
  return { prepared };
}

/**
 * Copies one stored submission to the off-host mirror.
 *
 * Fire-and-forget when the runtime offers `waitUntil` (the visitor must not wait
 * for a second database round trip), awaited otherwise. Re-checks local
 * existence before and after `mirror.store` so a concurrent erasure cannot be
 * resurrected by a trailing background upload.
 */
async function mirrorSubmission(deps, payload) {
  if (!deps.mirror) return;

  const submissionId = payload.record.id;
  const stillPresent = async () => {
    if (typeof deps.store?.findSubmission !== "function") return true;
    return Boolean(await deps.store.findSubmission(submissionId));
  };

  const run = async () => {
    let attemptedStore = false;
    try {
      if (!(await stillPresent())) return;
      attemptedStore = true;
      const result = await deps.mirror.store(payload);
      if (Array.isArray(result?.skipped) && result.skipped.length > 0) {
        console.error(
          JSON.stringify({
            level: "warn",
            event: "intake_mirror_quota_reached",
            requestId: deps.requestId ?? null,
            skipped: result.skipped.length,
            mirroredBytes: result.bytes,
          }),
        );
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "warn",
          event: "intake_mirror_failed",
          requestId: deps.requestId ?? null,
          status: typeof error?.status === "number" ? error.status : null,
          message: error instanceof Error ? error.message : "unknown",
        }),
      );
    } finally {
      if (attemptedStore && typeof deps.mirror.remove === "function") {
        let present = true;
        try {
          present = await stillPresent();
        } catch {
          present = true;
        }
        if (!present) {
          try {
            await deps.mirror.remove(
              submissionId,
              payload.objects.map((object) => object.key),
            );
            console.log(
              JSON.stringify({
                level: "info",
                event: "intake_mirror_erasure_reconciled",
                requestId: deps.requestId ?? null,
                reference: submissionId,
              }),
            );
          } catch (cleanupError) {
            console.error(
              JSON.stringify({
                level: "error",
                event: "intake_mirror_erase_failed",
                requestId: deps.requestId ?? null,
                reference: submissionId,
                status: typeof cleanupError?.status === "number" ? cleanupError.status : null,
              }),
            );
          }
        }
      }
    }
  };

  if (typeof deps.waitUntil === "function") {
    deps.waitUntil(run());
  } else {
    await run();
  }
}

/**
 * POST /api/intake
 */
export async function handleSubmission(request, deps) {
  const { store, allowedOrigins, now, rateSalt, requestId } = deps;
  const attachments = deps.attachments ?? null;

  if (request.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" }, { allow: "POST, OPTIONS" });
  }

  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }

  // Coarse rate limit before buffering up to 25.5 MiB so repeated abusive
  // uploads cannot exhaust Worker memory without consuming rate tokens.
  const clientAddress = clientAddressFrom(request, {
    trustCfConnectingIp: deps.trustCfConnectingIp === true,
    trustForwardedFor: deps.trustForwardedFor === true,
    forwardedHops: deps.forwardedHops,
  });
  const fingerprint = await sha256Hex(`${rateSalt}:${clientAddress}`);
  const ingressRetryAfter = await applyIngressRateLimit(store, fingerprint, now);
  if (ingressRetryAfter !== null) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      { "retry-after": String(ingressRetryAfter) },
    );
  }

  const contentType = request.headers.get("content-type") ?? "";
  const read = await readSubmission(request, contentType);
  if (read.errorResponse) return read.errorResponse;
  const { body, files } = read;

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json(400, { ok: false, error: "invalid_payload" });
  }

  // A hidden field only a script fills in. Accept and drop: telling a bot it
  // was detected just teaches it to adapt.
  if (cleanString(body[PHONE_HOME_FIELD]) !== "") {
    return json(201, { ok: true, status: "received" });
  }

  const kind = cleanString(body.kind);
  const { fields, values } = validateSubmission(kind, body);
  if (!values) {
    return json(400, { ok: false, error: "invalid", fields });
  }

  if (files.length > 0 && !attachments) {
    return json(503, { ok: false, error: "unavailable" });
  }

  const { prepared, fieldError } = await prepareAttachments(files);
  if (fieldError) {
    return json(400, { ok: false, error: "invalid", fields: { files: fieldError } });
  }

  const retryAfter = await applyRateLimit(store, fingerprint, now);
  if (retryAfter !== null) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      { "retry-after": String(retryAfter) },
    );
  }

  const digests = prepared.map((file) => file.digest);
  const dedupeHash = await sha256Hex(dedupeMaterial(kind, values, digests));
  const existing = await store.findByDedupe(kind, dedupeHash);
  if (existing) {
    // Do not return the existing reference UUID to an unauthenticated caller.
    return json(200, { ok: true, status: "duplicate" });
  }

  const id = crypto.randomUUID();
  const stored = [];
  const fileRows = [];
  const mirrorObjects = [];
  let record;

  try {
    for (const file of prepared) {
      const objectKey = objectKeyFor(file.extension, now);
      await attachments.put(objectKey, file.bytes, {
        contentType: file.contentType,
        originalName: file.name,
        submissionId: id,
      });
      stored.push(objectKey);
      mirrorObjects.push({
        key: objectKey,
        bytes: file.bytes,
        contentType: file.contentType,
      });
      fileRows.push({
        id: crypto.randomUUID(),
        submissionId: id,
        objectKey,
        name: file.name,
        size: file.size,
        contentType: file.contentType,
        digest: file.digest,
        createdAt: new Date(now).toISOString(),
      });
    }

    record = {
      id,
      kind,
      ...values,
      dedupeHash,
      createdAt: new Date(now).toISOString(),
      sourceOrigin: origin ?? null,
      ipHash: fingerprint,
      requestId,
    };

    if (fileRows.length > 0 && typeof store.insertWithFiles === "function") {
      await store.insertWithFiles(record, fileRows);
    } else {
      await store.insert(record);
      if (fileRows.length > 0) {
        if (typeof store.insertFiles !== "function") {
          throw new Error("store cannot record attachments");
        }
        await store.insertFiles(fileRows);
      }
    }
  } catch (error) {
    for (const objectKey of stored) {
      try {
        await attachments.delete(objectKey);
      } catch {
        // Best effort: the row was not written, so the object is unreachable.
      }
    }
    if (error && error.code === "DUPLICATE") {
      const raced = await store.findByDedupe(kind, dedupeHash);
      if (raced) {
        return json(200, { ok: true, status: "duplicate", reference: raced });
      }
    }
    console.error(
      JSON.stringify({
        level: "error",
        event: "intake_insert_failed",
        requestId,
        kind,
        attachments: fileRows.length,
        message: error instanceof Error ? error.message : "unknown",
      }),
    );
    return json(500, { ok: false, error: "unavailable" });
  }

  // The off-host copy is written after the submission is durable, so a mirror
  // that is paused (the free plan does that), slow or full can never turn a
  // stored submission into an error the visitor sees. A miss is logged and
  // `--sync` replays it; every mirror write is an upsert, so replay is safe.
  await mirrorSubmission(deps, {
    record,
    files: fileRows,
    objects: mirrorObjects,
  });

  // The response stays deliberately thin: a reference, plus the attachment
  // names when there are any. Nothing else from the request is echoed.
  return json(201, {
    ok: true,
    status: "received",
    reference: id,
    ...(fileRows.length > 0
      ? {
          attachments: fileRows.map((row) => ({
            name: row.name,
            size: row.size,
          })),
        }
      : {}),
  });
}

/**
 * Compares two secrets without leaking their content through timing.
 *
 * `a !== b` on strings returns as soon as a character differs, so a caller can
 * learn a prefix byte by byte from response times. Hashing both sides first and
 * combining every byte makes the work independent of where they differ.
 */
export async function constantTimeEqual(a, b) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(a))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(b))),
  ]);
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0;
}

/** Ten failed operator attempts per client per hour, then a cooling-off period. */
const AUTH_LIMITS = { windowMs: 60 * 60 * 1000, max: 10 };

async function clientFingerprint(request, salt, options = {}) {
  const address = clientAddressFrom(request, options);
  return sha256Hex(`${salt}:operator:${address}`);
}

/**
 * Operator authentication for the read, download and delete routes.
 *
 * The routes stay absent (`404`) when no token is configured, a missing or wrong
 * token is indistinguishable (`401`), and repeated failures from one client are
 * counted so a token cannot be guessed at line speed.
 */
async function authorizeOperator(request, deps) {
  const { store } = deps;
  const token = typeof deps.token === "string" ? deps.token.trim() : "";
  if (!token || token.length < 32) {
    return json(404, { ok: false, error: "not_found" });
  }

  const now = typeof deps.now === "number" ? deps.now : Date.now();
  const windowStart =
    Math.floor(now / AUTH_LIMITS.windowMs) * AUTH_LIMITS.windowMs;
  const fingerprint = await clientFingerprint(request, deps.rateSalt ?? "", {
    trustCfConnectingIp: deps.trustCfConnectingIp === true,
    trustForwardedFor: deps.trustForwardedFor === true,
    forwardedHops: deps.forwardedHops,
  });
  const bucket = `${fingerprint}:auth:${windowStart}`;

  const reservation = await reserveRateSlot(
    store,
    bucket,
    windowStart,
    AUTH_LIMITS.max,
  );
  if (!reservation.allowed) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      {
        "retry-after": String(
          retryAfterSeconds(windowStart, AUTH_LIMITS.windowMs, now),
        ),
      },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  const provided = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";

  if (!(await constantTimeEqual(provided, token))) {
    await recordRateFailure(store, bucket, windowStart, reservation);
    return json(401, { ok: false, error: "unauthorized" });
  }
  await releaseRateSlot(store, bucket, reservation);
  return null;
}

const REFERENCE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Status lookups are cheap but guessable in bulk: 30 per client per hour. */
const STATUS_LIMIT = { windowMs: 60 * 60 * 1000, max: 30 };

/**
 * POST /api/intake/status — the submitter's own review status.
 *
 * A submission is returned only when both the reference (a random UUID handed
 * out once at submission time) and the email on the record match. A wrong
 * email is indistinguishable from an unknown reference, the comparison is
 * constant-time, and lookups are rate limited. No attachment id, object key or
 * download link is ever returned: the user sees decisions, not storage.
 */
export async function handleSubmissionStatus(request, deps) {
  const { store, allowedOrigins } = deps;
  if (request.method !== "POST") {
    return json(
      405,
      { ok: false, error: "method_not_allowed" },
      { allow: "POST, OPTIONS" },
    );
  }
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }
  if (mediaTypeOf(request.headers.get("content-type") ?? "") !== "application/json") {
    return json(415, { ok: false, error: "unsupported_media_type" });
  }

  const now = typeof deps.now === "number" ? deps.now : Date.now();
  const fingerprint = await clientFingerprint(request, deps.rateSalt ?? "", {
    trustCfConnectingIp: deps.trustCfConnectingIp === true,
    trustForwardedFor: deps.trustForwardedFor === true,
    forwardedHops: deps.forwardedHops,
  });
  const windowStart =
    Math.floor(now / STATUS_LIMIT.windowMs) * STATUS_LIMIT.windowMs;
  const bucket = `${fingerprint}:status:${windowStart}`;
  if (typeof store?.takeRateToken === "function") {
    const count = await store.takeRateToken(bucket, windowStart);
    if (count > STATUS_LIMIT.max) {
      return json(
        429,
        { ok: false, error: "rate_limited" },
        {
          "retry-after": String(
            Math.max(
              1,
              Math.ceil((windowStart + STATUS_LIMIT.windowMs - now) / 1000),
            ),
          ),
        },
      );
    }
  }

  const bounded = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "too_large") {
      return json(413, { ok: false, error: "payload_too_large" });
    }
    return json(400, { ok: false, error: "invalid_json" });
  }
  const body = bounded.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json(400, { ok: false, error: "invalid_payload" });
  }
  const reference = cleanString(body.reference);
  const email = cleanString(body.email);
  if (!REFERENCE_PATTERN.test(reference) || !EMAIL_PATTERN.test(email)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const record =
    typeof store.findSubmission === "function"
      ? await store.findSubmission(reference)
      : null;
  // Always run a comparison so a missing record is not measurably faster than
  // a record with a wrong email.
  const emailMatches = await constantTimeEqual(
    email.toLowerCase(),
    record ? String(record.email ?? "").toLowerCase() : "\u0000none",
  );
  if (!record || !emailMatches) {
    return json(404, { ok: false, error: "not_found" });
  }

  const files =
    typeof store.listFiles === "function"
      ? await store.listFiles(reference)
      : [];
  return json(200, {
    ok: true,
    reference: record.id,
    kind: record.kind,
    project: record.project ?? null,
    status: record.status ?? null,
    createdAt: record.createdAt ?? record.created_at ?? null,
    reviewStatus: record.reviewStatus ?? "pending",
    reviewedAt: record.reviewedAt ?? null,
    files: files.map((file) => ({
      name: file.name,
      size: file.size,
      reviewStatus: file.reviewStatus ?? "pending",
      reviewedAt: file.reviewedAt ?? null,
    })),
  });
}

/**
 * GET /api/intake — operator read path.
 *
 * Hidden entirely unless a token is configured, and never returns the stored IP
 * fingerprint. Reviewer access belongs to the participant portal; this route
 * exists so an owner can confirm a submission arrived without opening the
 * database console.
 */
export async function handleList(request, deps) {
  const { store } = deps;
  const denied = await authorizeOperator(request, deps);
  if (denied) return denied;

  const params = new URL(request.url).searchParams;
  const rawLimit = Math.trunc(Number(params.get("limit") ?? 50));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, rawLimit) : 50;
  // `offset` lets the sync tool walk every stored record in pages without
  // loading an unbounded list at once.
  const rawOffset = Math.trunc(Number(params.get("offset") ?? 0));
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.min(100_000, rawOffset) : 0;
  const rows = await store.list(limit, offset);
  return json(200, { ok: true, count: rows.length, offset, rows });
}

/**
 * GET /api/status — operator view of where the data is and whether the off-host
 * copy is keeping up.
 *
 * Counts only: no names, no addresses, no attachment names. It exists so the
 * free plan's storage ceiling and a paused mirror are visible as a number an
 * operator can act on, instead of a silent gap in a second database.
 */
export async function handleStatus(request, deps) {
  const denied = await authorizeOperator(request, deps);
  if (denied) return denied;

  const { store } = deps;
  const read = async (method) =>
    typeof store[method] === "function" ? await store[method]() : null;
  const [submissions, attachments] = await Promise.all([
    read("count"),
    read("countFiles"),
  ]);

  let mirror = { configured: Boolean(deps.mirror) };
  if (deps.mirror) {
    try {
      const state = await deps.mirror.status();
      mirror = {
        configured: true,
        reachable: true,
        records: state.records,
        files: state.files,
        objects: state.objects,
        bytes: state.bytes,
        quotaBytes: state.quotaBytes,
        // A positive value is exactly the number of rows `--sync` still has to
        // copy; an unknown count stays unknown rather than being shown as 0.
        pending:
          submissions === null || state.records === null
            ? null
            : Math.max(0, submissions - state.records),
      };
    } catch {
      mirror = { configured: true, reachable: false, pending: null };
    }
  }

  return json(200, {
    ok: true,
    store: deps.storeName ?? "d1",
    submissions,
    attachments,
    mirror,
  });
}

/**
 * GET /api/files?submission=<reference> — attachment metadata for one
 * submission. Operator only; never a download URL an anonymous visitor could
 * reuse.
 */
export async function handleFileList(request, deps) {
  const { store } = deps;
  const denied = await authorizeOperator(request, deps);
  if (denied) return denied;

  const submissionId = cleanString(
    new URL(request.url).searchParams.get("submission"),
  );
  if (!submissionId) {
    return json(400, { ok: false, error: "invalid" });
  }
  if (typeof store.listFiles !== "function") {
    return json(503, { ok: false, error: "unavailable" });
  }

  const files = await store.listFiles(submissionId);
  return json(200, {
    ok: true,
    count: files.length,
    files: files.map((file) => ({
      id: file.id,
      name: file.name,
      size: file.size,
      contentType: file.contentType,
      createdAt: file.createdAt,
      // Needed by `--sync` to place the off-host copy at the same generated
      // key and to record the same digest. Operator-only, like this route.
      objectKey: file.objectKey,
      digest: file.digest,
      reviewStatus: file.reviewStatus ?? "pending",
      reviewedAt: file.reviewedAt ?? null,
    })),
  });
}

/**
 * GET /api/files/<id> — streams one attachment as a download. Operator only.
 */
export async function handleFileDownload(request, deps) {
  const { store, attachments } = deps;
  const denied = await authorizeOperator(request, deps);
  if (denied) return denied;
  if ((!attachments && !deps.mirror) || typeof store.findFile !== "function") {
    return json(503, { ok: false, error: "unavailable" });
  }

  const url = new URL(request.url);
  const fileId = url.pathname.split("/").pop() ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const file = await store.findFile(fileId);
  if (!file) {
    return json(404, { ok: false, error: "not_found" });
  }

  let body = null;
  const object = attachments ? await attachments.get(file.objectKey) : null;
  let mirrored = null;
  if (object) {
    body = object.body;
  } else if (deps.mirror) {
    // Recovery path: the off-host copy is a second source for the same bytes, so
    // a lost or unreadable R2 object does not make an attachment unreachable.
    try {
      mirrored = await deps.mirror.getObject(file.objectKey);
      if (mirrored) body = mirrored.body;
    } catch {
      body = null;
    }
  }
  if (!body) {
    return json(404, { ok: false, error: "not_found" });
  }

  const safeName = sanitizeFileName(file.name);
  const contentLength = actualContentLength(body, object ?? mirrored);
  const headers = {
    "content-type": file.contentType,
    "content-disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    // A stored file is data, never a document: opening it in a browser must
    // not run anything it contains or let it reach the page that opened it.
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (contentLength !== null) {
    headers["content-length"] = contentLength;
  }
  return new Response(body, { headers });
}

/**
 * DELETE /api/intake/<reference> — operator erasure.
 *
 * The published privacy notice promises that a submission and its attachments
 * are deleted on request, so erasure has to be an implemented operation rather
 * than a manual database edit. Objects are removed before rows and object and
 * mirror deletion are idempotent: if any step fails the local rows are left in
 * place, so a retry starts from the same intact state.
 */
export async function handleDeleteSubmission(request, deps) {
  const { store, attachments } = deps;
  const denied = await authorizeOperator(request, deps);
  if (denied) return denied;

  if (typeof store.deleteSubmission !== "function") {
    return json(503, { ok: false, error: "unavailable" });
  }

  const reference =
    new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
  if (!REFERENCE_PATTERN.test(reference)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const files =
    typeof store.listFiles === "function"
      ? await store.listFiles(reference)
      : [];

  // Erasure has to reach the off-host copy too, or a deleted submission would
  // survive in Supabase. It runs first and is idempotent, so a failure here
  // leaves every local row in place for a clean retry.
  if (deps.mirror) {
    try {
      await deps.mirror.remove(
        reference,
        files.map((file) => file.objectKey),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "intake_mirror_erase_failed",
          requestId: deps.requestId ?? null,
          reference,
          status: typeof error?.status === "number" ? error.status : null,
        }),
      );
      return json(500, { ok: false, error: "unavailable" });
    }
  }

  if (attachments) {
    let failedObjects = 0;
    for (const file of files) {
      try {
        await attachments.delete(file.objectKey);
      } catch {
        failedObjects += 1;
      }
    }
    if (failedObjects > 0) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "intake_object_erase_failed",
          requestId: deps.requestId ?? null,
          reference,
          failed: failedObjects,
          total: files.length,
        }),
      );
      return json(503, {
        ok: false,
        error: "erasure_incomplete",
        stage: "objects",
        retryable: true,
      });
    }
  } else if (files.length > 0) {
    // Without the bucket the attachments would survive an erasure request.
    return json(503, { ok: false, error: "unavailable" });
  }

  let deleted;
  try {
    deleted = await store.deleteSubmission(reference);
  } catch {
    // The rows are removed in one D1 batch, so a failure leaves them intact
    // and a retry is safe (object and mirror deletion are idempotent).
    return json(503, {
      ok: false,
      error: "erasure_incomplete",
      stage: "database",
      retryable: true,
    });
  }
  if (!deleted) {
    return json(404, { ok: false, error: "not_found" });
  }

  // An audit line without personal data: enough to prove the erasure happened.
  console.log(
    JSON.stringify({
      level: "info",
      event: "intake_submission_deleted",
      requestId: deps.requestId ?? null,
      reference,
      attachments: files.length,
    }),
  );

  return json(200, {
    ok: true,
    status: "deleted",
    reference,
    attachments: files.length,
  });
}
