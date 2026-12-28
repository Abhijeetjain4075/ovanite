import { intakeApiOrigin } from "./runtimeConfigStore";
import { currentPublicOrigin } from "./seo";
import { validateAttachmentSet } from "./uploads";

/**
 * Browser client for the Ovanite intake service.
 *
 * The service is the only component that writes a submission, so this module
 * keeps a strict contract: a visitor is told "received" only on HTTP 201, a
 * repeat is reported as a duplicate on HTTP 200, and every other outcome is a
 * failure that explicitly says nothing was submitted.
 */
export type IntakeKind = "contact" | "waitlist" | "participant";

export type IntakePayload = {
  name: string;
  email: string;
  message?: string;
  note?: string;
  project?: string;
  stack?: string;
  repository?: string;
  status?: string;
};

export type IntakeOutcome =
  | {
      status: "received";
      reference?: string;
      attachments?: { name: string; size: number }[];
    }
  | { status: "duplicate"; reference?: string };

export type IntakeFailureReason =
  | "unavailable"
  | "rate_limited"
  | "invalid"
  | "not_configured"
  | "not_allowed"
  | "too_large"
  | "timeout"
  | "not_found";

export type IntakeFieldErrors = Record<string, string>;

export class IntakeError extends Error {
  readonly reason: IntakeFailureReason;
  readonly fields: IntakeFieldErrors;

  constructor(
    reason: IntakeFailureReason,
    message: string,
    fields: IntakeFieldErrors = {},
  ) {
    super(message);
    this.name = "IntakeError";
    this.reason = reason;
    this.fields = fields;
  }
}

/** A record without attachments is small; a slow response is a real fault. */
const REQUEST_TIMEOUT_MS = 20_000;
/**
 * An attachment submission can carry 25 MB, which a mobile uplink may need
 * minutes to send.
 */
const UPLOAD_TIMEOUT_MS = 180_000;

/** Safely extract string field error entries into a null-prototype map. */
export function sanitizeFieldErrors(raw: unknown): IntakeFieldErrors {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const result: IntakeFieldErrors = Object.create(null) as IntakeFieldErrors;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
}

/** Safely validate `{ name, size }` attachment metadata arrays from JSON. */
export function sanitizeAttachments(
  raw: unknown,
): { name: string; size: number }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null,
    )
    .map((item) => ({
      name: typeof item.name === "string" ? item.name : "attachment",
      size:
        typeof item.size === "number" &&
        Number.isFinite(item.size) &&
        item.size >= 0
          ? item.size
          : 0,
    }));
}

/** True when this build has a configured intake endpoint. */
export function isIntakeOpen(): boolean {
  return intakeApiOrigin() !== null;
}

export function isDuplicateIntakeResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { status?: unknown }).status === "duplicate"
  );
}

/**
 * Submits one record, optionally with attachments.
 *
 * A JSON body is used when there is nothing attached; attachments switch the
 * request to `multipart/form-data` so the record and its files arrive together
 * and the service can store them atomically.
 */
