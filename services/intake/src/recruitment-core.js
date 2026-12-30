/**
 * Public Careers & Recruitment API.
 *
 * Routes:
 *   GET  /api/careers/vacancies            published vacancies only
 *   GET  /api/careers/vacancies/<slug>     one published vacancy, else 404
 *   POST /api/careers/applications         apply (JSON or multipart + files)
 *   POST /api/careers/status               candidate's own status check
 *
 * Public responses never include drafts, internal notes, reviewer identities,
 * scorecards, gates, file ids, object keys or download links.
 */
import {
  mediaTypeOf,
  parseBoundedFormData,
  readBoundedBytes,
  readBoundedJson,
  utf8ByteLength,
} from "./body.js";
import { constantTimeEqual, prepareAttachments } from "./core.js";
import { objectKeyFor } from "./files.js";
import { clientAddressFrom, retryAfterSeconds } from "./rate-limit.js";
import {
  ASSESSMENT_ROUTES,
  COMMUNICATION_TEMPLATES,
  STAGE_LABELS,
  STATUS_COMMUNICATION,
} from "./recruitment-data.js";
import { MAX_FILES, MAX_TOTAL_BYTES, MAX_FILE_BYTES } from "./files.js";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_MULTIPART_BYTES = MAX_TOTAL_BYTES + 512 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^[0-9+()\-.\s]{5,40}$/;
const REFERENCE_PATTERN = /^OVA-\d{4}-[A-Z]{2,5}-[A-Z0-9]{8,20}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INGRESS_LIMIT = { bucket: "ingress", windowMs: 60 * 60 * 1000, max: 30 };
const SUBMIT_LIMITS = [
  { bucket: "hour", windowMs: 60 * 60 * 1000, max: 5 },
  { bucket: "day", windowMs: 24 * 60 * 60 * 1000, max: 20 },
];
const STATUS_LIMIT = { windowMs: 60 * 60 * 1000, max: 30 };
const STATUS_TARGET_LIMIT = { windowMs: 60 * 60 * 1000, max: 15 };
const PUBLIC_VACANCY_LIMIT = { windowMs: 60 * 1000, max: 120 };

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

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

async function sha256Hex(value) {
  const input =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function isHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function requestAddress(request, deps) {
  return clientAddressFrom(request, {
    trustCfConnectingIp: deps?.trustCfConnectingIp === true,
    trustForwardedFor: deps?.trustForwardedFor === true,
    forwardedHops: deps?.forwardedHops,
  });
}

async function limitPublicVacancyRead(request, deps) {
  if (typeof deps?.store?.takeRateToken !== "function") return null;
  const now = Number.isFinite(deps.now) ? deps.now : Date.now();
  const windowStart = Math.floor(now / PUBLIC_VACANCY_LIMIT.windowMs) * PUBLIC_VACANCY_LIMIT.windowMs;
  const fingerprint = await sha256Hex(
    `${deps.rateSalt ?? "ovanite-intake"}:careers-vacancies:${requestAddress(request, deps)}`,
  );
  const count = await deps.store.takeRateToken(`${fingerprint}:vacancies:${windowStart}`, windowStart);
  if (count > PUBLIC_VACANCY_LIMIT.max) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      { "retry-after": String(retryAfterSeconds(windowStart, PUBLIC_VACANCY_LIMIT.windowMs, now)) },
    );
  }
  return null;
}

const PUBLIC_CACHE_HEADERS = {
  "cache-control": "public, max-age=30, stale-while-revalidate=60",
};

function methodNotAllowed(allow) {
  return json(405, { ok: false, error: "method_not_allowed" }, { allow });
}

/** Public shape of a published vacancy. Unconfirmed facts are omitted. */
export function publicVacancy(vacancy) {
  return {
    slug: vacancy.slug,
    title: vacancy.title,
    summary: vacancy.summary,
    rolePurpose: vacancy.rolePurpose,
    responsibilities: vacancy.responsibilities,
    requiredSkills: vacancy.requiredSkills,
    preferredSkills: vacancy.preferredSkills,
    evidenceExpectations: vacancy.evidenceExpectations,
    qualificationCriteria: vacancy.qualificationCriteria,
    assessmentExpectations: vacancy.assessmentExpectations,
    compensation: vacancy.compensationConfirmed
      ? {
          amount: vacancy.compensationAmount,
          currency: vacancy.compensationCurrency,
        }
      : null,
    employmentType: vacancy.employmentType || null,
    location: vacancy.location || null,
    workModel: vacancy.workModel || null,
    publishedAt: vacancy.publishedAt ?? null,
  };
}

