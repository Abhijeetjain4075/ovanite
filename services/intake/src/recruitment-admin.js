/**
 * Recruitment admin API (`/api/admin/careers/*`).
 *
 * Authorization model:
 *   - the configured owner signs in with TOTP at `/api/admin/login` and gets an
 *     owner session (role `owner`, all permissions);
 *   - the owner can add staff (`editor` or `viewer`) and issue a one-time,
 *     72-hour invitation link. Opening it exchanges the link for a normal
 *     `__Host-ovanite_admin` session bound to that staff email and role;
 *   - every route checks a permission server-side. Viewers are read-only,
 *     editors can work applications/assessments but cannot publish vacancies,
 *     manage staff/rubrics/templates or record decisions, offers or erasures;
 *   - a reviewer can submit scorecards or gates only for a run they are
 *     assigned to; an unassigned reviewer gets 403;
 *   - every mutating call must be same-origin and carry `x-ovanite-admin: 1`;
 *   - every consequential action appends a hash-chained audit event.
 */
import { SESSION_COOKIE } from "./admin.js";
import { mediaTypeOf, readBoundedJson } from "./body.js";
import { constantTimeEqual } from "./core.js";
import {
  clientAddressFrom,
  recordRateFailure,
  releaseRateSlot,
  reserveRateSlot,
  retryAfterSeconds,
} from "./rate-limit.js";
import {
  ADJUDICATION_OUTCOMES,
  ADJUDICATION_PERMITTING_OUTCOMES,
  APPLICATION_STATUSES,
  APPLICATION_TRANSITIONS,
  ASSESSMENT_ROUTES,
  GATE_STATUSES,
  GATE_TRANSITIONS,
  RUN_TRANSITIONS,
  STAGE_LABELS,
  TRANSITION_PERMISSIONS,
  VACANCY_TRANSITIONS,
  hasPermission,
  permissionsFor,
} from "./recruitment-data.js";
import { recordStatusCommunication } from "./recruitment-core.js";
import {
  normalizeBands,
  summarizeRun,
  validateCriticalGate,
  validateGateStatus,
  validateRubric,
  validateScorecardInput,
  weightedScore,
} from "./scoring.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SLUG_PATTERN = /^[a-z0-9-]{3,80}$/;
const KEY_PATTERN = /^[a-z0-9-]{3,80}$/;
const MAX_JSON_BYTES = 64 * 1024;
const STAFF_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const EXCHANGE_LIMIT = { windowMs: 5 * 60 * 1000, max: 10 };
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

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function methodNotAllowed(allow) {
  return json(405, { ok: false, error: "method_not_allowed" }, { allow });
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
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

function requestAddress(request, deps) {
  return clientAddressFrom(request, {
    trustCfConnectingIp: deps?.trustCfConnectingIp === true,
    trustForwardedFor: deps?.trustForwardedFor === true,
    forwardedHops: deps?.forwardedHops,
  });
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

async function readJsonBody(request, maxBytes = MAX_JSON_BYTES) {
  if (mediaTypeOf(request.headers.get("content-type")) !== "application/json") {
    return { error: json(415, { ok: false, error: "unsupported_media_type" }) };
  }
  const bounded = await readBoundedJson(request, maxBytes);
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
  const parsed = bounded.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { error: json(400, { ok: false, error: "invalid_payload" }) };
  }
  return { body: parsed };
}

async function resolveActor(request, deps) {
  if (!deps.adminAuth) return { error: json(404, { ok: false, error: "not_found" }) };
  const token = cookieValue(request, SESSION_COOKIE);
  if (token.length < 20 || token.length > 200) {
    return { error: json(401, { ok: false, error: "unauthorized" }) };
  }
  const hash = await sha256Hex(token);
  const session =
    typeof deps.store.findAdminSession === "function"
      ? await deps.store.findAdminSession(hash)
      : null;
  const now = typeof deps.now === "number" ? deps.now : Date.now();
  if (!session || Number(session.expiresAt) <= now) {
    return { error: json(401, { ok: false, error: "unauthorized" }) };
  }
  if (session.email === deps.adminAuth.ownerEmail) {
    if (session.role !== "owner") {
      return { error: json(401, { ok: false, error: "unauthorized" }) };
    }
    return { actor: { email: session.email, role: "owner", isOwner: true } };
  }
  const staff = await deps.rec.findStaffByEmail(session.email);
  if (
    !staff ||
    staff.status !== "active" ||
    !["editor", "viewer"].includes(staff.role)
  ) {
    return { error: json(401, { ok: false, error: "unauthorized" }) };
  }
  return {
    actor: { email: staff.email, role: staff.role, isOwner: false },
  };
}

async function authorize(request, deps, permission) {
  if (!deps.adminAuth) return { denied: json(404, { ok: false, error: "not_found" }) };
  if (request.method !== "GET" && request.method !== "HEAD") {
    const originDenied = requireAdminOrigin(request);
    if (originDenied) return { denied: originDenied };
  }
  const resolved = await resolveActor(request, deps);
  if (resolved.error) return { denied: resolved.error };
  if (permission && !hasPermission(resolved.actor.role, permission)) {
    return { denied: json(403, { ok: false, error: "forbidden" }) };
  }
  return { actor: resolved.actor };
}

async function audit(deps, actor, action, entityType, entityId, payload = null) {
  if (typeof deps.rec.appendAudit !== "function") return;
  await deps.rec.appendAudit({
    actorEmail: actor.email,
    actorRole: actor.role,
    action,
    entityType,
    entityId,
    payload,
    createdAt: new Date(deps.now).toISOString(),
  });
}

function validateStringList(value, { maxItems = 25, itemMax = 600 } = {}) {
  let list = value;
  if (typeof list === "string") list = list.split("\n");
  if (!Array.isArray(list)) return { ok: false, list: [] };
  const cleaned = [];
  for (const item of list) {
    const text = cleanString(item);
    if (!text) continue;
    if (text.length > itemMax || cleaned.length >= maxItems) {
      return { ok: false, list: [] };
    }
    cleaned.push(text);
  }
  return { ok: true, list: cleaned };
}

function validateVacancyBody(body) {
  const fields = {};
  const values = {};

  const text = (name, min, max, required = true) => {
    const value = cleanString(body[name]);
    if (required && value.length < min) {
      fields[name] = value ? `Use at least ${min} characters.` : "Required.";
    } else if (value.length > 0 && value.length < min) {
      fields[name] = `Use at least ${min} characters.`;
    } else if (value.length > max) {
      fields[name] = `Keep this under ${max} characters.`;
    } else if (value) {
      values[name] = value;
    }
  };

  text("title", 3, 160);
  text("summary", 20, 1000);
  text("rolePurpose", 20, 2000);
  text("assessmentExpectations", 20, 2000);

  const listField = (name, { minItems = 0, maxItems = 25, itemMax = 600 } = {}) => {
    const checked = validateStringList(body[name], { maxItems, itemMax });
    if (!checked.ok) fields[name] = `Use at most ${maxItems} items of ${itemMax} characters each.`;
    else if (checked.list.length < minItems) fields[name] = `Add at least ${minItems} item(s).`;
    else values[name] = checked.list;
  };
  listField("responsibilities", { minItems: 1 });
  listField("requiredSkills", { minItems: 1 });
  listField("preferredSkills");
  listField("evidenceExpectations", { minItems: 1 });
  listField("qualificationCriteria", { minItems: 1 });

  const compensationRaw = body.compensationAmount;
  if (compensationRaw === null || compensationRaw === undefined || compensationRaw === "") {
    values.compensationAmount = null;
  } else if (
    typeof compensationRaw !== "number" ||
    !Number.isInteger(compensationRaw) ||
    compensationRaw < 0 ||
    compensationRaw > 1_000_000_000
  ) {
    fields.compensationAmount = "Enter a whole number amount, or leave it blank.";
  } else {
    values.compensationAmount = compensationRaw;
  }
  const currency = cleanString(body.compensationCurrency).toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) {
    fields.compensationCurrency = "Use a 3-letter currency code.";
  } else {
    values.compensationCurrency = currency || null;
  }
  text("compensationNote", 0, 500, false);
  values.compensationNote = values.compensationNote ?? null;
  values.compensationConfirmed = body.compensationConfirmed === true;
  if (values.compensationConfirmed && values.compensationAmount === null) {
    fields.compensationAmount = "Set a compensation amount before confirming compensation.";
  }

  for (const [name, max] of [
    ["employmentType", 100],
    ["location", 120],
    ["workModel", 100],
  ]) {
    const value = cleanString(body[name]);
    if (value.length > max) fields[name] = `Keep this under ${max} characters.`;
    else values[name] = value || null;
  }

  const priority = Number(body.priority ?? 99);
  if (!Number.isInteger(priority) || priority < 1 || priority > 99) {
    fields.priority = "Priority must be a whole number between 1 and 99.";
  } else {
    values.priority = priority;
  }

  if (Object.keys(fields).length > 0) return { fields, values: null };
  return { fields, values };
}

function slugify(title) {
  return String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Returns the newest adjudication that still covers the current evidence.
 *
 * An adjudication only counts when it was recorded at or after the newest
 * active scorecard and gate change and names every active scorecard. A later
 * scorecard, amendment or gate therefore needs a new adjudication.
 */
function findFreshAdjudication({ adjudications, cards, gates }) {
  if (!Array.isArray(adjudications) || adjudications.length === 0) return null;
  const activeIds = new Set(cards.map((card) => card.id));
  const unresolvedGateIds = new Set(
    gates.filter((gate) => gate.status === "confirmed" || gate.status === "open").map((gate) => gate.id),
  );
  const evidenceTimes = [
    ...cards.map((card) => Date.parse(card.createdAt ?? card.submittedAt ?? "")),
    ...gates.map((gate) => Date.parse(gate.updatedAt ?? gate.createdAt ?? "")),
  ].filter((value) => Number.isFinite(value));
  const latestEvidenceAt = evidenceTimes.length > 0 ? Math.max(...evidenceTimes) : 0;
  const ordered = [...adjudications].sort(
    (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0),
  );
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const adjudication = ordered[index];
    const outcome = String(adjudication.outcome ?? "").toLowerCase();
    // A newer non-permitting adjudication (decline, hold, reviewed) supersedes
    // any older permitting outcome rather than falling through to it.
    if (!ADJUDICATION_PERMITTING_OUTCOMES.has(outcome)) return null;
    const createdAt = Date.parse(adjudication.createdAt);
    const hasGateList = Array.isArray(adjudication.resolvedGateIds);
    // Allow same-millisecond adjudications only when explicit gate IDs are recorded.
    if (
      !Number.isFinite(createdAt) ||
      createdAt < latestEvidenceAt ||
      (createdAt === latestEvidenceAt && !hasGateList)
    ) {
      break;
    }
    const resolvedCards = new Set(adjudication.resolvedScorecardIds ?? []);
    let coversAll = true;
    for (const id of activeIds) {
      if (!resolvedCards.has(id)) {
        coversAll = false;
        break;
      }
    }
    if (coversAll && unresolvedGateIds.size > 0 && hasGateList) {
      const resolvedGates = new Set(adjudication.resolvedGateIds);
      for (const id of unresolvedGateIds) {
        if (!resolvedGates.has(id)) {
          coversAll = false;
          break;
        }
      }
    }
    if (coversAll) return adjudication;
  }
  return null;
}

