/**
 * Owner-only admin console API.
 *
 * Access model:
 *   - exactly one owner email is allowed (`ADMIN_EMAIL`, default
 *     `therealabhijeetjain@gmail.com`), validated at startup; an invalid value
 *     disables the console instead of falling back to something wider;
 *   - sign-in requires a valid RFC 6238 code derived from the deployment's
 *     operator secret (or a dedicated `ADMIN_TOTP_SECRET`). The secret never
 *     leaves the Worker;
 *   - a signed-in owner gets a random 256-bit session token in an HttpOnly,
 *     Secure, SameSite=Strict, `__Host-` cookie. Only its SHA-256 digest is
 *     stored, in D1, with an absolute expiry;
 *   - every mutating admin call must be same-origin and carry the
 *     `x-ovanite-admin: 1` header, which blocks CSRF even where SameSite is
 *     not enforced;
 *   - admin calls never accept the operator bearer token and operator routes
 *     never accept the session cookie: the two credentials stay separate;
 *   - every decision writes an audit row (reference, file, decision, actor,
 *     time) and is mirrored best-effort; D1 remains authoritative.
 */
import { actualContentLength, mediaTypeOf, readBoundedJson } from "./body.js";
import { constantTimeEqual } from "./core.js";
import {
  clientAddressFrom,
  recordRateFailure,
  releaseRateSlot,
  reserveRateSlot,
  retryAfterSeconds,
} from "./rate-limit.js";
import {
  TotpConfigError,
  resolveTotpSecret,
  verifyTotp,
} from "./totp.js";

export const OWNER_EMAIL_DEFAULT = "therealabhijeetjain@gmail.com";
export const SESSION_COOKIE = "__Host-ovanite_admin";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECISIONS = new Set(["approved", "rejected"]);
const LOGIN_LIMIT = { windowMs: 5 * 60 * 1000, max: 10 };
const MAX_JSON_BYTES = 4096;
const PREVIEWABLE_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/pdf",
]);

const BASE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...BASE_HEADERS,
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

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function cookieValue(request, name) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const equals = trimmed.indexOf("=");
    if (equals === -1) continue;
    if (trimmed.slice(0, equals) === name) return trimmed.slice(equals + 1);
  }
  return "";
}

function sessionCookie(token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

/**
 * Resolves the console's owner and code secret from the environment. Returns
 * `null` when the console is not configured; throws `TotpConfigError` on a
 * present-but-invalid value so the caller can log it and fail closed.
 *
 * A dedicated `ADMIN_TOTP_SECRET` is required unless
 * `ALLOW_TOKEN_DERIVED_TOTP === "1"` is explicitly set.
 */
export async function resolveAdminAuth(env = {}) {
  const rawEmail = cleanString(env.ADMIN_EMAIL) || OWNER_EMAIL_DEFAULT;
  const ownerEmail = rawEmail.toLowerCase();
  if (!EMAIL_PATTERN.test(ownerEmail)) {
    throw new TotpConfigError("ADMIN_EMAIL is not a valid email address");
  }
  const rawSecret = cleanString(env.ADMIN_TOTP_SECRET);
  const token = cleanString(env.INTAKE_ADMIN_TOKEN);
  const allowTokenDerived = cleanString(env.ALLOW_TOKEN_DERIVED_TOTP) === "1";
  if (!rawSecret && (!allowTokenDerived || token.length < 32)) return null;
  const totpSecret = await resolveTotpSecret({
    totpSecret: rawSecret,
    token,
    allowTokenDerived,
  });
  return { ownerEmail, totpSecret };
}

function requestAddress(request, deps) {
  return clientAddressFrom(request, {
    trustCfConnectingIp: deps?.trustCfConnectingIp === true,
    trustForwardedFor: deps?.trustForwardedFor === true,
    forwardedHops: deps?.forwardedHops,
  });
}

async function clientKey(request, deps, scope) {
  const fingerprint = await sha256Hex(
    `${deps.rateSalt ?? "ovanite-intake"}:${scope}:${requestAddress(request, deps)}`,
  );
  return fingerprint;
}

const GLOBAL_LOGIN_LIMIT = { windowMs: 15 * 60 * 1000, max: 30 };

async function totpSecretFingerprint(secret) {
  return (await sha256Hex(`totp-fp:${String(secret ?? "")}`)).slice(0, 32);
}

function requireAdminOrigin(request) {
  const origin = request.headers.get("origin");
  const expected = new URL(request.url).origin;
  if (!origin || origin !== expected) {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }
  if (request.headers.get("x-ovanite-admin") !== "1") {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }
  return null;
}

async function readJsonBody(request) {
  if (mediaTypeOf(request.headers.get("content-type")) !== "application/json") {
    return { error: json(415, { ok: false, error: "unsupported_media_type" }) };
  }
  const bounded = await readBoundedJson(request, MAX_JSON_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "too_large") {
      return { error: json(413, { ok: false, error: "payload_too_large" }) };
    }
    return { error: json(400, { ok: false, error: "invalid_json" }) };
  }
  const parsed = bounded.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { error: json(400, { ok: false, error: "invalid_payload" }) };
  }
  return { body: parsed };
}