/**
 * GET /api/careers/vacancies — open vacancies only. Draft, pending, paused,
 * closed and archived vacancies never appear here.
 */
export async function handlePublicVacancies(request, deps) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const limited = await limitPublicVacancyRead(request, deps);
  if (limited) return limited;
  const vacancies = await deps.store.listPublishedVacancies();
  return json(
    200,
    {
      ok: true,
      count: vacancies.length,
      vacancies: vacancies.map(publicVacancy),
    },
    PUBLIC_CACHE_HEADERS,
  );
}

/** GET /api/careers/vacancies/<slug> — only a published vacancy resolves. */
export async function handlePublicVacancyDetail(request, deps) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const limited = await limitPublicVacancyRead(request, deps);
  if (limited) return limited;
  const slug =
    new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
  if (!/^[a-z0-9-]{2,80}$/.test(slug)) {
    return json(400, { ok: false, error: "invalid" });
  }
  const vacancy = await deps.store.findVacancyBySlug(slug);
  if (!vacancy || vacancy.status !== "published") {
    return json(404, { ok: false, error: "not_found" });
  }
  return json(200, { ok: true, vacancy: publicVacancy(vacancy) }, PUBLIC_CACHE_HEADERS);
}

export function validateApplicationInput(body) {
  const fields = {};
  const values = {};

  const textField = (name, { min = 0, max, required = false, multiline = false } = {}) => {
    const raw = cleanString(body[name]);
    if (raw.length > max) {
      fields[name] = multiline
        ? `Keep this under ${max} characters.`
        : `This field must be ${max} characters or fewer.`;
      return;
    }
    if (required && raw.length < min) {
      fields[name] = `Enter at least ${min} characters.`;
      return;
    }
    if (raw.length > 0 && raw.length < min) {
      fields[name] = `Enter at least ${min} characters.`;
      return;
    }
    if (raw) values[name] = raw;
  };

  const vacancyRef = cleanString(body.vacancySlug) || cleanString(body.vacancyId);
  if (!vacancyRef) fields.vacancy = "Choose an open vacancy.";

  textField("fullName", { min: 2, max: 120, required: true });
  const email = cleanString(body.email);
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    fields.email = "Enter a valid email address.";
  } else {
    values.email = email;
  }

  const phone = cleanString(body.phone);
  if (phone && !PHONE_PATTERN.test(phone)) {
    fields.phone = "Enter a valid phone number, or leave it blank.";
  } else if (phone) {
    values.phone = phone;
  }

  for (const urlField of ["portfolioUrl", "repositoryUrl", "demoUrl"]) {
    const raw = cleanString(body[urlField]);
    if (!raw) continue;
    if (!isHttpsUrl(raw)) {
      fields[urlField] = "Enter a valid https:// link without credentials.";
    } else {
      values[urlField] = raw;
    }
  }

  textField("projectDescription", { min: 20, max: 4000, required: true });
  textField("contribution", { min: 10, max: 2000, required: true });
  textField("collaborationContext", { max: 1000 });
  textField("technicalExplanation", { min: 10, max: 2000, required: true });
  textField("availability", { max: 120 });
  textField("compensationExpectation", { max: 200 });

  const route = cleanString(body.assessmentRoute);
  if (route) {
    if (!ASSESSMENT_ROUTES.includes(route)) {
      fields.assessmentRoute = "Choose a supported assessment route.";
    } else {
      values.assessmentRoute = route;
    }
  }

  const consent =
    body.consent === true || body.consent === "true" || body.consent === "on";
  if (!consent) fields.consent = "Please accept the privacy notice to apply.";

  if (Object.keys(fields).length > 0) return { fields, values: null };
  return { fields, values: { ...values, vacancyRef } };
}