/**
 * Evaluates all runs for an application so a confirmed or open critical gate
 * (even on a cancelled run) or adjudication requirement on a secondary run
 * can never be masked by another clean run.
 */
async function evaluateApplicationRuns(rec, applicationId) {
  const runs = await rec.listRunsByApplication(applicationId);
  let primary = null;
  const unresolvedConfirmed = [];
  const unresolvedOpen = [];
  const unresolvedRunFlags = [];
  for (const run of runs) {
    const gates = await rec.listGates(run.id);
    const confirmed = gates.filter((gate) => gate.status === "confirmed");
    const open = gates.filter((gate) => gate.status === "open");
    if (run.status === "cancelled") {
      if (confirmed.length > 0) unresolvedConfirmed.push(...confirmed);
      if (open.length > 0) {
        unresolvedOpen.push(...open);
        for (const gate of open) {
          unresolvedRunFlags.push({
            code: "open_critical_gate",
            gate: gate.code,
            detail: `Critical gate ${gate.code} is still open on a cancelled run and must be resolved before hiring decisions.`,
          });
        }
      }
      continue;
    }
    const cards = await rec.listScorecards(run.id, { activeOnly: true });
    const adjudications = await rec.listAdjudications(run.id);
    const adjudication = findFreshAdjudication({ adjudications, cards, gates });
    if (confirmed.length > 0 && !adjudication) {
      unresolvedConfirmed.push(...confirmed);
    }
    if (open.length > 0 && !adjudication) {
      unresolvedOpen.push(...open);
      for (const gate of open) {
        unresolvedRunFlags.push({
          code: "open_critical_gate",
          gate: gate.code,
          detail: `Critical gate ${gate.code} is still open and must be resolved before hiring decisions.`,
        });
      }
    }
    if (cards.length === 0) continue;
    const rubric = await rec.findRubricById(run.rubricVersionId);
    const summary = summarizeRun({
      scorecards: cards,
      gates,
      rubric: rubric ? { criteria: rubric.criteria, bands: rubric.bands } : null,
    });
    if (!adjudication && summary.requiresAdjudication) {
      unresolvedRunFlags.push(...summary.flags);
    }
    if (!primary) {
      primary = { run, cards, gates, confirmed, summary, adjudication };
    }
  }
  if (!primary) {
    if (unresolvedConfirmed.length > 0 || unresolvedOpen.length > 0) {
      return {
        run: null,
        cards: [],
        gates: [...unresolvedConfirmed, ...unresolvedOpen],
        confirmed: unresolvedConfirmed,
        unresolvedConfirmed,
        unresolvedOpen,
        unresolvedRunFlags,
        summary: { requiresAdjudication: true, flags: unresolvedRunFlags },
        adjudication: null,
      };
    }
    return null;
  }
  return {
    ...primary,
    unresolvedConfirmed,
    unresolvedOpen,
    unresolvedRunFlags,
  };
}

/** Returns a 409 payload when a hire decision or offer is blocked, else null. */
function decisionBlock(evaluated) {
  if (!evaluated || !evaluated.run) {
    if (evaluated?.unresolvedConfirmed?.length > 0) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "critical_gate_confirmed",
          gates: evaluated.unresolvedConfirmed.map((gate) => gate.code),
        },
      };
    }
    if (evaluated?.unresolvedRunFlags?.length > 0) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "adjudication_required",
          flags: evaluated.unresolvedRunFlags.map((flag) => flag.code),
        },
      };
    }
    return { status: 409, body: { ok: false, error: "evaluation_required" } };
  }
  const confirmed = evaluated.unresolvedConfirmed ?? (evaluated.adjudication ? [] : evaluated.confirmed);
  if (confirmed.length > 0) {
    return {
      status: 409,
      body: {
        ok: false,
        error: "critical_gate_confirmed",
        gates: confirmed.map((gate) => gate.code),
      },
    };
  }
  const flags =
    evaluated.unresolvedRunFlags ??
    (!evaluated.adjudication && evaluated.summary.requiresAdjudication
      ? evaluated.summary.flags
      : []);
  if (flags.length > 0) {
    return {
      status: 409,
      body: {
        ok: false,
        error: "adjudication_required",
        flags: flags.map((flag) => flag.code),
      },
    };
  }
  return null;
}

async function buildRunDetail(rec, runId) {
  const run = await rec.findRunById(runId);
  if (!run) return null;
  const [template, rubric, assignments, active, history, gates, adjudications] =
    await Promise.all([
      rec.findTemplateById(run.templateId),
      rec.findRubricById(run.rubricVersionId),
      rec.listAssignments(runId),
      rec.listScorecards(runId, { activeOnly: true }),
      rec.listScorecards(runId, { activeOnly: false }),
      rec.listGates(runId),
      rec.listAdjudications(runId),
    ]);
  const summary = summarizeRun({
    scorecards: active,
    gates,
    rubric: rubric ? { criteria: rubric.criteria, bands: rubric.bands } : null,
  });
  return {
    run,
    template,
    rubric,
    assignments,
    scorecards: active,
    scorecardHistory: history,
    gates,
    adjudications,
    summary,
  };
}

async function buildApplicationDetail(rec, applicationId) {
  const application = await rec.findApplicationById(applicationId);
  if (!application) return null;
  const vacancy = await rec.findVacancyById(application.vacancyId);
  const artifacts = await rec.listApplicationArtifacts(applicationId);
  const events = await rec.listApplicationEvents(applicationId, {
    includeInternal: true,
  });
  const runs = await rec.listRunsByApplication(applicationId);
  const interviews = await rec.listInterviews(applicationId);
  const interviewDetails = [];
  for (const interview of interviews) {
    interviewDetails.push({
      ...interview,
      feedback: await rec.listFeedback(interview.id),
    });
  }
  return {
    application,
    vacancy: vacancy
      ? { id: vacancy.id, slug: vacancy.slug, title: vacancy.title, status: vacancy.status }
      : null,
    artifacts: artifacts.map((row) => ({
      id: row.id,
      name: row.name,
      size: row.size,
      contentType: row.contentType,
      digest: row.digest,
      createdAt: row.createdAt,
    })),
    events,
    runs: await Promise.all(runs.map((run) => buildRunDetail(rec, run.id))),
    interviews: interviewDetails,
    decisions: await rec.listDecisions(applicationId),
    offers: await rec.listOffers(applicationId),
    communications: await rec.listCommunications(applicationId),
  };
}

async function listVacanciesWithEvents(rec) {
  const vacancies = await rec.listVacancies();
  const result = [];
  for (const vacancy of vacancies) {
    result.push({
      ...vacancy,
      events: await rec.listVacancyEvents(vacancy.id),
    });
  }
  return result;
}

async function handleMe(request, deps) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const auth = await authorize(request, deps);
  if (auth.denied) return auth.denied;
  return json(200, {
    ok: true,
    actor: auth.actor,
    permissions: permissionsFor(auth.actor.role),
  });
}

async function handleOverview(request, deps) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const auth = await authorize(request, deps, "read");
  if (auth.denied) return auth.denied;
  const now = deps.now;
  const [vacancyCounts, applicationCounts, runCounts, offerCounts, total, attention] =
    await Promise.all([
      deps.rec.countVacanciesByStatus(),
      deps.rec.countApplicationsByStatus(),
      deps.rec.countRunsByStatus(),
      deps.rec.countOffersByStatus(),
      deps.rec.countApplications(),
      deps.rec.countAttentionApplications(
        new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(),
      ),
    ]);
  return json(200, {
    ok: true,
    vacancies: {
      active: vacancyCounts.published ?? 0,
      draft: vacancyCounts.draft ?? 0,
      pendingApproval: vacancyCounts.pending_approval ?? 0,
      paused: vacancyCounts.paused ?? 0,
      closed: vacancyCounts.closed ?? 0,
      archived: vacancyCounts.archived ?? 0,
      byStatus: vacancyCounts,
    },
    applications: {
      total,
      byStatus: applicationCounts,
      awaitingInitialReview: applicationCounts.under_initial_review ?? 0,
      evidenceReviewsPending:
        (applicationCounts.submitted ?? 0) + (applicationCounts.under_initial_review ?? 0),
      evidenceReview: applicationCounts.evidence_review ?? 0,
      assessmentsInvited:
        (applicationCounts.assessment_invited ?? 0) +
        (applicationCounts.assessment_in_progress ?? 0),
      assessmentsSubmitted: runCounts.submitted ?? 0,
      technicalReviewsPending: applicationCounts.technical_review ?? 0,
      interviewsScheduled: applicationCounts.interview_scheduled ?? 0,
      decisionsPending: applicationCounts.decision_pending ?? 0,
      offersIssued: offerCounts.issued ?? 0,
      onboarding: applicationCounts.onboarding_in_progress ?? 0,
      requiringAttention: attention,
    },
    runs: { byStatus: runCounts },
    offers: { byStatus: offerCounts },
  });
}