async function authorizeAdmin(request, deps) {
  if (!deps.adminAuth) {
    return json(404, { ok: false, error: "not_found" });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    const originDenied = requireAdminOrigin(request);
    if (originDenied) return originDenied;
  }
  const token = cookieValue(request, SESSION_COOKIE);
  if (token.length < 20 || token.length > 200) {
    return json(401, { ok: false, error: "unauthorized" });
  }
  const hash = await sha256Hex(token);
  const session =
    typeof deps.store.findAdminSession === "function"
      ? await deps.store.findAdminSession(hash)
      : null;
  const now = typeof deps.now === "number" ? deps.now : Date.now();
  if (
    !session ||
    Number(session.expiresAt) <= now ||
    session.email !== deps.adminAuth.ownerEmail ||
    session.role !== "owner"
  ) {
    return json(401, { ok: false, error: "unauthorized" });
  }
  if (typeof deps.store.getAdminState === "function") {
    const storedFp = await deps.store.getAdminState("totp_secret_fp");
    const currentFp = await totpSecretFingerprint(deps.adminAuth.totpSecret);
    if (storedFp && !(await constantTimeEqual(storedFp, currentFp))) {
      return json(401, { ok: false, error: "unauthorized" });
    }
  }
  return null;
}

function methodNotAllowed(allow) {
  return json(405, { ok: false, error: "method_not_allowed" }, { allow });
}

/**
 * POST /api/admin/login — owner email + current TOTP code.
 */