async function readApplicationRequest(request) {
  // Preserve the raw Content-Type header so case-sensitive multipart boundary
  // tokens (RFC 2046) are never lowercased.
  const rawContentType = request.headers.get("content-type") ?? "";
  const mediaType = mediaTypeOf(rawContentType);
  if (mediaType === "multipart/form-data") {
    // Bounded stream read: a missing or understated Content-Length cannot
    // buffer an unbounded multipart body in memory.
    const bounded = await readBoundedBytes(request, MAX_MULTIPART_BYTES);
    if (!bounded.ok) {
      return {
        error:
          bounded.reason === "too_large"
            ? json(413, { ok: false, error: "payload_too_large" })
            : json(400, { ok: false, error: "invalid_payload" }),
      };
    }
    let rawBytes = bounded.bytes;
    bounded.bytes = null;
    const form = await parseBoundedFormData(rawBytes, rawContentType);
    rawBytes = null;
    if (!form) {
      return { error: json(400, { ok: false, error: "invalid_payload" }) };
    }
    const payloads = form.getAll("payload");
    if (payloads.length !== 1 || typeof payloads[0] !== "string" || utf8ByteLength(payloads[0]) > MAX_BODY_BYTES) {
      return { error: json(400, { ok: false, error: "invalid_payload" }) };
    }
    let body;
    try {
      body = JSON.parse(payloads[0]);
    } catch {
      return { error: json(400, { ok: false, error: "invalid_json" }) };
    }
    const rawFiles = form.getAll("files");
    if (rawFiles.some((entry) => typeof entry !== "object" || entry === null || typeof entry.arrayBuffer !== "function")) {
      return { error: json(400, { ok: false, error: "invalid_payload" }) };
    }
    return { body, files: rawFiles };
  }
  if (mediaType !== "application/json") {
    return { error: json(415, { ok: false, error: "unsupported_media_type" }) };
  }
  const bounded = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!bounded.ok) {
    return {
      error:
        bounded.reason === "too_large"
          ? json(413, { ok: false, error: "payload_too_large" })
          : json(400, {
              ok: false,
              error:
                bounded.reason === "unreadable"
                  ? "invalid_payload"
                  : "invalid_json",
            }),
    };
  }
  return { body: bounded.value, files: [] };
}

/** Non-sequential, non-predictable reference: OVA-YYYY-CODE-XXXXXXXXXXXXXXXX (80 bits). */
export function generateReference(vacancyCode, now = Date.now()) {
  const year = new Date(now).getUTCFullYear();
  const code = String(vacancyCode ?? "GEN").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5) || "GEN";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let random = "";
  for (const byte of bytes) random += REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length];
  return `OVA-${year}-${code}-${random}`;
}

export function buildCommunicationRecord(applicationId, templateName, actorEmail, nowIso) {
  if (!Object.hasOwn(COMMUNICATION_TEMPLATES, templateName)) return null;
  const template = COMMUNICATION_TEMPLATES[templateName];
  return {
    id: crypto.randomUUID(),
    applicationId,
    template: templateName,
    subject: template.subject,
    body: template.body,
    channel: "portal",
    deliveryStatus: "not_sent",
    failureReason: "email_not_configured",
    createdBy: actorEmail ?? "system",
    createdAt: nowIso,
  };
}

export function buildStatusCommunicationRecord(applicationId, status, actorEmail, nowIso) {
  if (!Object.hasOwn(STATUS_COMMUNICATION, status)) return null;
  return buildCommunicationRecord(applicationId, STATUS_COMMUNICATION[status], actorEmail, nowIso);
}

/** Records a candidate-facing message. Email is not configured, so it is stored
 *  as an in-portal message with a truthful `not_sent` email status. */
export async function recordCommunication(
  store,
  applicationId,
  templateName,
  actorEmail,
  nowIso,
) {
  if (typeof store.insertCommunication !== "function") return null;
  const row = buildCommunicationRecord(applicationId, templateName, actorEmail, nowIso);
  if (!row) return null;
  await store.insertCommunication(row);
  return row;
}

export async function recordStatusCommunication(
  store,
  applicationId,
  status,
  actorEmail,
  nowIso,
) {
  if (!Object.hasOwn(STATUS_COMMUNICATION, status)) return null;
  return recordCommunication(store, applicationId, STATUS_COMMUNICATION[status], actorEmail, nowIso);
}