async function handleVacancies(request, deps, segments) {
  const action = segments[4] ?? "";
  // GET /api/admin/careers/vacancies
  if (segments.length === 4) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET");
    }
    const auth = await authorize(request, deps, "read");
    if (auth.denied) return auth.denied;
    const vacancies = await listVacanciesWithEvents(deps.rec);
    return json(200, { ok: true, count: vacancies.length, vacancies });
  }
  // POST /api/admin/careers/vacancies
  if (segments.length === 4 && request.method === "POST") return null;
  // POST /api/admin/careers/vacancies/<id> (no action segment)
  if (segments.length === 5) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    if (action === "create") return null;
    const auth = await authorize(request, deps, "vacancy:write");
    if (auth.denied) return auth.denied;
    const id = segments[4];
    if (!UUID_PATTERN.test(id)) return json(400, { ok: false, error: "invalid" });
    const existing = await deps.rec.findVacancyById(id);
    if (!existing) return json(404, { ok: false, error: "not_found" });
    if (existing.status === "archived") {
      return json(409, { ok: false, error: "invalid_transition" });
    }
    if (
      !auth.actor.isOwner &&
      !["draft", "pending_approval"].includes(existing.status)
    ) {
      return json(403, { ok: false, error: "forbidden" });
    }
    if (
      auth.actor.isOwner &&
      !["draft", "pending_approval"].includes(existing.status)
    ) {
      // Editing an approved/paused vacancy is an owner action; keep the
      // version history through the audit event.
      if (existing.status === "published" || existing.status === "paused") {
        // allowed below
      }
    }
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const expectedVersion = Number(read.body.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion !== existing.version) {
      return json(409, { ok: false, error: "version_conflict", currentVersion: existing.version });
    }
    const { fields, values } = validateVacancyBody(read.body);
    if (!values) return json(400, { ok: false, error: "invalid", fields });
    const nowIso = new Date(deps.now).toISOString();
    const updated = await deps.rec.updateVacancy(
      id,
      existing.version,
      values,
      auth.actor.email,
      nowIso,
    );
    if (!updated) {
      return json(409, { ok: false, error: "version_conflict", currentVersion: existing.version });
    }
    await audit(deps, auth.actor, "vacancy_updated", "vacancy", updated.slug, {
      version: updated.version,
      status: updated.status,
    });
    return json(200, { ok: true, vacancy: updated });
  }
  // POST /api/admin/careers/vacancies/<id>/transition
  if (segments.length === 6 && action && segments[5] === "transition") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const id = segments[4];
    if (!UUID_PATTERN.test(id)) return json(400, { ok: false, error: "invalid" });
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const transitionName = cleanString(read.body.action);
    const definition = Object.hasOwn(VACANCY_TRANSITIONS, transitionName)
      ? VACANCY_TRANSITIONS[transitionName]
      : undefined;
    if (!definition) return json(400, { ok: false, error: "invalid" });
    const auth = await authorize(request, deps, definition.permission);
    if (auth.denied) return auth.denied;
    const vacancy = await deps.rec.findVacancyById(id);
    if (!vacancy) return json(404, { ok: false, error: "not_found" });
    if (!definition.from.includes(vacancy.status)) {
      return json(409, { ok: false, error: "invalid_transition", from: vacancy.status });
    }
    if (
      (transitionName === "approve" || transitionName === "resume") &&
      vacancy.compensationConfirmed === true &&
      (vacancy.compensationAmount === null || !vacancy.compensationCurrency)
    ) {
      return json(400, { ok: false, error: "invalid_compensation" });
    }
    const note = cleanString(read.body.note).slice(0, 1000);
    const nowIso = new Date(deps.now).toISOString();
    const publishedAt =
      definition.to === "published" ? (vacancy.publishedAt ?? nowIso) : null;
    const updatedVacancy = await deps.rec.updateVacancyStatus(
      id,
      definition.to,
      publishedAt,
      auth.actor.email,
      nowIso,
      { expectedStatus: vacancy.status },
    );
    if (!updatedVacancy) {
      return json(409, { ok: false, error: "conflict" });
    }
    await deps.rec.insertVacancyEvent({
      id: crypto.randomUUID(),
      vacancyId: id,
      action: transitionName,
      fromStatus: vacancy.status,
      toStatus: definition.to,
      actorEmail: auth.actor.email,
      note: note || null,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "vacancy_transition", "vacancy", vacancy.slug, {
      action: transitionName,
      from: vacancy.status,
      to: definition.to,
    });
    const updated = await deps.rec.findVacancyById(id);
    return json(200, { ok: true, vacancy: updated });
  }
  return null;
}

async function createVacancy(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "vacancy:write");
  if (auth.denied) return auth.denied;
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const { fields, values } = validateVacancyBody(read.body);
  if (!values) return json(400, { ok: false, error: "invalid", fields });
  const slug = cleanString(read.body.slug) || slugify(values.title);
  if (!SLUG_PATTERN.test(slug)) {
    return json(400, { ok: false, error: "invalid", fields: { slug: "Invalid slug." } });
  }
  if (await deps.rec.findVacancyBySlug(slug)) {
    return json(409, { ok: false, error: "slug_taken" });
  }
  let code = cleanString(read.body.code).toUpperCase().replace(/[^A-Z]/g, "");
  if (!code) {
    code = slug
      .split("-")
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase()
      .slice(0, 4);
  }
  if (!/^[A-Z]{2,5}$/.test(code)) {
    return json(400, { ok: false, error: "invalid", fields: { code: "Use 2-5 letters." } });
  }
  const nowIso = new Date(deps.now).toISOString();
  const id = crypto.randomUUID();
  await deps.rec.insertVacancy({
    id,
    slug,
    code,
    ...values,
    createdBy: auth.actor.email,
    createdAt: nowIso,
  });
  await deps.rec.insertVacancyEvent({
    id: crypto.randomUUID(),
    vacancyId: id,
    action: "created",
    fromStatus: null,
    toStatus: "draft",
    actorEmail: auth.actor.email,
    note: null,
    createdAt: nowIso,
  });
  await audit(deps, auth.actor, "vacancy_created", "vacancy", slug, { status: "draft" });
  const vacancy = await deps.rec.findVacancyById(id);
  return json(201, { ok: true, vacancy });
}

async function handleRubrics(request, deps, segments) {
  if (segments.length === 4) {
    if (request.method === "GET" || request.method === "HEAD") {
      const auth = await authorize(request, deps, "read");
      if (auth.denied) return auth.denied;
      const rubrics = await deps.rec.listRubrics();
      return json(200, { ok: true, rubrics });
    }
    if (request.method === "POST") {
      const auth = await authorize(request, deps, "rubric:manage");
      if (auth.denied) return auth.denied;
      const read = await readJsonBody(request);
      if (read.error) return read.error;
      const version = Number(read.body.version);
      if (!Number.isInteger(version) || version < 1) {
        return json(400, { ok: false, error: "invalid_version" });
      }
      const criteria = Array.isArray(read.body.criteria) ? read.body.criteria : [];
      if (
        read.body.bands !== undefined &&
        (!Array.isArray(read.body.bands) || read.body.bands.length === 0)
      ) {
        return json(400, {
          ok: false,
          error: "invalid_rubric",
          details: ["Provide a non-empty bands array or omit bands to use defaults."],
        });
      }
      const bands = normalizeBands(read.body.bands);
      const checked = validateRubric(criteria, bands);
      if (!checked.ok) {
        return json(400, { ok: false, error: "invalid_rubric", details: checked.errors });
      }
      const roleFamily = cleanString(read.body.roleFamily) || "general";
      if (!/^[a-z0-9_-]{2,40}$/.test(roleFamily)) {
        return json(400, { ok: false, error: "invalid_role_family" });
      }
      const id = crypto.randomUUID();
      const nowIso = new Date(deps.now).toISOString();
      try {
        await deps.rec.insertRubric({
          id,
          version,
          roleFamily,
          criteria: criteria.map((item) => ({
            key: item.key.trim(),
            label: item.label.trim(),
            weight: item.weight,
          })),
          bands,
          createdBy: auth.actor.email,
          createdAt: nowIso,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/UNIQUE/i.test(message)) {
          return json(409, { ok: false, error: "version_exists" });
        }
        throw error;
      }
      await audit(deps, auth.actor, "rubric_created", "rubric", String(version), {
        roleFamily,
      });
      return json(201, { ok: true, rubric: await deps.rec.findRubricById(id) });
    }
    return methodNotAllowed("GET, POST");
  }
  if (segments.length === 6 && segments[5] === "publish") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "rubric:manage");
    if (auth.denied) return auth.denied;
    const id = segments[4];
    if (!UUID_PATTERN.test(id) && id !== "rubric-v1") {
      return json(400, { ok: false, error: "invalid" });
    }
    const existing = await deps.rec.findRubricById(id);
    if (!existing) return json(404, { ok: false, error: "not_found" });
    if (existing.status === "published") {
      return json(409, { ok: false, error: "already_published" });
    }
    const published = await deps.rec.publishRubric(
      id,
      auth.actor.email,
      new Date(deps.now).toISOString(),
    );
    await audit(deps, auth.actor, "rubric_published", "rubric", String(existing.version), {
      roleFamily: existing.roleFamily,
    });
    return json(200, { ok: true, rubric: published });
  }
  return null;
}

async function handleTemplates(request, deps, segments) {
  if (segments.length === 4) {
    if (request.method === "GET" || request.method === "HEAD") {
      const auth = await authorize(request, deps, "read");
      if (auth.denied) return auth.denied;
      const templates = await deps.rec.listTemplates();
      return json(200, { ok: true, templates });
    }
    if (request.method === "POST") {
      const auth = await authorize(request, deps, "template:manage");
      if (auth.denied) return auth.denied;
      const read = await readJsonBody(request);
      if (read.error) return read.error;
      const fields = {};
      const body = read.body;
      const route = cleanString(body.route);
      if (!ASSESSMENT_ROUTES.includes(route)) fields.route = "Choose a supported route.";
      const key = cleanString(body.key);
      if (!KEY_PATTERN.test(key)) fields.key = "Use lowercase letters, digits and hyphens.";
      const title = cleanString(body.title);
      if (title.length < 3 || title.length > 160) fields.title = "Enter a title.";
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 1) fields.version = "Use a whole number.";
      const scope = cleanString(body.scope);
      if (scope.length < 20 || scope.length > 4000) fields.scope = "Describe the scope.";
      const rules = cleanString(body.rules);
      if (rules.length < 20 || rules.length > 4000) fields.rules = "Describe the rules.";
      const listNames = [
        "workflows",
        "acceptanceCriteria",
        "technicalExpectations",
        "securityExpectations",
        "requiredArtifacts",
      ];
      const values = {};
      for (const name of listNames) {
        const checked = validateStringList(body[name], { maxItems: 30, itemMax: 800 });
        if (!checked.ok || checked.list.length < 1) {
          fields[name] = "Add at least one item (one per line).";
        } else {
          values[name] = checked.list;
        }
      }
      if (Object.keys(fields).length > 0) {
        return json(400, { ok: false, error: "invalid", fields });
      }
      const id = crypto.randomUUID();
      const nowIso = new Date(deps.now).toISOString();
      try {
        await deps.rec.insertTemplate({
          id,
          route,
          key,
          title,
          version,
          scope,
          rules,
          ...values,
          createdBy: auth.actor.email,
          createdAt: nowIso,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/UNIQUE/i.test(message)) return json(409, { ok: false, error: "key_exists" });
        throw error;
      }
      await audit(deps, auth.actor, "template_created", "template", key, { route, version });
      return json(201, { ok: true, template: await deps.rec.findTemplateById(id) });
    }
    return methodNotAllowed("GET, POST");
  }
  if (segments.length === 6 && segments[5] === "publish") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "template:manage");
    if (auth.denied) return auth.denied;
    const id = segments[4];
    const existing = UUID_PATTERN.test(id) ? await deps.rec.findTemplateById(id) : null;
    if (!existing) return json(404, { ok: false, error: "not_found" });
    if (existing.status === "published") {
      return json(409, { ok: false, error: "already_published" });
    }
    const published = await deps.rec.publishTemplate(
      id,
      auth.actor.email,
      new Date(deps.now).toISOString(),
    );
    await audit(deps, auth.actor, "template_published", "template", existing.key, {
      route: existing.route,
      version: existing.version,
    });
    return json(200, { ok: true, template: published });
  }
  return null;
}