export async function handleAdminLogin(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!deps.adminAuth) return json(404, { ok: false, error: "not_found" });
  const originDenied = requireAdminOrigin(request);
  if (originDenied) return originDenied;

  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const { body } = read;
  const email = cleanString(body.email).toLowerCase();
  const code = cleanString(body.code);
  if (!email || !code) {
    return json(400, { ok: false, error: "invalid" });
  }

  const now = typeof deps.now === "number" ? deps.now : Date.now();
  const windowStart =
    Math.floor(now / LOGIN_LIMIT.windowMs) * LOGIN_LIMIT.windowMs;
  const key = await clientKey(request, deps, "admin-login");
  const bucket = `${key}:${windowStart}`;
  const globalWindowStart =
    Math.floor(now / GLOBAL_LOGIN_LIMIT.windowMs) * GLOBAL_LOGIN_LIMIT.windowMs;
  const globalBucket = `admin-login-global:${globalWindowStart}`;
  // Reserve both per-IP and global owner-account slots atomically before
  // checking credentials so distributed guessing cannot bypass the limit.
  const reservation = await reserveRateSlot(
    deps.store,
    bucket,
    windowStart,
    LOGIN_LIMIT.max,
  );
  if (!reservation.allowed) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      {
        "retry-after": String(
          retryAfterSeconds(windowStart, LOGIN_LIMIT.windowMs, now),
        ),
      },
    );
  }
  const globalReservation = await reserveRateSlot(
    deps.store,
    globalBucket,
    globalWindowStart,
    GLOBAL_LOGIN_LIMIT.max,
  );
  if (!globalReservation.allowed) {
    await releaseRateSlot(deps.store, bucket, reservation);
    return json(
      429,
      { ok: false, error: "rate_limited" },
      {
        "retry-after": String(
          retryAfterSeconds(globalWindowStart, GLOBAL_LOGIN_LIMIT.windowMs, now),
        ),
      },
    );
  }

  const failed = async () => {
    await recordRateFailure(deps.store, bucket, windowStart, reservation);
    await recordRateFailure(deps.store, globalBucket, globalWindowStart, globalReservation);
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "intake_admin_login_failed",
        requestId: deps.requestId ?? null,
      }),
    );
    return json(401, { ok: false, error: "invalid_credentials" });
  };

  if (!(await constantTimeEqual(email, deps.adminAuth.ownerEmail))) {
    return failed();
  }
  const verified = await verifyTotp(deps.adminAuth.totpSecret, code, now);
  if (!verified.ok) return failed();

  // One code, one use: a later login must use a newer time step. The D1 store
  // makes this an atomic compare-and-set so concurrent requests with the same
  // valid code cannot both mint a session.
  const stateKey = "totp_last_counter";
  if (typeof deps.store.claimAdminCounter === "function") {
    const claimed = await deps.store.claimAdminCounter(stateKey, verified.counter);
    if (claimed === false) return failed();
  } else {
    const previous =
      typeof deps.store.getAdminState === "function"
        ? Number(await deps.store.getAdminState(stateKey))
        : Number.NaN;
    if (Number.isFinite(previous) && verified.counter <= previous) {
      return failed();
    }
    if (typeof deps.store.setAdminState === "function") {
      await deps.store.setAdminState(stateKey, String(verified.counter));
    }
  }

  const token = randomToken();
  const hash = await sha256Hex(token);
  const ttl = deps.sessionTtlMs ?? SESSION_TTL_MS;
  const createdAt = new Date(now).toISOString();
  const expiresAt = now + ttl;
  if (typeof deps.store.createAdminSession !== "function") {
    return json(503, { ok: false, error: "unavailable" });
  }
  if (typeof deps.store.setAdminState === "function") {
    await deps.store.setAdminState(
      "totp_secret_fp",
      await totpSecretFingerprint(deps.adminAuth.totpSecret),
    );
  }
  await deps.store.createAdminSession(
    hash,
    deps.adminAuth.ownerEmail,
    createdAt,
    expiresAt,
    "owner",
  );
  if (typeof deps.store.deleteExpiredAdminSessions === "function") {
    await deps.store.deleteExpiredAdminSessions(now);
  }
  console.log(
    JSON.stringify({
      level: "info",
      event: "intake_admin_login",
      requestId: deps.requestId ?? null,
      actor: deps.adminAuth.ownerEmail,
    }),
  );
  await releaseRateSlot(deps.store, bucket, reservation);
  await releaseRateSlot(deps.store, globalBucket, globalReservation);
  return json(
    200,
    { ok: true, email: deps.adminAuth.ownerEmail },
    { "set-cookie": sessionCookie(token, Math.floor(ttl / 1000)) },
  );
}

/** GET /api/admin/session — who is signed in, or 401. */
export async function handleAdminSession(request, deps) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const denied = await authorizeAdmin(request, deps);
  if (denied) return denied;
  return json(200, { ok: true, email: deps.adminAuth.ownerEmail });
}

/** POST /api/admin/logout — revoke the current session. */
export async function handleAdminLogout(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!deps.adminAuth) return json(404, { ok: false, error: "not_found" });
  const originDenied = requireAdminOrigin(request);
  if (originDenied) return originDenied;
  const token = cookieValue(request, SESSION_COOKIE);
  const now = typeof deps.now === "number" ? deps.now : Date.now();
  const session =
    token.length >= 20 &&
    token.length <= 200 &&
    typeof deps.store.findAdminSession === "function"
      ? await deps.store.findAdminSession(await sha256Hex(token))
      : null;
  if (!session || Number(session.expiresAt) <= now) {
    return json(
      401,
      { ok: false, error: "unauthorized" },
      { "set-cookie": sessionCookie("", 0) },
    );
  }
  if (typeof deps.store.deleteAdminSession === "function") {
    await deps.store.deleteAdminSession(await sha256Hex(token));
  }
  return json(
    200,
    { ok: true, status: "signed_out" },
    { "set-cookie": sessionCookie("", 0) },
  );
}

function normalizeFile(file) {
  return {
    id: file.id,
    name: file.name,
    size: Number(file.size ?? 0),
    contentType: file.contentType ?? "application/octet-stream",
    createdAt: file.createdAt ?? null,
    digest: file.digest ?? null,
    reviewStatus: file.reviewStatus ?? "pending",
    reviewedAt: file.reviewedAt ?? null,
  };
}

/**
 * GET /api/admin/submissions — every stored field plus attachment review state.
 * Newest first; no IP fingerprint, request id or object key.
 */