export async function submitIntake(
  kind: IntakeKind,
  payload: IntakePayload,
  options: {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    files?: File[];
  } = {},
): Promise<IntakeOutcome> {
  const origin = intakeApiOrigin();
  if (!origin) {
    throw new IntakeError(
      "not_configured",
      "Submissions are not open on this deployment.",
    );
  }

  if (options.signal?.aborted) {
    throw new IntakeError(
      "unavailable",
      "The submission was cancelled. Nothing was submitted.",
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
    form.set("payload", JSON.stringify({ kind, ...payload }));
    for (const file of files) {
      form.append("files", file, file.name);
    }
    bodyPayload = form;
    headers = { accept: "application/json" };
  } else {
    bodyPayload = JSON.stringify({ kind, ...payload });
    headers = {
      "content-type": "application/json",
      accept: "application/json",
    };
  }

  let response: Response;
  let body: unknown = null;
  try {
    response = await fetcher(`${origin}/api/intake`, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers,
      body: bodyPayload,
      signal: controller.signal,
    });
    try {
      body = await response.json();
    } catch {
      body = null;
    }
  } catch {
    if (options.signal?.aborted) {
      throw new IntakeError(
        "unavailable",
        "The submission was cancelled. Nothing was submitted.",
      );
    }
    if (controller.signal.aborted) {
      throw new IntakeError(
        "timeout",
        "The submission service took too long to answer, so we could not confirm whether your submission was saved. Check your email or retry safely (identical submissions are deduplicated).",
      );
    }
    throw new IntakeError(
      "unavailable",
      "We could not reach the submission service to confirm delivery. Check your connection and retry safely (identical submissions are deduplicated).",
    );
  } finally {
    clearTimeout(timeout);
    if (options.signal) {
      options.signal.removeEventListener("abort", onCallerAbort);
    }
  }
  const record = (body ?? {}) as {
    status?: unknown;
    reference?: unknown;
    fields?: unknown;
    attachments?: unknown;
    error?: unknown;
  };

  if (response.status === 201 && record.status === "received") {
    return {
      status: "received",
      reference:
        typeof record.reference === "string" ? record.reference : undefined,
      attachments: sanitizeAttachments(record.attachments),
    };
  }

  if (response.status === 200 && record.status === "duplicate") {
    return {
      status: "duplicate",
      reference:
        typeof record.reference === "string" ? record.reference : undefined,
    };
  }

  if (response.status === 400 && record.fields) {
    throw new IntakeError(
      "invalid",
      "Please check the highlighted fields.",
      sanitizeFieldErrors(record.fields),
    );
  }

  if (response.status === 429) {
    throw new IntakeError(
      "rate_limited",
      "Too many submissions from this connection. Please try again later.",
    );
  }

  if (response.status === 403 && record.error === "origin_not_allowed") {
    throw new IntakeError(
      "not_allowed",
      `This website address is not authorised to send submissions, so nothing was submitted. Send it from ${currentPublicOrigin()} instead.`,
    );
  }

  if (response.status === 413) {
    throw new IntakeError(
      "too_large",
      "That submission is too large to send: 25 MB in total and 20 MB per file. Nothing was submitted.",
    );
  }

  throw new IntakeError(
    "unavailable",
    "We could not accept your submission. Nothing was submitted.",
  );
}

export type ReviewStatus = "pending" | "approved" | "rejected";

export type SubmissionStatusFile = {
  name: string;
  size: number;
  reviewStatus: ReviewStatus;
  reviewedAt: string | null;
};

export type SubmissionStatus = {
  reference: string;
  kind: string;
  project: string | null;
  status: string | null;
  createdAt: string | null;
  reviewStatus: ReviewStatus;
  reviewedAt: string | null;
  files: SubmissionStatusFile[];
};

function normalizeReviewStatus(value: unknown): ReviewStatus {
  return value === "approved" || value === "rejected" ? value : "pending";
}

/**
 * Looks up the submitter's own review status.
 *
 * The service answers only when the reference and the email on the record both
 * match, so this returns nothing for another person's submission. A wrong
 * email and an unknown reference produce the same `not_found` error.
 */
export async function fetchSubmissionStatus(input: {
  reference: string;
  email: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<SubmissionStatus> {
  const origin = intakeApiOrigin();
  if (!origin) {
    throw new IntakeError(
      "not_configured",
      "Submission status is not available on this deployment.",
    );
  }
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
    response = await fetcher(`${origin}/api/intake/status`, {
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

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const record = (body ?? {}) as Record<string, unknown>;

  if (response.status === 200 && record.ok === true) {
    const files = Array.isArray(record.files)
      ? record.files
          .filter(
            (file): file is Record<string, unknown> =>
              typeof file === "object" && file !== null,
          )
          .map((file) => ({
            name: typeof file.name === "string" ? file.name : "attachment",
            size:
              typeof file.size === "number" &&
              Number.isFinite(file.size) &&
              file.size >= 0
                ? file.size
                : 0,
            reviewStatus: normalizeReviewStatus(file.reviewStatus),
            reviewedAt:
              typeof file.reviewedAt === "string" ? file.reviewedAt : null,
          }))
      : [];
    return {
      reference: typeof record.reference === "string" ? record.reference : "",
      kind: typeof record.kind === "string" ? record.kind : "",
      project: typeof record.project === "string" ? record.project : null,
      status: typeof record.status === "string" ? record.status : null,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : null,
      reviewStatus: normalizeReviewStatus(record.reviewStatus),
      reviewedAt:
        typeof record.reviewedAt === "string" ? record.reviewedAt : null,
      files,
    };
  }

  if (response.status === 404) {
    throw new IntakeError(
      "not_found",
      "We could not find a submission with that reference and email.",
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
      "This website address is not authorised to check submission status.",
    );
  }
  throw new IntakeError(
    "unavailable",
    "We could not check the status. Try again in a moment.",
  );
}