async function handleApplications(request, deps, url, segments) {
  if (segments.length === 4) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET");
    }
    const auth = await authorize(request, deps, "application:read");
    if (auth.denied) return auth.denied;
    const status = cleanString(url.searchParams.get("status"));
    if (status && !APPLICATION_STATUSES.includes(status)) {
      return json(400, { ok: false, error: "invalid_status" });
    }
    const vacancyId = cleanString(url.searchParams.get("vacancyId"));
    if (vacancyId && !UUID_PATTERN.test(vacancyId)) {
      return json(400, { ok: false, error: "invalid_vacancy" });
    }
    const q = cleanString(url.searchParams.get("q")).slice(0, 100);
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? 50) || 50)));
    const offset = Math.min(1_000_000, Math.max(0, Math.trunc(Number(url.searchParams.get("offset") ?? 0) || 0)));
    const listed = await deps.rec.listApplications({
      status: status || undefined,
      vacancyId: vacancyId || undefined,
      q: q || undefined,
      limit,
      offset,
    });
    const vacancies = await deps.rec.listVacancies();
    const titleById = new Map(vacancies.map((v) => [v.id, v.title]));
    const applications = [];
    for (const row of listed.rows) {
      const artifacts = await deps.rec.listApplicationArtifacts(row.id);
      applications.push({
        id: row.id,
        reference: row.reference,
        vacancyId: row.vacancyId,
        vacancyTitle: titleById.get(row.vacancyId) ?? null,
        fullName: row.fullName,
        email: row.email,
        status: row.status,
        stageLabel: STAGE_LABELS[row.status] ?? row.status,
        assessmentRoute: row.assessmentRoute,
        artifactCount: artifacts.length,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    return json(200, {
      ok: true,
      count: applications.length,
      total: listed.total,
      offset,
      applications,
    });
  }

  const id = segments[4];
  if (!UUID_PATTERN.test(id)) return json(400, { ok: false, error: "invalid" });

  if (segments.length === 5) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET");
    }
    const auth = await authorize(request, deps, "application:read");
    if (auth.denied) return auth.denied;
    const detail = await buildApplicationDetail(deps.rec, id);
    if (!detail) return json(404, { ok: false, error: "not_found" });
    return json(200, { ok: true, ...detail });
  }

  const action = segments[5];
  if (segments.length !== 6) return null;

  if (action === "transition") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "application:read");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const target = cleanString(read.body.status);
    if (!APPLICATION_STATUSES.includes(target)) {
      return json(400, { ok: false, error: "invalid_status" });
    }
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    const allowed = APPLICATION_TRANSITIONS[application.status] ?? [];
    if (!allowed.includes(target)) {
      return json(409, {
        ok: false,
        error: "invalid_transition",
        from: application.status,
        allowed,
      });
    }
    if (["offer", "offer_accepted", "offer_declined"].includes(target)) {
      return json(409, { ok: false, error: "use_offers_endpoint" });
    }
    const needed =
      application.status === "hold" && target !== "withdrawn"
        ? "application:decision"
        : (TRANSITION_PERMISSIONS[target] ?? "application:transition");
    if (!hasPermission(auth.actor.role, needed)) {
      return json(403, { ok: false, error: "forbidden" });
    }
    const note = cleanString(read.body.note).slice(0, 1000);
    const internalNote = cleanString(read.body.internalNote).slice(0, 2000);
    const nowIso = new Date(deps.now).toISOString();
    const transitioned = await deps.rec.updateApplicationStatus(id, target, nowIso, {
      expectedStatus: application.status,
    });
    if (!transitioned) {
      return json(409, { ok: false, error: "conflict" });
    }
    await deps.rec.insertApplicationEvent({
      id: crypto.randomUUID(),
      applicationId: id,
      action: "status_changed",
      fromStatus: application.status,
      toStatus: target,
      actorType: auth.actor.role,
      actorEmail: auth.actor.email,
      note: note || null,
      internalNote: internalNote || null,
      candidateVisible: true,
      createdAt: nowIso,
    });
    await recordStatusCommunication(deps.rec, id, target, auth.actor.email, nowIso);
    await audit(deps, auth.actor, "application_transition", "application", application.reference, {
      from: application.status,
      to: target,
    });
    return json(200, { ok: true, id, status: target, stageLabel: STAGE_LABELS[target] ?? target });
  }

  if (action === "assessment") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "assessment:write");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    if (!["evidence_review", "assessment_invited", "hold"].includes(application.status)) {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const route = cleanString(read.body.route) || application.assessmentRoute || "existing_product";
    if (!ASSESSMENT_ROUTES.includes(route)) {
      return json(400, { ok: false, error: "invalid_route" });
    }
    let template = null;
    const templateId = cleanString(read.body.templateId);
    if (templateId) {
      if (!UUID_PATTERN.test(templateId)) {
        return json(400, { ok: false, error: "invalid_template" });
      }
      template = await deps.rec.findTemplateById(templateId);
      if (!template || template.status !== "published" || template.route !== route) {
        return json(400, { ok: false, error: "invalid_template" });
      }
    } else {
      template = await deps.rec.findPublishedTemplateByRoute(route);
      if (!template) return json(400, { ok: false, error: "invalid_template" });
    }
    const rubric = await deps.rec.findPublishedRubric("general");
    if (!rubric) return json(400, { ok: false, error: "rubric_unavailable" });
    let dueAt = null;
    const dueRaw = cleanString(read.body.dueAt);
    if (dueRaw) {
      const parsed = new Date(dueRaw);
      if (Number.isNaN(parsed.getTime())) {
        return json(400, { ok: false, error: "invalid_due_at" });
      }
      dueAt = parsed.toISOString();
    }
    const nowIso = new Date(deps.now).toISOString();
    if (application.status !== "assessment_invited") {
      const allowed = APPLICATION_TRANSITIONS[application.status] ?? [];
      if (!allowed.includes("assessment_invited")) {
        return json(409, { ok: false, error: "invalid_transition", from: application.status });
      }
      await deps.rec.updateApplicationStatus(id, "assessment_invited", nowIso);
      await deps.rec.insertApplicationEvent({
        id: crypto.randomUUID(),
        applicationId: id,
        action: "assessment_invited",
        fromStatus: application.status,
        toStatus: "assessment_invited",
        actorType: auth.actor.role,
        actorEmail: auth.actor.email,
        note: "Assessment invitation issued.",
        internalNote: null,
        candidateVisible: true,
        createdAt: nowIso,
      });
      await recordStatusCommunication(
        deps.rec,
        id,
        "assessment_invited",
        auth.actor.email,
        nowIso,
      );
    }
    const runId = crypto.randomUUID();
    await deps.rec.insertRun({
      id: runId,
      applicationId: id,
      templateId: template.id,
      rubricVersionId: rubric.id,
      route,
      status: "invited",
      invitedBy: auth.actor.email,
      invitedAt: nowIso,
      dueAt,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "assessment_invited", "application", application.reference, {
      runId,
      templateId: template.id,
      rubricVersionId: rubric.id,
    });
    return json(201, { ok: true, run: await buildRunDetail(deps.rec, runId) });
  }

  if (action === "interviews") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "interview:write");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    if (!["technical_review", "interview_scheduled", "interview_completed"].includes(application.status)) {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const stage = cleanString(read.body.stage).slice(0, 80);
    if (stage.length < 2) return json(400, { ok: false, error: "invalid", fields: { stage: "Required." } });
    const interviewerEmail = cleanString(read.body.interviewerEmail).toLowerCase();
    if (!EMAIL_PATTERN.test(interviewerEmail)) {
      return json(400, { ok: false, error: "invalid", fields: { interviewerEmail: "Enter a valid email." } });
    }
    let scheduledAt = null;
    const scheduledRaw = cleanString(read.body.scheduledAt);
    if (scheduledRaw) {
      const parsed = new Date(scheduledRaw);
      if (Number.isNaN(parsed.getTime())) {
        return json(400, { ok: false, error: "invalid_scheduled_at" });
      }
      scheduledAt = parsed.toISOString();
    }
    const nowIso = new Date(deps.now).toISOString();
    const interviewId = crypto.randomUUID();
    await deps.rec.insertInterview({
      id: interviewId,
      applicationId: id,
      stage,
      scheduledAt,
      interviewerEmail,
      createdAt: nowIso,
    });
    if (application.status === "technical_review") {
      await deps.rec.updateApplicationStatus(id, "interview_scheduled", nowIso);
      await deps.rec.insertApplicationEvent({
        id: crypto.randomUUID(),
        applicationId: id,
        action: "interview_scheduled",
        fromStatus: application.status,
        toStatus: "interview_scheduled",
        actorType: auth.actor.role,
        actorEmail: auth.actor.email,
        note: `Interview scheduled: ${stage}`,
        internalNote: null,
        candidateVisible: true,
        createdAt: nowIso,
      });
      await recordStatusCommunication(
        deps.rec,
        id,
        "interview_scheduled",
        auth.actor.email,
        nowIso,
      );
    }
    await audit(deps, auth.actor, "interview_scheduled", "application", application.reference, {
      interviewId,
      stage,
    });
    return json(201, {
      ok: true,
      interview: await deps.rec.findInterviewById(interviewId),
    });
  }

  if (action === "decisions") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "application:decision");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    if (!["technical_review", "interview_completed", "decision_pending", "hold"].includes(application.status)) {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const recommendation = cleanString(read.body.recommendation);
    if (!["hire", "reject", "hold"].includes(recommendation)) {
      return json(400, { ok: false, error: "invalid_recommendation" });
    }
    const rationale = cleanString(read.body.rationale);
    if (rationale.length < 20 || rationale.length > 4000) {
      return json(400, { ok: false, error: "invalid", fields: { rationale: "Give at least 20 characters of rationale." } });
    }
    const evaluated = await evaluateApplicationRuns(deps.rec, id);
    if (!evaluated) {
      return json(409, { ok: false, error: "evaluation_required" });
    }
    if (recommendation === "hire") {
      const blocked = decisionBlock(evaluated);
      if (blocked) return json(blocked.status, blocked.body);
    }
    const nowIso = new Date(deps.now).toISOString();
    const decisionId = crypto.randomUUID();
    await deps.rec.insertDecision({
      id: decisionId,
      applicationId: id,
      recommendation,
      rationale,
      approverEmail: auth.actor.email,
      createdAt: nowIso,
    });
    if (application.status !== "decision_pending") {
      await deps.rec.updateApplicationStatus(id, "decision_pending", nowIso);
    }
    await deps.rec.insertApplicationEvent({
      id: crypto.randomUUID(),
      applicationId: id,
      action: "decision_recorded",
      fromStatus: application.status,
      toStatus: "decision_pending",
      actorType: auth.actor.role,
      actorEmail: auth.actor.email,
      note: `Decision recorded: ${recommendation}`,
      internalNote: rationale,
      candidateVisible: false,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "decision_recorded", "application", application.reference, {
      recommendation,
      runId: evaluated.run?.id ?? null,
    });
    return json(201, {
      ok: true,
      decision: (await deps.rec.listDecisions(id)).find((row) => row.id === decisionId),
    });
  }

  if (action === "offers") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "application:decision");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    if (!["decision_pending", "offer"].includes(application.status)) {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const decisions = await deps.rec.listDecisions(id);
    const latestDecision = decisions[decisions.length - 1] ?? null;
    if (!latestDecision || latestDecision.recommendation !== "hire") {
      return json(409, { ok: false, error: "hire_decision_required" });
    }
    const evaluatedForOffer = await evaluateApplicationRuns(deps.rec, id);
    const blockedOffer = decisionBlock(evaluatedForOffer);
    if (blockedOffer) return json(blockedOffer.status, blockedOffer.body);
    const amountRaw = read.body.compensationAmount;
    let compensationAmount = null;
    if (amountRaw !== null && amountRaw !== undefined && amountRaw !== "") {
      if (
        typeof amountRaw !== "number" ||
        !Number.isInteger(amountRaw) ||
        amountRaw < 0 ||
        amountRaw > 1_000_000_000
      ) {
        return json(400, { ok: false, error: "invalid_compensation" });
      }
      compensationAmount = amountRaw;
    }
    const currency = cleanString(read.body.compensationCurrency).toUpperCase() || null;
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      return json(400, { ok: false, error: "invalid_compensation" });
    }
    const engagementType = cleanString(read.body.engagementType).slice(0, 100) || null;
    const existing = await deps.rec.listOffers(id);
    const version = existing.reduce((max, offer) => Math.max(max, offer.version), 0) + 1;
    const nowIso = new Date(deps.now).toISOString();
    const offerId = crypto.randomUUID();
    await deps.rec.insertOffer({
      id: offerId,
      applicationId: id,
      version,
      compensationAmount,
      compensationCurrency: currency,
      engagementType,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "offer_created", "application", application.reference, {
      offerId,
      version,
    });
    return json(201, { ok: true, offer: await deps.rec.findOfferById(offerId) });
  }

  if (action === "erase") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "application:delete");
    if (auth.denied) return auth.denied;
    const application = await deps.rec.findApplicationById(id);
    if (!application) return json(404, { ok: false, error: "not_found" });
    const artifacts = await deps.rec.listApplicationArtifacts(id);
    if (artifacts.length > 0 && !deps.attachments) {
      return json(503, { ok: false, error: "unavailable" });
    }
    // Objects are removed first and object deletion is idempotent, so a failed
    // database step leaves every row intact and a retry is safe. The rows are
    // removed in one atomic batch; a failure rolls the batch back.
    for (const artifact of artifacts) {
      try {
        await deps.attachments.delete(artifact.objectKey);
      } catch {
        return json(503, {
          ok: false,
          error: "erasure_incomplete",
          stage: "objects",
          retryable: true,
        });
      }
    }
    let deleted;
    try {
      deleted = await deps.rec.deleteApplication(id, new Date(deps.now).toISOString());
    } catch {
      return json(503, {
        ok: false,
        error: "erasure_incomplete",
        stage: "database",
        retryable: true,
      });
    }
    if (!deleted) return json(404, { ok: false, error: "not_found" });
    await audit(deps, auth.actor, "application_erased", "application", application.reference, {
      artifacts: artifacts.length,
    });
    return json(200, {
      ok: true,
      status: "erased",
      reference: application.reference,
      artifacts: artifacts.length,
    });
  }

  return null;
}