export async function handleAdminSubmissions(request, deps) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const denied = await authorizeAdmin(request, deps);
  if (denied) return denied;

  const url = new URL(request.url);
  const limit = Math.min(
    200,
    Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? 50) || 50)),
  );
  const offset = Math.min(
    100_000,
    Math.max(0, Math.trunc(Number(url.searchParams.get("offset") ?? 0) || 0)),
  );

  const rows = await deps.store.list(limit, offset);
  const submissions = [];
  for (const row of rows) {
    const id = String(row.id ?? "");
    const files =
      typeof deps.store.listFiles === "function"
        ? await deps.store.listFiles(id)
        : [];
    submissions.push({
      id,
      kind: row.kind,
      name: row.name,
      email: row.email,
      message: row.message ?? null,
      note: row.note ?? null,
      project: row.project ?? null,
      stack: row.stack ?? null,
      repository: row.repository ?? null,
      status: row.status ?? null,
      createdAt: row.created_at ?? row.createdAt ?? null,
      sourceOrigin: row.source_origin ?? row.sourceOrigin ?? null,
      reviewStatus: row.review_status ?? row.reviewStatus ?? "pending",
      reviewedAt: row.reviewed_at ?? row.reviewedAt ?? null,
      files: files.map(normalizeFile),
    });
  }
  const total =
    typeof deps.store.count === "function" ? await deps.store.count() : null;
  return json(200, {
    ok: true,
    count: submissions.length,
    offset,
    total,
    submissions,
  });
}

function cookieSafeFileName(name) {
  const cleaned = String(name ?? "attachment")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069"\\;]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "attachment";
}

