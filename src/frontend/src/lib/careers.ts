import {
  IntakeError,
  sanitizeAttachments,
  sanitizeFieldErrors,
} from "./intake";
import { intakeApiOrigin } from "./runtimeConfigStore";
import { currentPublicOrigin } from "./seo";
import { validateAttachmentSet } from "./uploads";

/**
 * Browser client for the Ovanite Careers & Recruitment API (served by the
 * intake service). Public calls only touch published vacancies, create one
 * application, or read the caller's own application status after a matching
 * reference + email check.
 */

export type PublicVacancy = {
  slug: string;
  title: string;
  summary: string;
  rolePurpose: string;
  responsibilities: string[];
  requiredSkills: string[];
  preferredSkills: string[];
  evidenceExpectations: string[];
  qualificationCriteria: string[];
  assessmentExpectations: string;
  compensation: { amount: number; currency: string } | null;
  employmentType: string | null;
  location: string | null;
  workModel: string | null;
  publishedAt: string | null;
};

export type ApplicationPayload = {
  vacancySlug: string;
  fullName: string;
  email: string;
  phone?: string;
  portfolioUrl?: string;
  repositoryUrl?: string;
  demoUrl?: string;
  projectDescription: string;
  contribution: string;
  collaborationContext?: string;
  assessmentRoute?: "existing_product" | "controlled_build";
  technicalExplanation: string;
  availability?: string;
  compensationExpectation?: string;
  consent: boolean;
};

export type ApplicationOutcome =
  | {
      status: "received";
      reference?: string;
      vacancy?: { slug: string | null; title: string | null };
      attachments?: { name: string; size: number }[];
    }
  | { status: "duplicate"; reference?: string };

export type ApplicationStageEvent = {
  action: string;
  toStatus: string;
  stageLabel: string;
  createdAt: string;
};

export type ApplicationStatusRecord = {
  reference: string;
  vacancy: { slug: string | null; title: string | null };
  status: string;
  stageLabel: string;
  createdAt: string | null;
  updatedAt: string | null;
  assessment: {
    route: string;
    status: string;
    dueAt: string | null;
    invitedAt: string | null;
    submittedAt: string | null;
    title: string;
    scope: string;
    workflows: string[];
    acceptanceCriteria: string[];
    technicalExpectations: string[];
    securityExpectations: string[];
    requiredArtifacts: string[];
    rules: string;
  } | null;
  events: ApplicationStageEvent[];
  messages: { subject: string; body: string; createdAt: string }[];
  attachments: { name: string; size: number }[];
};

const REQUEST_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 180_000;
const SLUG_PATTERN = /^[a-z0-9-]+$/i;

export function isCareersOpen(): boolean {
  return intakeApiOrigin() !== null;
}

function toVacancy(raw: Record<string, unknown>): PublicVacancy {
  const list = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  const compensation =
    typeof raw.compensation === "object" && raw.compensation !== null
      ? (raw.compensation as { amount?: unknown; currency?: unknown })
      : null;
  const amount = compensation?.amount;
  const currency = compensation?.currency;
  const validCompensation =
    typeof amount === "number" &&
    Number.isFinite(amount) &&
    amount >= 0 &&
    typeof currency === "string" &&
    currency.trim().length > 0
      ? { amount, currency: currency.trim() }
      : null;
  return {
    slug: typeof raw.slug === "string" ? raw.slug : "",
    title: typeof raw.title === "string" ? raw.title : "",
    summary: typeof raw.summary === "string" ? raw.summary : "",
    rolePurpose: typeof raw.rolePurpose === "string" ? raw.rolePurpose : "",
    responsibilities: list(raw.responsibilities),
    requiredSkills: list(raw.requiredSkills),
    preferredSkills: list(raw.preferredSkills),
    evidenceExpectations: list(raw.evidenceExpectations),
    qualificationCriteria: list(raw.qualificationCriteria),
    assessmentExpectations:
      typeof raw.assessmentExpectations === "string"
        ? raw.assessmentExpectations
        : "",
    compensation: validCompensation,
    employmentType:
      typeof raw.employmentType === "string" ? raw.employmentType : null,
    location: typeof raw.location === "string" ? raw.location : null,
    workModel: typeof raw.workModel === "string" ? raw.workModel : null,
    publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : null,
  };
}