function cookieSafeFileName(name) {
  const cleaned = String(name ?? "attachment")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff"\\;/]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "attachment";
}

function asciiFallbackFileName(name) {
  const ascii = name
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\;/]/g, "")
    .trim();
  return ascii || "attachment";
}

async function handleArtifactFile(request, deps, artifactId) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const auth = await authorize(request, deps, "application:read");
  if (auth.denied) return auth.denied;
  if (!UUID_PATTERN.test(artifactId)) {
    return json(400, { ok: false, error: "invalid" });
  }
  if (!deps.attachments) return json(503, { ok: false, error: "unavailable" });
  const artifact = await deps.rec.findApplicationArtifact(artifactId);
  if (!artifact) return json(404, { ok: false, error: "not_found" });
  const inline = new URL(request.url).searchParams.get("inline") === "1";
  if (inline && !PREVIEWABLE_TYPES.has(artifact.contentType)) {
    return json(400, { ok: false, error: "not_previewable" });
  }
  let body = null;
  let actualLength = null;
  const object = await deps.attachments.get(artifact.objectKey);
  if (object) {
    body = object.body;
    if (Number.isFinite(Number(object.size)) && Number(object.size) >= 0) {
      actualLength = Number(object.size);
    }
  } else if (deps.mirror) {
    try {
      const mirrored = await deps.mirror.getObject(artifact.objectKey);
      if (mirrored) {
        body = mirrored.body;
        const headerLen = mirrored.headers?.get?.("content-length");
        if (headerLen !== null && headerLen !== undefined && /^\d+$/.test(headerLen.trim())) {
          actualLength = Number(headerLen.trim());
        } else if (Number.isFinite(Number(mirrored.size)) && Number(mirrored.size) >= 0) {
          actualLength = Number(mirrored.size);
        }
      }
    } catch {
      body = null;
    }
  }
  if (!body) return json(404, { ok: false, error: "not_found" });
  await audit(deps, auth.actor, "artifact_accessed", "application", artifact.applicationId, {
    artifactId: artifact.id,
    inline,
  });
  const safeName = cookieSafeFileName(artifact.name);
  const asciiName = asciiFallbackFileName(safeName);
  const disposition = inline ? "inline" : "attachment";
  const headers = {
    "content-type": artifact.contentType,
    "content-disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    ...BASE_HEADERS,
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (actualLength !== null) {
    headers["content-length"] = String(actualLength);
  }
  return new Response(body, { headers });
}