async function readFileObject(file, deps) {
  if (deps.attachments) {
    const object = await deps.attachments.get(file.objectKey);
    if (object) return { body: object.body, object };
  }
  if (deps.mirror) {
    try {
      const mirrored = await deps.mirror.getObject(file.objectKey);
      if (mirrored) return { body: mirrored.body, object: mirrored };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * GET /api/admin/files/<id> — open or download one attachment. `?inline=1`
 * serves previewable types (text, JSON, PDF) inline under a sandbox CSP;
 * everything else is always an attachment.
 */
export async function handleAdminFile(request, deps) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const denied = await authorizeAdmin(request, deps);
  if (denied) return denied;

  const segments = new URL(request.url).pathname.split("/").filter(Boolean);
  // api / admin / files / <id>
  const fileId = segments[3] ?? "";
  if (!UUID_PATTERN.test(fileId)) {
    return json(400, { ok: false, error: "invalid" });
  }
  if ((!deps.attachments && !deps.mirror) || typeof deps.store.findFile !== "function") {
    return json(503, { ok: false, error: "unavailable" });
  }
  const file = await deps.store.findFile(fileId);
  if (!file) return json(404, { ok: false, error: "not_found" });

  const inline = new URL(request.url).searchParams.get("inline") === "1";
  if (inline && !PREVIEWABLE_TYPES.has(file.contentType)) {
    return json(400, { ok: false, error: "not_previewable" });
  }
  const found = await readFileObject(file, deps);
  if (!found || !found.body) return json(404, { ok: false, error: "not_found" });

  const safeName = cookieSafeFileName(file.name);
  const disposition = inline ? "inline" : "attachment";
  const contentLength = actualContentLength(found.body, found.object);
  const headers = {
    "content-type": file.contentType,
    "content-disposition": `${disposition}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    ...BASE_HEADERS,
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (contentLength !== null) headers["content-length"] = contentLength;
  return new Response(found.body, { headers });
}

async function mirrorReview(deps, payload) {
  if (!deps.mirror || typeof deps.mirror.updateReview !== "function") return;
  const run = async () => {
    try {
      await deps.mirror.updateReview(payload);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "warn",
          event: "intake_mirror_review_failed",
          requestId: deps.requestId ?? null,
          status: typeof error?.status === "number" ? error.status : null,
        }),
      );
    }
  };
  if (typeof deps.waitUntil === "function") {
    deps.waitUntil(run());
  } else {
    await run();
  }
}

async function recordAudit(deps, entry) {
  if (typeof deps.store.insertReviewAudit !== "function") return;
  await deps.store.insertReviewAudit({
    id: crypto.randomUUID(),
    submissionId: entry.submissionId,
    fileId: entry.fileId ?? null,
    decision: entry.decision,
    actorEmail: deps.adminAuth.ownerEmail,
    createdAt: new Date(deps.now).toISOString(),
  });
}

/** POST /api/admin/submissions/<id>/review — approve or reject a submission. */
export async function handleAdminReviewSubmission(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const denied = await authorizeAdmin(request, deps);
  if (denied) return denied;

  const segments = new URL(request.url).pathname.split("/").filter(Boolean);
  // api / admin / submissions / <id> / review
  const submissionId = segments[3] ?? "";
  if (!UUID_PATTERN.test(submissionId)) {
    return json(400, { ok: false, error: "invalid" });
  }
  if (
    typeof deps.store.reviewSubmission !== "function" &&
    typeof deps.store.updateSubmissionReview !== "function"
  ) {
    return json(503, { ok: false, error: "unavailable" });
  }
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const decision = cleanString(read.body.decision);
  if (!DECISIONS.has(decision)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const existing =
    typeof deps.store.findSubmission === "function"
      ? await deps.store.findSubmission(submissionId)
      : null;
  if (!existing) return json(404, { ok: false, error: "not_found" });

  const reviewedAt = new Date(deps.now).toISOString();
  const auditEntry = {
    id: crypto.randomUUID(),
    submissionId,
    fileId: null,
    decision,
    actorEmail: deps.adminAuth.ownerEmail,
    createdAt: reviewedAt,
  };
  if (typeof deps.store.reviewSubmission === "function") {
    const updated = await deps.store.reviewSubmission(
      submissionId,
      decision,
      reviewedAt,
      auditEntry,
    );
    if (!updated) return json(404, { ok: false, error: "not_found" });
  } else {
    const updated = await deps.store.updateSubmissionReview(
      submissionId,
      decision,
      reviewedAt,
    );
    if (!updated) return json(404, { ok: false, error: "not_found" });
    await recordAudit(deps, { submissionId, decision });
  }
  await mirrorReview(deps, {
    submissionId,
    fileId: null,
    reviewStatus: decision,
    reviewedAt,
  });
  console.log(
    JSON.stringify({
      level: "info",
      event: "intake_review_decision",
      requestId: deps.requestId ?? null,
      reference: submissionId,
      fileId: null,
      decision,
      actor: deps.adminAuth.ownerEmail,
    }),
  );
  return json(200, {
    ok: true,
    id: submissionId,
    reviewStatus: decision,
    reviewedAt,
  });
}

/** POST /api/admin/files/<id>/review — approve or reject one attachment. */
export async function handleAdminReviewFile(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const denied = await authorizeAdmin(request, deps);
  if (denied) return denied;

  const segments = new URL(request.url).pathname.split("/").filter(Boolean);
  // api / admin / files / <id> / review
  const fileId = segments[3] ?? "";
  if (!UUID_PATTERN.test(fileId)) {
    return json(400, { ok: false, error: "invalid" });
  }
  if (
    typeof deps.store.findFile !== "function" ||
    (typeof deps.store.reviewFile !== "function" &&
      typeof deps.store.updateFileReview !== "function")
  ) {
    return json(503, { ok: false, error: "unavailable" });
  }
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const decision = cleanString(read.body.decision);
  if (!DECISIONS.has(decision)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const existing = await deps.store.findFile(fileId);
  if (!existing) return json(404, { ok: false, error: "not_found" });

  const reviewedAt = new Date(deps.now).toISOString();
  const auditEntry = {
    id: crypto.randomUUID(),
    submissionId: existing.submissionId,
    fileId,
    decision,
    actorEmail: deps.adminAuth.ownerEmail,
    createdAt: reviewedAt,
  };
  let updated;
  if (typeof deps.store.reviewFile === "function") {
    updated = await deps.store.reviewFile(fileId, decision, reviewedAt, auditEntry);
    if (!updated) return json(404, { ok: false, error: "not_found" });
  } else {
    const result = await deps.store.updateFileReview(fileId, decision, reviewedAt);
    if (!result) return json(404, { ok: false, error: "not_found" });
    updated =
      typeof result === "object"
        ? result
        : { ...existing, reviewStatus: decision, reviewedAt };
    await recordAudit(deps, {
      submissionId: existing.submissionId,
      fileId,
      decision,
    });
  }
  await mirrorReview(deps, {
    submissionId: existing.submissionId,
    fileId,
    reviewStatus: decision,
    reviewedAt,
  });
  console.log(
    JSON.stringify({
      level: "info",
      event: "intake_review_decision",
      requestId: deps.requestId ?? null,
      reference: existing.submissionId,
      fileId,
      decision,
      actor: deps.adminAuth.ownerEmail,
    }),
  );
  return json(200, {
    ok: true,
    id: fileId,
    reviewStatus: decision,
    reviewedAt,
    file: normalizeFile(updated),
  });
}