/** POST /api/careers/applications — create one application (+ optional files). */
export async function handleApplicationSubmit(request, deps) {
  const { store, allowedOrigins, now, rateSalt, requestId } = deps;
  const attachments = deps.attachments ?? null;
  if (request.method !== "POST") return methodNotAllowed("POST");

  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }

  // Coarse rate limit before buffering up to 25.5 MiB or querying vacancies.
  const fingerprint = await sha256Hex(
    `${rateSalt}:careers:${requestAddress(request, deps)}`,
  );
  if (typeof store.takeRateToken === "function") {
    const windowStart = Math.floor(now / INGRESS_LIMIT.windowMs) * INGRESS_LIMIT.windowMs;
    const bucket = `${fingerprint}:${INGRESS_LIMIT.bucket}:${windowStart}`;
    const count = await store.takeRateToken(bucket, windowStart);
    if (count > INGRESS_LIMIT.max) {
      return json(
        429,
        { ok: false, error: "rate_limited" },
        { "retry-after": String(retryAfterSeconds(windowStart, INGRESS_LIMIT.windowMs, now)) },
      );
    }
  }

  const read = await readApplicationRequest(request);
  if (read.error) return read.error;
  const { body, files } = read;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json(400, { ok: false, error: "invalid_payload" });
  }
  // Honeypot: accept and drop, like the intake form.
  if (cleanString(body.website) !== "") {
    return json(201, { ok: true, status: "received" });
  }

  const { fields, values } = validateApplicationInput(body);
  if (!values) return json(400, { ok: false, error: "invalid", fields });

  const vacancy = UUID_PATTERN.test(values.vacancyRef)
    ? await store.findVacancyById(values.vacancyRef)
    : await store.findVacancyBySlug(values.vacancyRef);
  if (!vacancy || vacancy.status !== "published") {
    return json(400, {
      ok: false,
      error: "invalid",
      fields: { vacancy: "This vacancy is not open for applications." },
    });
  }

  if (files.length > 0 && !attachments) {
    return json(503, { ok: false, error: "unavailable" });
  }
  if (files.length > MAX_FILES) {
    return json(400, {
      ok: false,
      error: "invalid",
      fields: { files: `Attach at most ${MAX_FILES} files.` },
    });
  }
  const { prepared, fieldError } = await prepareAttachments(files);
  if (fieldError) {
    return json(400, { ok: false, error: "invalid", fields: { files: fieldError } });
  }
  if (prepared.some((file) => file.size > MAX_FILE_BYTES)) {
    return json(400, {
      ok: false,
      error: "invalid",
      fields: { files: "Each file must be 20 MB or smaller." },
    });
  }

  for (const rule of SUBMIT_LIMITS) {
    const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
    const bucket = `${fingerprint}:apply:${rule.bucket}:${windowStart}`;
    const count =
      typeof store.takeRateToken === "function"
        ? await store.takeRateToken(bucket, windowStart)
        : 1;
    if (count > rule.max) {
      return json(
        429,
        { ok: false, error: "rate_limited" },
        { "retry-after": String(retryAfterSeconds(windowStart, rule.windowMs, now)) },
      );
    }
  }

  const digests = prepared.map((file) => file.digest);
  const dedupeHash = await sha256Hex(
    JSON.stringify([
      vacancy.id,
      values.email.toLowerCase(),
      values.fullName,
      values.phone ?? "",
      values.projectDescription,
      values.contribution,
      values.collaborationContext ?? "",
      values.technicalExplanation,
      values.portfolioUrl ?? "",
      values.repositoryUrl ?? "",
      values.demoUrl ?? "",
      values.assessmentRoute ?? "",
      digests,
    ]),
  );
  const existing =
    typeof store.findApplicationByDedupe === "function"
      ? await store.findApplicationByDedupe(vacancy.id, dedupeHash)
      : null;
  if (existing) {
    return json(200, {
      ok: true,
      status: "duplicate",
    });
  }

  let reference = generateReference(vacancy.code, now);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clash = await store.findApplicationByReference(reference);
    if (!clash) break;
    reference = generateReference(vacancy.code, now);
  }

  const applicationId = crypto.randomUUID();
  const createdAt = new Date(now).toISOString();
  const storedKeys = [];
  const artifacts = [];
  try {
    for (const file of prepared) {
      const objectKey = objectKeyFor(file.extension, now, "careers");
      await attachments.put(objectKey, file.bytes, {
        contentType: file.contentType,
        originalName: file.name,
        submissionId: applicationId,
      });
      storedKeys.push(objectKey);
      artifacts.push({
        id: crypto.randomUUID(),
        applicationId,
        objectKey,
        name: file.name,
        size: file.size,
        contentType: file.contentType,
        digest: file.digest,
        createdAt,
      });
    }

    const inserted = await store.insertApplication(
      {
        id: applicationId,
        reference,
        vacancyId: vacancy.id,
        fullName: values.fullName,
        email: values.email,
        phone: values.phone ?? null,
        portfolioUrl: values.portfolioUrl ?? null,
        repositoryUrl: values.repositoryUrl ?? null,
        demoUrl: values.demoUrl ?? null,
        projectDescription: values.projectDescription,
        contribution: values.contribution,
        collaborationContext: values.collaborationContext ?? null,
        assessmentRoute: values.assessmentRoute ?? null,
        technicalExplanation: values.technicalExplanation,
        availability: values.availability ?? null,
        compensationExpectation: values.compensationExpectation ?? null,
        dedupeHash,
        createdAt,
        sourceOrigin: origin ?? null,
        ipHash: fingerprint,
        requestId,
      },
      artifacts,
    );
    if (inserted === false) {
      for (const key of storedKeys) {
        try {
          await attachments.delete(key);
        } catch {
          // Best-effort cleanup when vacancy closed during upload.
        }
      }
      return json(404, { ok: false, error: "vacancy_not_open" });
    }
  } catch (error) {
    for (const key of storedKeys) {
      try {
        await attachments.delete(key);
      } catch {
        // The row was not written, so the object is unreachable.
      }
    }
    const message = error instanceof Error ? error.message : "";
    if (/rec_application_dedupe|dedupe_hash/i.test(message)) {
      const raced = await store.findApplicationByDedupe(vacancy.id, dedupeHash);
      if (raced) {
        return json(200, {
          ok: true,
          status: "duplicate",
        });
      }
    }
    console.error(
      JSON.stringify({
        level: "error",
        event: "careers_application_insert_failed",
        requestId,
        attachments: artifacts.length,
        message: message || "unknown",
      }),
    );
    return json(500, { ok: false, error: "unavailable" });
  }

  await store.insertApplicationEvent({
    id: crypto.randomUUID(),
    applicationId,
    action: "submitted",
    fromStatus: null,
    toStatus: "submitted",
    actorType: "candidate",
    actorEmail: values.email,
    note: "Application submitted.",
    internalNote: null,
    candidateVisible: true,
    createdAt,
  });
  await recordStatusCommunication(store, applicationId, "submitted", "system", createdAt);

  return json(201, {
    ok: true,
    status: "received",
    reference,
    vacancy: { slug: vacancy.slug, title: vacancy.title },
    ...(artifacts.length > 0
      ? {
          attachments: artifacts.map((row) => ({
            name: row.name,
            size: row.size,
          })),
        }
      : {}),
  });
}