async function handleRuns(request, deps, segments) {
  const runId = segments[4];
  if (!UUID_PATTERN.test(runId)) return json(400, { ok: false, error: "invalid" });
  if (segments.length === 5) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET");
    }
    const auth = await authorize(request, deps, "application:read");
    if (auth.denied) return auth.denied;
    const detail = await buildRunDetail(deps.rec, runId);
    if (!detail) return json(404, { ok: false, error: "not_found" });
    return json(200, { ok: true, ...detail });
  }
  const action = segments[5];
  if (segments.length !== 6) return null;
  if (request.method !== "POST") return methodNotAllowed("POST");

  if (action === "status") {
    const auth = await authorize(request, deps, "assessment:write");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const run = await deps.rec.findRunById(runId);
    if (!run) return json(404, { ok: false, error: "not_found" });
    const target = cleanString(read.body.status);
    if (!(RUN_TRANSITIONS[run.status] ?? []).includes(target)) {
      return json(409, {
        ok: false,
        error: "invalid_transition",
        from: run.status,
        allowed: RUN_TRANSITIONS[run.status] ?? [],
      });
    }
    if (target === "cancelled") {
      const gates = await deps.rec.listGates(runId);
      const activeGates = gates.filter((g) => g.status === "open" || g.status === "confirmed");
      if (activeGates.length > 0 && !auth.actor.isOwner) {
        return json(403, { ok: false, error: "forbidden" });
      }
      if (activeGates.length > 0) {
        return json(409, {
          ok: false,
          error: "active_gates_present",
          gates: activeGates.map((g) => g.code),
        });
      }
    }
    const nowIso = new Date(deps.now).toISOString();
    const fields = { status: target };
    if (target === "submitted") {
      const summary = cleanString(read.body.submissionSummary).slice(0, 4000);
      if (summary.length < 5) {
        return json(400, {
          ok: false,
          error: "invalid",
          fields: { submissionSummary: "Describe the submission." },
        });
      }
      fields.submissionSummary = summary;
      fields.submittedAt = nowIso;
    }
    if (target === "completed") fields.completedAt = nowIso;
    const updatedRun = await deps.rec.updateRun(runId, fields, nowIso, { expectedStatus: run.status });
    if (!updatedRun) {
      return json(409, { ok: false, error: "conflict" });
    }
    if (target === "submitted") {
      const application = await deps.rec.findApplicationById(run.applicationId);
      if (
        application &&
        ["assessment_invited", "assessment_in_progress"].includes(application.status)
      ) {
        await deps.rec.updateApplicationStatus(application.id, "assessment_submitted", nowIso);
        await deps.rec.insertApplicationEvent({
          id: crypto.randomUUID(),
          applicationId: application.id,
          action: "assessment_submitted",
          fromStatus: application.status,
          toStatus: "assessment_submitted",
          actorType: auth.actor.role,
          actorEmail: auth.actor.email,
          note: "Assessment submitted.",
          internalNote: null,
          candidateVisible: true,
          createdAt: nowIso,
        });
      }
    }
    await audit(deps, auth.actor, "run_status_changed", "run", runId, {
      from: run.status,
      to: target,
    });
    return json(200, { ok: true, run: await buildRunDetail(deps.rec, runId) });
  }

  if (action === "assignments") {
    const auth = await authorize(request, deps, "reviewer:assign");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const run = await deps.rec.findRunById(runId);
    if (!run) return json(404, { ok: false, error: "not_found" });
    const reviewerEmail = cleanString(read.body.reviewerEmail).toLowerCase();
    if (!EMAIL_PATTERN.test(reviewerEmail)) {
      return json(400, { ok: false, error: "invalid_reviewer" });
    }
    const assignmentRole = cleanString(read.body.assignmentRole) || "reviewer";
    if (!["reviewer", "adjudicator"].includes(assignmentRole)) {
      return json(400, { ok: false, error: "invalid_assignment_role" });
    }
    if (reviewerEmail !== deps.adminAuth.ownerEmail) {
      const staff = await deps.rec.findStaffByEmail(reviewerEmail);
      if (
        !staff ||
        staff.status !== "active" ||
        !["owner", "editor"].includes(staff.role)
      ) {
        return json(400, { ok: false, error: "reviewer_not_staff" });
      }
    }
    try {
      await deps.rec.insertAssignment({
        id: crypto.randomUUID(),
        runId,
        reviewerEmail,
        assignmentRole,
        assignedBy: auth.actor.email,
        assignedAt: new Date(deps.now).toISOString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/UNIQUE/i.test(message)) {
        return json(409, { ok: false, error: "already_assigned" });
      }
      throw error;
    }
    await audit(deps, auth.actor, "reviewer_assigned", "run", runId, {
      reviewerEmail,
      assignmentRole,
    });
    return json(201, { ok: true, run: await buildRunDetail(deps.rec, runId) });
  }

  if (action === "scorecards") {
    const auth = await authorize(request, deps, "scorecard:write");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const run = await deps.rec.findRunById(runId);
    if (!run) return json(404, { ok: false, error: "not_found" });
    if (!["submitted", "reviewing"].includes(run.status)) {
      return json(409, { ok: false, error: "assessment_not_ready", runStatus: run.status });
    }
    const assignment = await deps.rec.findAssignment(runId, auth.actor.email);
    if (!assignment) {
      return json(403, { ok: false, error: "not_assigned" });
    }
    if (assignment.assignmentRole !== "reviewer") {
      return json(403, { ok: false, error: "reviewer_role_required" });
    }
    const rubric = await deps.rec.findRubricById(run.rubricVersionId);
    if (!rubric) return json(503, { ok: false, error: "rubric_unavailable" });
    const checked = validateScorecardInput({
      ratings: read.body.ratings,
      evidence: read.body.evidence,
      criteria: rubric.criteria,
    });
    if (!checked.ok) {
      return json(400, { ok: false, error: "invalid_scorecard", details: checked.errors });
    }
    const score = weightedScore(checked.ratings, rubric.criteria);
    if (!score.ok) {
      return json(400, { ok: false, error: "invalid_scorecard", details: [score.error] });
    }
    const existing = (await deps.rec.listScorecards(runId, { activeOnly: true })).filter(
      (card) => card.reviewerEmail === auth.actor.email,
    );
    const current = existing[existing.length - 1] ?? null;
    let revision = 1;
    let supersedesId = null;
    const amendsId = cleanString(read.body.amendsId);
    if (amendsId) {
      if (current && current.id !== amendsId) {
        return json(409, { ok: false, error: "amendment_conflict", currentScorecardId: current.id });
      }
      const previous = UUID_PATTERN.test(amendsId)
        ? await deps.rec.findScorecardById(amendsId)
        : null;
      if (
        !previous ||
        previous.runId !== runId ||
        previous.reviewerEmail !== auth.actor.email ||
        previous.status !== "submitted"
      ) {
        return json(409, { ok: false, error: "amendment_conflict" });
      }
      revision = previous.revision + 1;
      supersedesId = previous.id;
    } else if (current) {
      return json(409, { ok: false, error: "amendment_required", currentScorecardId: current.id });
    }
    const notes = cleanString(read.body.notes).slice(0, 4000);
    const nowIso = new Date(deps.now).toISOString();
    const scorecardId = crypto.randomUUID();
    let inserted;
    try {
      inserted = await deps.rec.insertScorecard({
        id: scorecardId,
        runId,
        rubricVersionId: run.rubricVersionId,
        reviewerEmail: auth.actor.email,
        revision,
        supersedesId,
        ratings: checked.ratings,
        evidence: checked.evidence,
        notes: notes || null,
        total: score.total,
        scoringVersion: score.scoringVersion,
        createdAt: nowIso,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/constraint failed|UNIQUE|rec_scorecard_active_unique/i.test(message)) {
        return json(409, { ok: false, error: "amendment_conflict" });
      }
      throw error;
    }
    if (inserted === false) {
      return json(409, { ok: false, error: "run_status_conflict" });
    }
    if (run.status === "submitted") {
      const transitioned = await deps.rec.updateRun(
        runId,
        { status: "reviewing" },
        nowIso,
        { expectedStatus: "submitted" },
      );
      if (!transitioned) {
        const latest = await deps.rec.findRunById(runId);
        if (!latest || latest.status !== "reviewing") {
          return json(409, { ok: false, error: "run_status_conflict" });
        }
      }
    }
    await audit(deps, auth.actor, "scorecard_submitted", "run", runId, {
      scorecardId,
      reviewerEmail: auth.actor.email,
      revision,
      total: score.total,
      supersedesId,
    });
    const detail = await buildRunDetail(deps.rec, runId);
    return json(201, { ok: true, ...detail });
  }

  if (action === "gates") {
    const auth = await authorize(request, deps, "gate:write");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const run = await deps.rec.findRunById(runId);
    if (!run) return json(404, { ok: false, error: "not_found" });
    if (run.status === "cancelled") {
      return json(409, { ok: false, error: "run_cancelled" });
    }
    // Assignment is required for every reviewer, including the owner.
    const assignment = await deps.rec.findAssignment(runId, auth.actor.email);
    if (!assignment) {
      return json(403, { ok: false, error: "not_assigned" });
    }
    if (assignment.assignmentRole !== "reviewer") {
      return json(403, { ok: false, error: "reviewer_role_required" });
    }
    const checked = validateCriticalGate(read.body);
    if (!checked.ok) {
      return json(400, { ok: false, error: "invalid_gate", details: checked.errors });
    }
    const gateId = crypto.randomUUID();
    const nowIso = new Date(deps.now).toISOString();
    await deps.rec.insertGate({
      id: gateId,
      runId,
      ...checked.value,
      reviewerEmail: auth.actor.email,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "critical_gate_created", "run", runId, {
      gateId,
      code: checked.value.code,
      severity: checked.value.severity,
    });
    return json(201, { ok: true, gate: await deps.rec.findGateById(gateId) });
  }

  if (action === "adjudicate") {
    const auth = await authorize(request, deps, "application:decision");
    if (auth.denied) return auth.denied;
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const run = await deps.rec.findRunById(runId);
    if (!run) return json(404, { ok: false, error: "not_found" });
    const rationale = cleanString(read.body.rationale);
    if (rationale.length < 20 || rationale.length > 4000) {
      return json(400, { ok: false, error: "invalid", fields: { rationale: "Give at least 20 characters." } });
    }
    const adjudicatorEmail = cleanString(read.body.adjudicatorEmail).toLowerCase();
    if (!EMAIL_PATTERN.test(adjudicatorEmail)) {
      return json(400, { ok: false, error: "invalid_adjudicator" });
    }
    if (!auth.actor.isOwner && adjudicatorEmail !== auth.actor.email) {
      return json(403, { ok: false, error: "adjudicator_mismatch" });
    }
    // The adjudicator must be assigned to this run with the adjudicator role
    // and must still be active staff (or the owner).
    const adjudicatorAssignment = await deps.rec.findAssignment(runId, adjudicatorEmail);
    if (!adjudicatorAssignment || adjudicatorAssignment.assignmentRole !== "adjudicator") {
      return json(400, { ok: false, error: "adjudicator_not_assigned" });
    }
    if (adjudicatorEmail !== deps.adminAuth.ownerEmail) {
      const adjudicatorStaff = await deps.rec.findStaffByEmail(adjudicatorEmail);
      if (
        !adjudicatorStaff ||
        adjudicatorStaff.status !== "active" ||
        !["owner", "editor"].includes(adjudicatorStaff.role)
      ) {
        return json(400, { ok: false, error: "invalid_adjudicator" });
      }
    }
    const allowedOutcomes = new Set(ADJUDICATION_OUTCOMES);
    const outcome = cleanString(read.body.outcome).toLowerCase();
    if (!allowedOutcomes.has(outcome)) {
      return json(400, { ok: false, error: "invalid_outcome" });
    }
    const active = await deps.rec.listScorecards(runId, { activeOnly: true });
    const runGates = await deps.rec.listGates(runId);
    // Independence: someone who scored this run cannot adjudicate it.
    if (active.some((card) => card.reviewerEmail === adjudicatorEmail)) {
      return json(409, { ok: false, error: "adjudicator_conflict" });
    }
    let finalScore = null;
    if (read.body.finalScore !== undefined && read.body.finalScore !== null) {
      const value = Number(read.body.finalScore);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        return json(400, { ok: false, error: "invalid_final_score" });
      }
      finalScore = Math.round(value * 100) / 100;
    } else if (active.length > 0) {
      finalScore =
        Math.round(
          (active.reduce((sum, card) => sum + card.total, 0) / active.length) * 100,
        ) / 100;
    }
    const adjudicationId = crypto.randomUUID();
    const nowIso = new Date(deps.now).toISOString();
    await deps.rec.insertAdjudication({
      id: adjudicationId,
      runId,
      adjudicatorEmail,
      rationale,
      resolvedScorecardIds: active.map((card) => card.id),
      resolvedGateIds: runGates.filter((g) => g.status === "open" || g.status === "confirmed").map((g) => g.id),
      outcome,
      finalScore,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "adjudication_recorded", "run", runId, {
      adjudicationId,
      adjudicatorEmail,
      recordedBy: auth.actor.email,
      outcome,
      finalScore,
    });
    return json(201, {
      ok: true,
      adjudication: (await deps.rec.listAdjudications(runId)).find(
        (row) => row.id === adjudicationId,
      ),
    });
  }

  return null;
}

async function handleGatesUpdate(request, deps, gateId) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "gate:write");
  if (auth.denied) return auth.denied;
  if (!UUID_PATTERN.test(gateId)) return json(400, { ok: false, error: "invalid" });
  const gate = await deps.rec.findGateById(gateId);
  if (!gate) return json(404, { ok: false, error: "not_found" });
  const parentRun = await deps.rec.findRunById(gate.runId);
  if (!parentRun) return json(404, { ok: false, error: "not_found" });
  if (parentRun.status === "cancelled") {
    return json(409, { ok: false, error: "run_cancelled" });
  }
  // Assignment is required for every reviewer, including the owner.
  const assignment = await deps.rec.findAssignment(gate.runId, auth.actor.email);
  if (!assignment) {
    return json(403, { ok: false, error: "not_assigned" });
  }
  if (assignment.assignmentRole !== "reviewer") {
    return json(403, { ok: false, error: "reviewer_role_required" });
  }
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const status = cleanString(read.body.status);
  if (!validateGateStatus(status)) {
    return json(400, { ok: false, error: "invalid_status" });
  }
  if (status !== gate.status && !(GATE_TRANSITIONS[gate.status] ?? []).includes(status)) {
    return json(409, {
      ok: false,
      error: "invalid_transition",
      from: gate.status,
      allowed: GATE_TRANSITIONS[gate.status] ?? [],
    });
  }
  if (!auth.actor.isOwner && (gate.status !== "open" || gate.reviewerEmail !== auth.actor.email)) {
    return json(403, { ok: false, error: "forbidden" });
  }
  const hasResolutionNote = Object.hasOwn(read.body, "resolutionNote");
  const resolutionNote = hasResolutionNote
    ? cleanString(read.body.resolutionNote).slice(0, 2000)
    : cleanString(gate.resolutionNote ?? "").slice(0, 2000);
  if ((status === "cleared" || status === "dismissed") && resolutionNote.length < 10) {
    return json(400, {
      ok: false,
      error: "invalid",
      fields: { resolutionNote: "Explain the resolution (at least 10 characters)." },
    });
  }
  const adjudicationNote = auth.actor.isOwner
    ? (Object.hasOwn(read.body, "adjudicationNote")
        ? cleanString(read.body.adjudicationNote).slice(0, 2000) || null
        : (gate.adjudicationNote ?? null))
    : (gate.adjudicationNote ?? null);
  const nowIso = new Date(deps.now).toISOString();
  const updated = await deps.rec.updateGate(
    gateId,
    {
      status,
      resolutionNote: resolutionNote || null,
      adjudicationNote,
    },
    nowIso,
    { expectedStatus: gate.status },
  );
  if (!updated) {
    return json(409, { ok: false, error: "conflict" });
  }
  await audit(deps, auth.actor, "critical_gate_updated", "run", gate.runId, {
    gateId,
    code: gate.code,
    from: gate.status,
    to: status,
  });
  return json(200, { ok: true, gate: updated });
}