function requireOrigin(): string {
  const origin = intakeApiOrigin();
  if (!origin) {
    throw new IntakeError(
      "not_configured",
      "Careers applications are not open on this deployment.",
    );
  }
  return origin;
}

/** Published vacancies only. Drafts never reach this call. */
export async function fetchVacancies(
  input: {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<PublicVacancy[]> {
  const origin = requireOrigin();
  if (input.signal?.aborted) {
    throw new IntakeError("unavailable", "Vacancy request was cancelled.");
  }
  const fetcher = input.fetcher ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (input.signal) {
    input.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let response: Response;
  try {
    response = await fetcher(`${origin}/api/careers/vacancies`, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
  } catch {
    if (input.signal?.aborted) {
      throw new IntakeError("unavailable", "Vacancy request was cancelled.");
    }
    throw new IntakeError(
      controller.signal.aborted ? "timeout" : "unavailable",
      controller.signal.aborted
        ? "The careers service took too long to answer. Try again."
        : "We could not reach the careers service. Try again.",
    );
  } finally {
    clearTimeout(timeout);
    if (input.signal) {
      input.signal.removeEventListener("abort", onCallerAbort);
    }
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (response.status === 200 && body && Array.isArray(body.vacancies)) {
    return (body.vacancies as unknown[])
      .filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null,
      )
      .map(toVacancy);
  }
  throw new IntakeError(
    "unavailable",
    "We could not load the open vacancies. Try again in a moment.",
  );
}

/** One published vacancy. A draft or unknown slug is `not_found`. */
export async function fetchVacancy(input: {
  slug: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<PublicVacancy> {
  const origin = requireOrigin();
  const slug = input.slug.trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw new IntakeError(
      "not_found",
      "This vacancy is not open. It may have been closed or not yet published.",
    );
  }
  if (input.signal?.aborted) {
    throw new IntakeError("unavailable", "Vacancy request was cancelled.");
  }
  const fetcher = input.fetcher ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (input.signal) {
    input.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let response: Response;
  try {
    response = await fetcher(
      `${origin}/api/careers/vacancies/${encodeURIComponent(slug)}`,
      {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: controller.signal,
      },
    );
  } catch {
    if (input.signal?.aborted) {
      throw new IntakeError("unavailable", "Vacancy request was cancelled.");
    }
    throw new IntakeError(
      controller.signal.aborted ? "timeout" : "unavailable",
      controller.signal.aborted
        ? "The careers service took too long to answer. Try again."
        : "We could not reach the careers service. Try again.",
    );
  } finally {
    clearTimeout(timeout);
    if (input.signal) {
      input.signal.removeEventListener("abort", onCallerAbort);
    }
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (response.status === 404) {
    throw new IntakeError(
      "not_found",
      "This vacancy is not open. It may have been closed or not yet published.",
    );
  }
  if (
    response.status === 200 &&
    body &&
    typeof body.vacancy === "object" &&
    body.vacancy !== null
  ) {
    return toVacancy(body.vacancy as Record<string, unknown>);
  }
  throw new IntakeError(
    "unavailable",
    "We could not load this vacancy. Try again in a moment.",
  );
}

/**
 * Submits one application. Resolves on HTTP 201 (stored) or HTTP 200
 * (identical duplicate); every other outcome throws an `IntakeError`.
 */
export async function submitApplication(
  payload: ApplicationPayload,
  options: {
    fetcher?: typeof fetch;
    files?: File[];
    signal?: AbortSignal;
  } = {},
): Promise<ApplicationOutcome> {
  const origin = requireOrigin();
  if (options.signal?.aborted) {
    throw new IntakeError(
      "unavailable",
      "The application was cancelled. Nothing was submitted.",
    );
  }
  const fetcher = options.fetcher ?? fetch;
  const files = options.files ?? [];
  if (files.length > 0) {
    const fileProblem = validateAttachmentSet(files);
    if (fileProblem) {
      throw new IntakeError("invalid", fileProblem, { files: fileProblem });
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    files.length > 0 ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
  );
  const onCallerAbort = () => controller.abort();
  if (options.signal) {
    options.signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  let bodyPayload: BodyInit;
  let headers: Record<string, string>;
  if (files.length > 0) {
    const form = new FormData();
    form.set("payload", JSON.stringify(payload));
    for (const file of files) form.append("files", file, file.name);
    bodyPayload = form;
    headers = { accept: "application/json" };
  } else {
    bodyPayload = JSON.stringify(payload);
    headers = {
      "content-type": "application/json",
      accept: "application/json",
    };
  }

  let response: Response;
  let body: Record<string, unknown> | null = null;
  try {
    response = await fetcher(`${origin}/api/careers/applications`, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers,
      body: bodyPayload,
      signal: controller.signal,
    });
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
  } catch {
    if (options.signal?.aborted) {
      throw new IntakeError(
        "unavailable",
        "The application was cancelled. Nothing was submitted.",
      );
    }
    if (controller.signal.aborted) {
      throw new IntakeError(
        "timeout",
        "The application service took too long to answer, so we could not confirm whether your application was saved. Retry safely (identical applications are deduplicated).",
      );
    }
    throw new IntakeError(
      "unavailable",
      "We could not reach the application service to confirm delivery. Check your connection and retry safely (identical applications are deduplicated).",
    );
  } finally {
    clearTimeout(timeout);
    if (options.signal) {
      options.signal.removeEventListener("abort", onCallerAbort);
    }
  }
  if (response.status === 201 && body?.status === "received") {
    const vacancyRaw =
      typeof body.vacancy === "object" && body.vacancy !== null
        ? (body.vacancy as { slug?: unknown; title?: unknown })
        : undefined;
    return {
      status: "received",
      reference:
        typeof body.reference === "string" ? body.reference : undefined,
      vacancy: vacancyRaw
        ? {
            slug: typeof vacancyRaw.slug === "string" ? vacancyRaw.slug : null,
            title:
              typeof vacancyRaw.title === "string" ? vacancyRaw.title : null,
          }
        : undefined,
      attachments: sanitizeAttachments(body.attachments),
    };
  }
  if (response.status === 200 && body?.status === "duplicate") {
    return {
      status: "duplicate",
      reference:
        typeof body.reference === "string" ? body.reference : undefined,
    };
  }
  if (response.status === 400 && body?.fields) {
    throw new IntakeError(
      "invalid",
      "Please check the highlighted fields.",
      sanitizeFieldErrors(body.fields),
    );
  }
  if (response.status === 429) {
    throw new IntakeError(
      "rate_limited",
      "Too many applications from this connection. Please try again later.",
    );
  }
  if (response.status === 403 && body?.error === "origin_not_allowed") {
    throw new IntakeError(
      "not_allowed",
      `This website address is not authorised to send applications. Apply from ${currentPublicOrigin()} instead.`,
    );
  }
  if (response.status === 413) {
    throw new IntakeError(
      "too_large",
      "That application is too large to send: 25 MB in total and 20 MB per file. Nothing was submitted.",
    );
  }
  throw new IntakeError(
    "unavailable",
    "We could not accept your application. Nothing was submitted.",
  );
}

/** The candidate's own status: reference + matching email only. */
export async function fetchApplicationStatus(input: {
  reference: string;
  email: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<ApplicationStatusRecord> {
  const origin = requireOrigin();
  if (input.signal?.aborted) {
    throw new IntakeError("unavailable", "The status check was cancelled.");
  }
  const fetcher = input.fetcher ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort();
  if (input.signal) {
    input.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let response: Response;
  try {
    response = await fetcher(`${origin}/api/careers/status`, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        reference: input.reference.trim(),
        email: input.email.trim(),
      }),
      signal: controller.signal,
    });
  } catch {
    if (input.signal?.aborted) {
      throw new IntakeError("unavailable", "The status check was cancelled.");
    }
    throw new IntakeError(
      controller.signal.aborted ? "timeout" : "unavailable",
      controller.signal.aborted
        ? "The status service took too long to answer. Try again."
        : "We could not reach the status service. Try again.",
    );
  } finally {
    clearTimeout(timeout);
    if (input.signal) {
      input.signal.removeEventListener("abort", onCallerAbort);
    }
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (response.status === 200 && body?.ok === true) {
    const list = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : [];
    const vacancyRaw = (body.vacancy ?? {}) as Record<string, unknown>;
    const rawAssessment =
      typeof body.assessment === "object" && body.assessment !== null
        ? (body.assessment as Record<string, unknown>)
        : null;
    const assessment = rawAssessment
      ? {
          route:
            typeof rawAssessment.route === "string" ? rawAssessment.route : "",
          status:
            typeof rawAssessment.status === "string"
              ? rawAssessment.status
              : "",
          dueAt:
            typeof rawAssessment.dueAt === "string"
              ? rawAssessment.dueAt
              : null,
          invitedAt:
            typeof rawAssessment.invitedAt === "string"
              ? rawAssessment.invitedAt
              : null,
          submittedAt:
            typeof rawAssessment.submittedAt === "string"
              ? rawAssessment.submittedAt
              : null,
          title:
            typeof rawAssessment.title === "string"
              ? rawAssessment.title
              : "Assessment",
          scope:
            typeof rawAssessment.scope === "string" ? rawAssessment.scope : "",
          workflows: list(rawAssessment.workflows),
          acceptanceCriteria: list(rawAssessment.acceptanceCriteria),
          technicalExpectations: list(rawAssessment.technicalExpectations),
          securityExpectations: list(rawAssessment.securityExpectations),
          requiredArtifacts: list(rawAssessment.requiredArtifacts),
          rules:
            typeof rawAssessment.rules === "string" ? rawAssessment.rules : "",
        }
      : null;
    const events = Array.isArray(body.events)
      ? body.events
          .filter(
            (event): event is Record<string, unknown> =>
              typeof event === "object" && event !== null,
          )
          .map((event) => ({
            action: typeof event.action === "string" ? event.action : "",
            toStatus: typeof event.toStatus === "string" ? event.toStatus : "",
            stageLabel:
              typeof event.stageLabel === "string" ? event.stageLabel : "",
            createdAt:
              typeof event.createdAt === "string" ? event.createdAt : "",
          }))
      : [];
    const messages = Array.isArray(body.messages)
      ? body.messages
          .filter(
            (message): message is Record<string, unknown> =>
              typeof message === "object" && message !== null,
          )
          .map((message) => ({
            subject: typeof message.subject === "string" ? message.subject : "",
            body: typeof message.body === "string" ? message.body : "",
            createdAt:
              typeof message.createdAt === "string" ? message.createdAt : "",
          }))
      : [];
    const attachments = sanitizeAttachments(body.attachments) ?? [];
    return {
      reference: typeof body.reference === "string" ? body.reference : "",
      vacancy: {
        slug: typeof vacancyRaw.slug === "string" ? vacancyRaw.slug : null,
        title: typeof vacancyRaw.title === "string" ? vacancyRaw.title : null,
      },
      status: typeof body.status === "string" ? body.status : "",
      stageLabel: typeof body.stageLabel === "string" ? body.stageLabel : "",
      createdAt: typeof body.createdAt === "string" ? body.createdAt : null,
      updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : null,
      assessment,
      events,
      messages,
      attachments,
    };
  }
  if (response.status === 404) {
    throw new IntakeError(
      "not_found",
      "We could not find an application with that reference and email.",
    );
  }
  if (response.status === 400) {
    throw new IntakeError(
      "invalid",
      "Enter the full reference from your confirmation and the email you used.",
    );
  }
  if (response.status === 429) {
    throw new IntakeError(
      "rate_limited",
      "Too many status checks from this connection. Try again later.",
    );
  }
  if (response.status === 403) {
    throw new IntakeError(
      "not_allowed",
      "This website address is not authorised to check application status.",
    );
  }
  throw new IntakeError(
    "unavailable",
    "We could not check the status. Try again in a moment.",
  );
}