/** POST /api/careers/status — matching reference + email only. */
export async function handleApplicationStatus(request, deps) {
  const { store, allowedOrigins, now, rateSalt } = deps;
  if (request.method !== "POST") return methodNotAllowed("POST");
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return json(403, { ok: false, error: "origin_not_allowed" });
  }
  if (mediaTypeOf(request.headers.get("content-type")) !== "application/json") {
    return json(415, { ok: false, error: "unsupported_media_type" });
  }

  const fingerprint = await sha256Hex(
    `${rateSalt}:careers-status:${requestAddress(request, deps)}`,
  );
  const windowStart = Math.floor(now / STATUS_LIMIT.windowMs) * STATUS_LIMIT.windowMs;
  const bucket = `${fingerprint}:status:${windowStart}`;
  if (typeof store.takeRateToken === "function") {
    const count = await store.takeRateToken(bucket, windowStart);
    if (count > STATUS_LIMIT.max) {
      return json(
        429,
        { ok: false, error: "rate_limited" },
        { "retry-after": String(retryAfterSeconds(windowStart, STATUS_LIMIT.windowMs, now)) },
      );
    }
  }

  const bounded = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "too_large") {
      return json(413, { ok: false, error: "payload_too_large" });
    }
    return json(400, {
      ok: false,
      error: bounded.reason === "unreadable" ? "invalid_payload" : "invalid_json",
    });
  }
  const body = bounded.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json(400, { ok: false, error: "invalid_payload" });
  }
  const reference = cleanString(body.reference).toUpperCase();
  const email = cleanString(body.email);
  if (!REFERENCE_PATTERN.test(reference) || !EMAIL_PATTERN.test(email)) {
    return json(400, { ok: false, error: "invalid" });
  }

  const targetRefHash = await sha256Hex(`${rateSalt}:careers-status-ref:${reference}`);
  const targetEmailHash = await sha256Hex(`${rateSalt}:careers-status-email:${email.toLowerCase()}`);
  if (typeof store.readRateToken === "function") {
    const refUsed = Number(await store.readRateToken(`${targetRefHash}:${windowStart}`));
    const emailUsed = Number(await store.readRateToken(`${targetEmailHash}:${windowStart}`));
    if (
      (Number.isFinite(refUsed) && refUsed >= STATUS_TARGET_LIMIT.max) ||
      (Number.isFinite(emailUsed) && emailUsed >= STATUS_TARGET_LIMIT.max)
    ) {
      return json(
        429,
        { ok: false, error: "rate_limited" },
        { "retry-after": String(retryAfterSeconds(windowStart, STATUS_TARGET_LIMIT.windowMs, now)) },
      );
    }
  }

  const application = await store.findApplicationByReference(reference);
  const emailMatches = await constantTimeEqual(
    email.toLowerCase(),
    application ? String(application.email ?? "").toLowerCase() : "\u0000none",
  );
  if (!application || !emailMatches) {
    if (typeof store.takeRateToken === "function") {
      await store.takeRateToken(`${targetRefHash}:${windowStart}`, windowStart);
      await store.takeRateToken(`${targetEmailHash}:${windowStart}`, windowStart);
    }
    return json(404, { ok: false, error: "not_found" });
  }

  const vacancy = await store.findVacancyById(application.vacancyId);
  const events = await store.listApplicationEvents(application.id, {
    includeInternal: false,
  });
  const messages = (await store.listCommunications(application.id)).map((row) => ({
    subject: row.subject,
    body: row.body,
    createdAt: row.createdAt,
  }));
  const artifacts = await store.listApplicationArtifacts(application.id);
  const runs = await store.listRunsByApplication(application.id);
  const run = runs.find((item) => item.status !== "cancelled") ?? null;
  let assessment = null;
  if (run) {
    const template = await store.findTemplateById(run.templateId);
    assessment = {
      route: run.route,
      status: run.status,
      dueAt: run.dueAt,
      invitedAt: run.invitedAt,
      submittedAt: run.submittedAt,
      title: template?.title ?? "Assessment",
      scope: template?.scope ?? "",
      workflows: template?.workflows ?? [],
      acceptanceCriteria: template?.acceptanceCriteria ?? [],
      technicalExpectations: template?.technicalExpectations ?? [],
      securityExpectations: template?.securityExpectations ?? [],
      requiredArtifacts: template?.requiredArtifacts ?? [],
      rules: template?.rules ?? "",
    };
  }

  return json(200, {
    ok: true,
    reference: application.reference,
    vacancy: vacancy
      ? { slug: vacancy.slug, title: vacancy.title }
      : { slug: null, title: null },
    status: application.status,
    stageLabel: Object.hasOwn(STAGE_LABELS, application.status)
      ? STAGE_LABELS[application.status]
      : application.status,
    createdAt: application.createdAt,
    updatedAt: application.updatedAt,
    assessment,
    events: events.map((event) => ({
      action: event.action,
      toStatus: event.toStatus,
      stageLabel: Object.hasOwn(STAGE_LABELS, event.toStatus)
        ? STAGE_LABELS[event.toStatus]
        : event.toStatus,
      createdAt: event.createdAt,
    })),
    messages: messages.map((row) => ({
      subject: row.subject,
      body: row.body,
      createdAt: row.createdAt,
    })),
    attachments: artifacts.map((row) => ({ name: row.name, size: row.size })),
  });
}