async function handleInterviews(request, deps, interviewId, action) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "interview:write");
  if (auth.denied) return auth.denied;
  if (!UUID_PATTERN.test(interviewId)) return json(400, { ok: false, error: "invalid" });
  const interview = await deps.rec.findInterviewById(interviewId);
  if (!interview) return json(404, { ok: false, error: "not_found" });
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const nowIso = new Date(deps.now).toISOString();
  if (action === "feedback") {
    if (interview.status !== "scheduled" && interview.status !== "completed") {
      return json(409, { ok: false, error: "interview_cancelled" });
    }
    if (!auth.actor.isOwner && interview.interviewerEmail !== auth.actor.email) {
      return json(403, { ok: false, error: "forbidden" });
    }
    const recommendation = cleanString(read.body.recommendation);
    if (!["advance", "hold", "not_progressing"].includes(recommendation)) {
      return json(400, { ok: false, error: "invalid_recommendation" });
    }
    const criteria = {};
    if (read.body.criteria && typeof read.body.criteria === "object" && !Array.isArray(read.body.criteria)) {
      for (const [key, value] of Object.entries(read.body.criteria)) {
        const label = cleanString(key).slice(0, 80);
        const rating = Number(value);
        if (label && Number.isInteger(rating) && rating >= 0 && rating <= 5) {
          criteria[label] = rating;
        }
      }
    }
    const feedbackId = crypto.randomUUID();
    await deps.rec.insertFeedback({
      id: feedbackId,
      interviewId,
      interviewerEmail: auth.actor.email,
      criteria,
      strengths: cleanString(read.body.strengths).slice(0, 2000) || null,
      concerns: cleanString(read.body.concerns).slice(0, 2000) || null,
      followUp: cleanString(read.body.followUp).slice(0, 2000) || null,
      recommendation,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "interview_feedback_recorded", "interview", interviewId, {
      recommendation,
    });
    return json(201, {
      ok: true,
      feedback: (await deps.rec.listFeedback(interviewId)).find((row) => row.id === feedbackId),
    });
  }
  if (action === "complete") {
    if (!auth.actor.isOwner && interview.interviewerEmail !== auth.actor.email) {
      return json(403, { ok: false, error: "forbidden" });
    }
    if (interview.status !== "scheduled") {
      return json(409, {
        ok: false,
        error: interview.status === "completed" ? "already_completed" : "invalid_transition",
      });
    }
    const updatedInterview = await deps.rec.updateInterview(
      interviewId,
      { status: "completed" },
      nowIso,
      { expectedStatus: "scheduled" },
    );
    if (!updatedInterview) {
      return json(409, { ok: false, error: "conflict" });
    }
    const application = await deps.rec.findApplicationById(interview.applicationId);
    if (application && application.status === "interview_scheduled") {
      await deps.rec.updateApplicationStatus(application.id, "interview_completed", nowIso);
      await deps.rec.insertApplicationEvent({
        id: crypto.randomUUID(),
        applicationId: application.id,
        action: "interview_completed",
        fromStatus: application.status,
        toStatus: "interview_completed",
        actorType: auth.actor.role,
        actorEmail: auth.actor.email,
        note: "Interview completed.",
        internalNote: null,
        candidateVisible: true,
        createdAt: nowIso,
      });
    }
    await audit(deps, auth.actor, "interview_completed", "interview", interviewId, null);
    return json(200, {
      ok: true,
      interview: updatedInterview,
    });
  }
  return null;
}

async function handleOffers(request, deps, offerId, action) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "application:decision");
  if (auth.denied) return auth.denied;
  if (!UUID_PATTERN.test(offerId)) return json(400, { ok: false, error: "invalid" });
  const offer = await deps.rec.findOfferById(offerId);
  if (!offer) return json(404, { ok: false, error: "not_found" });
  const application = await deps.rec.findApplicationById(offer.applicationId);
  if (!application) return json(404, { ok: false, error: "not_found" });
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const nowIso = new Date(deps.now).toISOString();
  if (action === "issue") {
    if (offer.status !== "draft") {
      return json(409, { ok: false, error: "invalid_transition", from: offer.status });
    }
    if (application.status !== "decision_pending") {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const decisions = await deps.rec.listDecisions(application.id);
    const latestDecision = decisions[decisions.length - 1] ?? null;
    if (!latestDecision || latestDecision.recommendation !== "hire") {
      return json(409, { ok: false, error: "hire_decision_required" });
    }
    const evaluated = await evaluateApplicationRuns(deps.rec, application.id);
    const blockedOffer = decisionBlock(evaluated);
    if (blockedOffer) return json(blockedOffer.status, blockedOffer.body);
    const updated = await deps.rec.updateOffer(
      offerId,
      { status: "issued", issuedBy: auth.actor.email, issuedAt: nowIso },
      nowIso,
      { expectedStatus: "draft" },
    );
    if (!updated) {
      return json(409, { ok: false, error: "conflict" });
    }
    const appIssued = await deps.rec.updateApplicationStatus(application.id, "offer", nowIso, {
      expectedStatus: application.status,
    });
    if (!appIssued) {
      await deps.rec.updateOffer(offerId, { status: "draft", issuedBy: null, issuedAt: null }, nowIso, { expectedStatus: "issued" });
      return json(409, { ok: false, error: "conflict" });
    }
    await deps.rec.insertApplicationEvent({
      id: crypto.randomUUID(),
      applicationId: application.id,
      action: "offer_issued",
      fromStatus: application.status,
      toStatus: "offer",
      actorType: auth.actor.role,
      actorEmail: auth.actor.email,
      note: `Offer version ${offer.version} issued.`,
      internalNote: null,
      candidateVisible: true,
      createdAt: nowIso,
    });
    await recordStatusCommunication(deps.rec, application.id, "offer", auth.actor.email, nowIso);
    await audit(deps, auth.actor, "offer_issued", "application", application.reference, {
      offerId,
      version: offer.version,
    });
    return json(200, { ok: true, offer: updated });
  }
  if (action === "respond") {
    if (offer.status !== "issued") {
      return json(409, { ok: false, error: "invalid_transition", from: offer.status });
    }
    if (application.status !== "offer") {
      return json(409, { ok: false, error: "invalid_transition", from: application.status });
    }
    const response = cleanString(read.body.response);
    if (!["accepted", "declined"].includes(response)) {
      return json(400, { ok: false, error: "invalid_response" });
    }
    const offerStatus = response === "accepted" ? "accepted" : "declined";
    const applicationStatus = response === "accepted" ? "offer_accepted" : "offer_declined";
    const updated = await deps.rec.updateOffer(
      offerId,
      { status: offerStatus, respondedAt: nowIso },
      nowIso,
      { expectedStatus: "issued" },
    );
    if (!updated) {
      return json(409, { ok: false, error: "conflict" });
    }
    const appResponded = await deps.rec.updateApplicationStatus(application.id, applicationStatus, nowIso, {
      expectedStatus: "offer",
    });
    if (!appResponded) {
      await deps.rec.updateOffer(offerId, { status: "issued", respondedAt: null }, nowIso, { expectedStatus: offerStatus });
      return json(409, { ok: false, error: "conflict" });
    }
    await deps.rec.insertApplicationEvent({
      id: crypto.randomUUID(),
      applicationId: application.id,
      action: "offer_responded",
      fromStatus: application.status,
      toStatus: applicationStatus,
      actorType: auth.actor.role,
      actorEmail: auth.actor.email,
      note: `Candidate response recorded: ${response}.`,
      internalNote: null,
      candidateVisible: true,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "offer_responded", "application", application.reference, {
      offerId,
      response,
    });
    return json(200, { ok: true, offer: updated, applicationStatus });
  }
  return null;
}

async function handlePrivacy(request, deps, segments) {
  if (segments.length === 4) {
    if (request.method === "GET" || request.method === "HEAD") {
      const auth = await authorize(request, deps, "privacy:manage");
      if (auth.denied) return auth.denied;
      return json(200, { ok: true, requests: await deps.rec.listPrivacyRequests() });
    }
    if (request.method === "POST") {
      const auth = await authorize(request, deps, "privacy:manage");
      if (auth.denied) return auth.denied;
      const read = await readJsonBody(request);
      if (read.error) return read.error;
      const requesterEmail = cleanString(read.body.requesterEmail).toLowerCase();
      if (!EMAIL_PATTERN.test(requesterEmail)) {
        return json(400, { ok: false, error: "invalid_email" });
      }
      const requestType = cleanString(read.body.requestType);
      if (!["access", "correction", "withdrawal", "deletion"].includes(requestType)) {
        return json(400, { ok: false, error: "invalid_request_type" });
      }
      const applicationId = cleanString(read.body.applicationId) || null;
      if (applicationId && !UUID_PATTERN.test(applicationId)) {
        return json(400, { ok: false, error: "invalid_application" });
      }
      const nowIso = new Date(deps.now).toISOString();
      const id = crypto.randomUUID();
      await deps.rec.insertPrivacyRequest({
        id,
        applicationId,
        requesterEmail,
        requestType,
        note: cleanString(read.body.note).slice(0, 2000) || null,
        createdBy: auth.actor.email,
        createdAt: nowIso,
      });
      await audit(deps, auth.actor, "privacy_request_recorded", "privacy", id, {
        requestType,
      });
      return json(201, { ok: true, request: await deps.rec.findPrivacyRequestById(id) });
    }
    return methodNotAllowed("GET, POST");
  }
  if (segments.length === 5) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const auth = await authorize(request, deps, "privacy:manage");
    if (auth.denied) return auth.denied;
    const id = segments[4];
    if (!UUID_PATTERN.test(id)) return json(400, { ok: false, error: "invalid" });
    const existing = await deps.rec.findPrivacyRequestById(id);
    if (!existing) return json(404, { ok: false, error: "not_found" });
    const read = await readJsonBody(request);
    if (read.error) return read.error;
    const status = cleanString(read.body.status);
    if (!["received", "in_progress", "completed", "refused"].includes(status)) {
      return json(400, { ok: false, error: "invalid_status" });
    }
    const nowIso = new Date(deps.now).toISOString();
    const updated = await deps.rec.updatePrivacyRequest(
      id,
      {
        status,
        resolutionNote: cleanString(read.body.resolutionNote).slice(0, 2000) || null,
        completedAt: status === "completed" || status === "refused" ? nowIso : null,
      },
      nowIso,
      { expectedStatus: existing.status },
    );
    if (!updated) {
      return json(409, { ok: false, error: "conflict" });
    }
    await audit(deps, auth.actor, "privacy_request_updated", "privacy", id, { status });
    return json(200, { ok: true, request: updated });
  }
  return null;
}

