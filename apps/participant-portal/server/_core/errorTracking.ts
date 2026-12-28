import { isIP } from "node:net";
import { describeDatabaseError } from "./redact";

/**
 * Structured error tracking without a vendor lock-in.
 *
 * Every report is one JSON line on stdout (collected by the platform log
 * pipeline) plus an optional fire-and-forget webhook for an external tracker.
 * Only allowlisted fields leave the process: exception messages, stack traces,
 * SQL, URLs, request bodies and user identifiers are never included, because
 * those are exactly what leaks credentials and personal data into log storage.
 */

export type ErrorEvent = {
  event: "portal_error";
  timestamp: string;
  release: string;
  requestId: string | null;
  operation: string;
  name: string;
  code: string | null;
  category: string;
};

export type ErrorReporter = {
  report(
    operation: string,
    error: unknown,
    context?: { requestId?: string | null },
  ): ErrorEvent;
  recent(): ErrorEvent[];
};

const MAX_RECENT_EVENTS = 50;
const WEBHOOK_TIMEOUT_MS = 3_000;
const WEBHOOK_DEDUP_WINDOW_MS = 60_000;
const WEBHOOK_MAX_PER_MINUTE = 10;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
const RELEASE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function safeOperation(operation: string): string {
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(operation) ? operation : "operation";
}

function safeRequestId(value: string | null | undefined): string | null {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value)
    ? value
    : null;
}

function isDisallowedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) !== 0) return true;
  return false;
}

/**
 * Only public HTTPS endpoints are accepted; plain HTTP, credentials, loopback,
 * internal names, and raw IP literals are rejected so an env misconfiguration
 * cannot turn error reporting into an SSRF primitive.
 */
function resolveWebhookUrl(value: string | undefined): URL | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      isDisallowedHostname(parsed.hostname)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createErrorReporter(
  options: {
    release?: string;
    sink?: (line: string) => void;
    webhookUrl?: string;
    fetchImpl?: typeof fetch;
    now?: () => number;
    maxRecent?: number;
  } = {},
): ErrorReporter {
  const release = RELEASE_PATTERN.test(options.release ?? "")
    ? (options.release as string)
    : "unknown";
  const sink = options.sink ?? ((line: string) => console.error(line));
  const webhook = resolveWebhookUrl(options.webhookUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const maxRecent = Math.min(
    Math.max(options.maxRecent ?? MAX_RECENT_EVENTS, 1),
    1_000,
  );
  const recent: ErrorEvent[] = [];
  const lastSentBySignature = new Map<string, number>();
  const sentTimestamps: number[] = [];

  function shouldSendWebhook(event: ErrorEvent, timestampMs: number): boolean {
    while (sentTimestamps.length > 0 && timestampMs - sentTimestamps[0] >= WEBHOOK_DEDUP_WINDOW_MS) {
      sentTimestamps.shift();
    }
    if (sentTimestamps.length >= WEBHOOK_MAX_PER_MINUTE) return false;
    const signature = `${event.operation}:${event.name}:${event.code ?? "none"}`;
    const lastSent = lastSentBySignature.get(signature);
    if (lastSent !== undefined && timestampMs - lastSent < WEBHOOK_DEDUP_WINDOW_MS) {
      return false;
    }
    if (lastSentBySignature.size > 200) {
      for (const [key, seenAt] of lastSentBySignature) {
        if (timestampMs - seenAt >= WEBHOOK_DEDUP_WINDOW_MS) lastSentBySignature.delete(key);
      }
    }
    lastSentBySignature.set(signature, timestampMs);
    sentTimestamps.push(timestampMs);
    return true;
  }

  return {
    report(operation, error, context = {}) {
      const timestampMs = now();
      const description = describeDatabaseError(error);
      const event: ErrorEvent = {
        event: "portal_error",
        timestamp: new Date(timestampMs).toISOString(),
        release,
        requestId: safeRequestId(context.requestId),
        operation: safeOperation(operation),
        name: description.name,
        code: description.code,
        category: description.category,
      };

      try {
        sink(JSON.stringify(event));
      } catch {
        // A failing log sink must never take down the request path.
      }

      recent.push(event);
      if (recent.length > maxRecent) recent.splice(0, recent.length - maxRecent);

      if (webhook && shouldSendWebhook(event, timestampMs)) {
        void Promise.resolve()
          .then(() =>
            fetchImpl(webhook.toString(), {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "user-agent": "ovanite-portal-error-reporter",
              },
              body: JSON.stringify(event),
              redirect: "error",
              signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
            }),
          )
          .catch(() => {
            // Delivery failures are intentionally swallowed: losing a report is
            // preferable to failing the request that produced it.
          });
      }

      return event;
    },

    recent() {
      return recent.map((event) => ({ ...event }));
    },
  };
}