async function handleStaff(request, deps, url, segments) {
  if (segments.length === 4) {
    if (request.method === "GET" || request.method === "HEAD") {
      const auth = await authorize(request, deps, "staff:manage");
      if (auth.denied) return auth.denied;
      return json(200, { ok: true, staff: await deps.rec.listStaff() });
    }
    if (request.method === "POST") {
      const auth = await authorize(request, deps, "staff:manage");
      if (auth.denied) return auth.denied;
      const read = await readJsonBody(request);
      if (read.error) return read.error;
      const email = cleanString(read.body.email).toLowerCase();
      if (!EMAIL_PATTERN.test(email)) {
        return json(400, { ok: false, error: "invalid_email" });
      }
      if (email === deps.adminAuth.ownerEmail) {
        return json(400, { ok: false, error: "owner_is_fixed" });
      }
      const role = cleanString(read.body.role);
      if (!["editor", "viewer"].includes(role)) {
        return json(400, { ok: false, error: "invalid_role" });
      }
      const existing = await deps.rec.findStaffByEmail(email);
      if (existing && existing.status === "active") {
        return json(409, { ok: false, error: "already_staff" });
      }
      const nowIso = new Date(deps.now).toISOString();
      const id = existing ? existing.id : crypto.randomUUID();
      if (existing) {
        // Reactivating an existing staff row updates its role too. Old invite
        // tokens never become valid again.
        if (typeof deps.rec.deleteStaffTokens === "function") {
          await deps.rec.deleteStaffTokens(existing.id);
        }
        if (typeof deps.store.deleteAdminSessionsByEmail === "function") {
          await deps.store.deleteAdminSessionsByEmail(existing.email);
        }
        await deps.rec.setStaffRole(existing.id, role);
        await deps.rec.updateStaffStatus(existing.id, "active", null);
      } else {
        await deps.rec.insertStaff({
          id,
          email,
          role,
          invitedBy: auth.actor.email,
          createdAt: nowIso,
        });
      }
      await audit(deps, auth.actor, "staff_assigned", "staff", email, { role });
      const staff = await deps.rec.listStaff();
      return json(201, { ok: true, staff });
    }
    return methodNotAllowed("GET, POST");
  }
  const id = segments[4];
  const action = segments[5];
  if (!UUID_PATTERN.test(id)) return json(400, { ok: false, error: "invalid" });
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "staff:manage");
  if (auth.denied) return auth.denied;
  const member = await deps.rec.findStaffById(id);
  if (!member) return json(404, { ok: false, error: "not_found" });
  const nowIso = new Date(deps.now).toISOString();

  if (action === "invite") {
    if (member.status !== "active") {
      return json(409, { ok: false, error: "staff_revoked" });
    }
    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = deps.now + INVITE_TTL_MS;
    await deps.rec.insertStaffToken({
      id: crypto.randomUUID(),
      staffId: id,
      tokenHash,
      expiresAt,
      createdBy: auth.actor.email,
      createdAt: nowIso,
    });
    await audit(deps, auth.actor, "staff_invite_created", "staff", member.email, {
      expiresAt: new Date(expiresAt).toISOString(),
    });
    const link = `${url.origin}/admin/recruitment#reviewer=${token}`;
    return json(201, {
      ok: true,
      link,
      expiresAt: new Date(expiresAt).toISOString(),
      note: "Give this one-time link to the reviewer over a trusted channel. It is shown once and expires in 72 hours. No email was sent because no email service is configured.",
    });
  }
  if (action === "revoke") {
    await deps.rec.updateStaffStatus(id, "revoked", nowIso);
    if (typeof deps.rec.deleteStaffTokens === "function") {
      await deps.rec.deleteStaffTokens(id);
    }
    if (typeof deps.store.deleteAdminSessionsByEmail === "function") {
      await deps.store.deleteAdminSessionsByEmail(member.email);
    }
    await audit(deps, auth.actor, "staff_revoked", "staff", member.email, null);
    return json(200, { ok: true, status: "revoked" });
  }
  return null;
}

async function handleReviewerExchange(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!deps.adminAuth) return json(404, { ok: false, error: "not_found" });
  const originDenied = requireAdminOrigin(request);
  if (originDenied) return originDenied;
  const now = deps.now;
  const windowStart = Math.floor(now / EXCHANGE_LIMIT.windowMs) * EXCHANGE_LIMIT.windowMs;
  const fingerprint = await sha256Hex(
    `${deps.rateSalt ?? "ovanite-intake"}:reviewer-exchange:${requestAddress(request, deps)}`,
  );
  const bucket = `${fingerprint}:${windowStart}`;
  // Atomic reservation before the token check; released only after a session
  // is created, so invalid attempts are counted even when they run concurrently.
  const reservation = await reserveRateSlot(
    deps.store,
    bucket,
    windowStart,
    EXCHANGE_LIMIT.max,
  );
  if (!reservation.allowed) {
    return json(
      429,
      { ok: false, error: "rate_limited" },
      {
        "retry-after": String(
          retryAfterSeconds(windowStart, EXCHANGE_LIMIT.windowMs, now),
        ),
      },
    );
  }
  const read = await readJsonBody(request);
  if (read.error) return read.error;
  const token = cleanString(read.body.token);
  const failed = async () => {
    await recordRateFailure(deps.store, bucket, windowStart, reservation);
    return json(401, { ok: false, error: "invalid_token" });
  };
  if (token.length < 20 || token.length > 200) return failed();
  const tokenHash = await sha256Hex(token);
  const record = await deps.rec.findStaffTokenByHash(tokenHash);
  if (!record || record.usedAt || Number(record.expiresAt) <= now) return failed();
  const staff = await deps.rec.findStaffById(record.staffId);
  if (!staff || staff.status !== "active") return failed();
  const claimed = await deps.rec.markStaffTokenUsed(
    record.id,
    new Date(now).toISOString(),
  );
  // Single use is claimed atomically; a concurrent exchange loses the race.
  if (claimed === false) return failed();
  const activeStaff = await deps.rec.findStaffById(record.staffId);
  if (!activeStaff || activeStaff.status !== "active" || activeStaff.role !== staff.role) {
    return failed();
  }
  const sessionToken = randomToken();
  const sessionHash = await sha256Hex(sessionToken);
  const ttl = STAFF_SESSION_TTL_MS;
  await deps.store.createAdminSession(
    sessionHash,
    activeStaff.email,
    new Date(now).toISOString(),
    now + ttl,
    activeStaff.role,
  );
  const postStaff = await deps.rec.findStaffById(record.staffId);
  if (!postStaff || postStaff.status !== "active" || postStaff.role !== activeStaff.role) {
    if (typeof deps.store.deleteAdminSession === "function") {
      await deps.store.deleteAdminSession(sessionHash);
    }
    return failed();
  }
  await audit(
    deps,
    { email: activeStaff.email, role: activeStaff.role },
    "reviewer_signed_in",
    "staff",
    activeStaff.email,
    null,
  );
  await releaseRateSlot(deps.store, bucket, reservation);
  return json(
    200,
    { ok: true, email: activeStaff.email, role: activeStaff.role },
    { "set-cookie": sessionCookie(sessionToken, Math.floor(ttl / 1000)) },
  );
}

async function handleAuditList(request, deps, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return methodNotAllowed("GET");
  }
  const auth = await authorize(request, deps, "audit:read");
  if (auth.denied) return auth.denied;
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? 100) || 100)));
  const offset = Math.min(1_000_000, Math.max(0, Math.trunc(Number(url.searchParams.get("offset") ?? 0) || 0)));
  const events = await deps.rec.listAudit(limit, offset);
  const body = { ok: true, count: events.length, events };
  if (url.searchParams.get("verify") === "1" && typeof deps.rec.verifyAudit === "function") {
    body.integrity = await deps.rec.verifyAudit();
  }
  return json(200, body);
}

async function handleExport(request, deps) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const auth = await authorize(request, deps, "application:delete");
  if (auth.denied) return auth.denied;
  // Walk every page instead of exporting only the newest 200 records. The cap
  // protects Worker memory; if it is reached the response says so explicitly.
  const pageSize = 200;
  const maxApplications = 20_000;
  const applications = [];
  let total = 0;
  let offset = 0;
  let truncated = false;
  while (true) {
    const listed = await deps.rec.listApplications({ limit: pageSize, offset });
    total = Number(listed.total ?? listed.rows.length);
    for (const row of listed.rows) {
      const detail = await buildApplicationDetail(deps.rec, row.id);
      if (detail) applications.push(detail);
    }
    offset += listed.rows.length;
    if (listed.rows.length < pageSize || offset >= total) break;
    if (applications.length >= maxApplications) {
      truncated = true;
      break;
    }
  }
  const vacancies = await listVacanciesWithEvents(deps.rec);
  await audit(deps, auth.actor, "sensitive_export", "recruitment", "export", {
    applications: applications.length,
    total,
    truncated,
    vacancies: vacancies.length,
  });
  return json(200, {
    ok: true,
    exportedAt: new Date(deps.now).toISOString(),
    vacancies,
    applications,
    total,
    truncated,
  });
}

/**
 * Dispatches every `/api/admin/careers/*` request. Returns null when the path
 * is not a careers admin route (so the caller can answer 404).
 */
export async function handleRecruitmentAdmin(request, deps, url) {
  const segments = url.pathname.split("/").filter(Boolean);
  // api / admin / careers / ...
  if (segments[0] !== "api" || segments[1] !== "admin" || segments[2] !== "careers") {
    return null;
  }
  const resource = segments[3] ?? "";

  // Every careers admin route except the invite-token exchange requires an
  // authenticated, active session before any id, method or body validation.
  // This keeps unauthenticated responses at 401/403 instead of 400/404.
  const isExchange = resource === "reviewer" && segments[4] === "exchange";
  if (!isExchange) {
    const gate = await authorize(request, deps, "read");
    if (gate.denied) return gate.denied;
  }

  if (resource === "me") return handleMe(request, deps);
  if (resource === "overview") return handleOverview(request, deps);
  if (resource === "reviewer" && segments[4] === "exchange") {
    return handleReviewerExchange(request, deps);
  }
  if (resource === "vacancies") {
    if (segments.length === 4) {
      if (request.method === "POST") return createVacancy(request, deps);
      return handleVacancies(request, deps, segments);
    }
    return handleVacancies(request, deps, segments);
  }
  if (resource === "rubrics") return handleRubrics(request, deps, segments);
  if (resource === "templates") return handleTemplates(request, deps, segments);
  if (resource === "applications") {
    return handleApplications(request, deps, url, segments);
  }
  if (resource === "files" && segments.length === 5) {
    return handleArtifactFile(request, deps, segments[4]);
  }
  if (resource === "runs") return handleRuns(request, deps, segments);
  if (resource === "gates" && segments.length === 5) {
    return handleGatesUpdate(request, deps, segments[4]);
  }
  if (resource === "interviews" && segments.length === 6) {
    return handleInterviews(request, deps, segments[4], segments[5]);
  }
  if (resource === "offers" && segments.length === 6) {
    return handleOffers(request, deps, segments[4], segments[5]);
  }
  if (resource === "privacy") return handlePrivacy(request, deps, segments);
  if (resource === "staff") return handleStaff(request, deps, url, segments);
  if (resource === "audit") return handleAuditList(request, deps, url);
  if (resource === "export") return handleExport(request, deps);
  return json(404, { ok: false, error: "not_found" });
}
