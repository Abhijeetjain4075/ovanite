#!/usr/bin/env node
/**
 * Evaluates live participant-portal probes and metrics against the alert
 * thresholds documented in docs/operations/observability.md.
 *
 * Exit codes:
 *   0  checks ran and no alert fired
 *   2  at least one alert fired (optionally delivered to ALERT_WEBHOOK_URL)
 *   1  configuration or unexpected error, or a probe could not run safely
 *
 * The script never prints the metrics token or the webhook URL. Only fixed
 * alert codes and sanitized messages leave the process, so it is safe to run
 * from CI logs.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_THRESHOLDS = {
  errorRatio: 0.02,
  minRequestsForRatio: 20,
  p95LatencySeconds: 1,
  minRequestsForLatency: 20,
};

const MIN_TOKEN_LENGTH = 32;

export function parsePrometheusText(text) {
  const samples = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+([^\s]+)(?:\s+-?\d+)?$/);
    if (!match) continue;
    const [, name, labelText = "", rawValue] = match;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) continue;
    const labels = {};
    const labelPattern = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
    let labelMatch;
    while ((labelMatch = labelPattern.exec(labelText)) !== null) {
      labels[labelMatch[1]] = labelMatch[2]
        .replace(/\\n/g, "\n")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    }
    samples.push({ name, labels, value });
  }
  return samples;
}

function percentileFromBuckets(bucketSamples, totalCount, quantile) {
  const byLe = new Map();
  for (const sample of bucketSamples) {
    const le = sample.labels.le === "+Inf" ? Infinity : Number(sample.labels.le);
    if (!Number.isFinite(le) && le !== Infinity) continue;
    // Each route exports cumulative buckets; summing across routes stays cumulative.
    byLe.set(le, (byLe.get(le) ?? 0) + sample.value);
  }
  if (byLe.size === 0 || totalCount <= 0) return null;
  const sorted = [...byLe.entries()].sort((a, b) => a[0] - b[0]);
  const target = totalCount * quantile;
  for (const [le, count] of sorted) {
    if (count >= target) return le;
  }
  return Infinity;
}

/**
 * Pure evaluation of already-collected probe results and metrics text.
 * Exported so the thresholds are unit-testable without a live portal.
 */
export function evaluatePortalAlerts(input) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(input.thresholds ?? {}) };
  const alerts = [];
  const add = (code, severity, message) => alerts.push({ code, severity, message });

  if (!input.live || input.live.status !== 200 || input.live.body?.status !== "ok") {
    add("liveness_failed", "critical", "The liveness probe did not return HTTP 200 with status ok.");
  }
  if (!input.ready || input.ready.status !== 200 || input.ready.body?.status !== "ready") {
    add("readiness_failed", "critical", "The readiness probe is not returning ready. Check required secrets and database schema.");
  }

  if (input.metricsError) {
    add("metrics_unavailable", "critical", "The metrics endpoint could not be read. Check METRICS_TOKEN and portal reachability.");
    return { ok: false, alerts, info: { thresholds } };
  }

  const samples = parsePrometheusText(input.metricsText ?? "");
  const info = { thresholds, requests: { total: 0, serverErrors: 0 }, p95Seconds: null, release: null };

  let notReadyChecks = 0;
  let requestTotal = 0;
  let serverErrors = 0;
  let durationCount = 0;
  const bucketSamples = [];
  const operationalErrors = new Map();

  for (const sample of samples) {
    if (sample.name === "portal_http_requests_total") {
      requestTotal += sample.value;
      const status = Number(sample.labels.status);
      if (status >= 500 && status <= 599) serverErrors += sample.value;
    } else if (sample.name === "portal_http_request_duration_seconds_bucket") {
      bucketSamples.push(sample);
    } else if (sample.name === "portal_http_request_duration_seconds_count") {
      durationCount += sample.value;
    } else if (sample.name === "portal_readiness_checks_total" && sample.labels.result === "not_ready") {
      notReadyChecks += sample.value;
    } else if (sample.name === "portal_errors_total") {
      const operation = sample.labels.operation ?? "other";
      operationalErrors.set(operation, (operationalErrors.get(operation) ?? 0) + sample.value);
    } else if (sample.name === "portal_build_info") {
      info.release = sample.labels.release ?? null;
    }
  }

  info.requests = { total: requestTotal, serverErrors };
  const ratio = requestTotal >= thresholds.minRequestsForRatio ? serverErrors / requestTotal : 0;
  if (requestTotal >= thresholds.minRequestsForRatio && ratio > thresholds.errorRatio) {
    add("http_error_ratio", "warning", `HTTP 5xx ratio is ${(ratio * 100).toFixed(2)}% over ${Math.round(requestTotal)} requests (threshold ${(thresholds.errorRatio * 100).toFixed(2)}%).`);
  }

  const p95 = percentileFromBuckets(bucketSamples, durationCount, 0.95);
  info.p95Seconds = p95 === null ? null : (Number.isFinite(p95) ? p95 : null);
  if (durationCount >= thresholds.minRequestsForLatency && p95 !== null && p95 > thresholds.p95LatencySeconds) {
    add(
      "latency_p95",
      "warning",
      p95 === Infinity
        ? `p95 request latency exceeds ${thresholds.p95LatencySeconds}s (falls in the +Inf bucket).`
        : `p95 request latency is ${p95.toFixed(3)}s (threshold ${thresholds.p95LatencySeconds}s).`,
    );
  }

  for (const operation of ["server_start", "server_runtime", "readiness_probe"]) {
    const count = operationalErrors.get(operation) ?? 0;
    if (count > 0) {
      add("operational_errors", "critical", `portal_errors_total{operation="${operation}"} is ${Math.round(count)}. Review structured error reports.`);
    }
  }
  if (notReadyChecks > 0) {
    add("readiness_history", "warning", "The portal reported not_ready during this process lifetime. Check configuration or schema drift.");
  }

  return { ok: alerts.length === 0, alerts, info };
}

export function resolveWebhookUrl(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("ALERT_WEBHOOK_URL must be an absolute https URL without embedded credentials.");
  }
  return parsed.toString();
}

export async function postAlertWebhook(url, evaluation, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const payload = {
    source: "ovanite-portal-alert-check",
    checkedAt: new Date().toISOString(),
    ok: evaluation.ok,
    text: [
      `Ovanite portal alert check: ${evaluation.alerts.length} alert(s)`,
      ...evaluation.alerts.map(alert => `- [${alert.severity}] ${alert.code}: ${alert.message}`),
    ].join("\n"),
    alerts: evaluation.alerts,
    info: evaluation.info ?? {},
  };
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "ovanite-portal-alert-check" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { delivered: response.ok, status: response.status };
  } catch (error) {
    return { delivered: false, error: error instanceof Error ? error.name : "Error" };
  }
}

function parseArguments(argv) {
  const options = { json: false, timeoutMs: 10_000, allowInsecureLocal: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--json") options.json = true;
    else if (argument === "--allow-insecure-local") options.allowInsecureLocal = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--base-url") options.baseUrl = argv[++index];
    else if (argument === "--token-file") options.tokenFile = argv[++index];
    else if (argument === "--timeout-ms") options.timeoutMs = Number(argv[++index]);
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 60_000) {
    throw new Error("--timeout-ms must be an integer between 1 and 60000.");
  }
  return options;
}

function resolveBaseUrl(raw, allowInsecureLocal) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) throw new Error("Set PORTAL_BASE_URL or pass --base-url.");
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new Error("The portal base URL must be an origin only: no credentials, path, query, or fragment.");
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  if (parsed.protocol === "http:" && !(allowInsecureLocal && isLoopback)) {
    throw new Error("The portal base URL must use https. Use --allow-insecure-local only for loopback tests.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("The portal base URL must use https.");
  }
  return parsed.origin;
}

export async function runAlertCheck({
  baseUrl,
  token,
  timeoutMs = 10_000,
  fetchImpl = fetch,
  allowInsecureLocal = false,
} = {}) {
  const origin = resolveBaseUrl(baseUrl, allowInsecureLocal);
  if (typeof token !== "string" || token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`PORTAL_METRICS_TOKEN must contain at least ${MIN_TOKEN_LENGTH} characters.`);
  }
  const commonHeaders = { accept: "application/json", "user-agent": "ovanite-portal-alert-check" };

  const jsonProbe = async (path, headers = commonHeaders) => {
    try {
      const response = await fetchImpl(`${origin}${path}`, {
        headers,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    }
  };

  const live = await jsonProbe("/api/health/live");
  const ready = await jsonProbe("/api/health/ready");

  let metricsText = "";
  let metricsError = false;
  try {
    const response = await fetchImpl(`${origin}/api/metrics`, {
      headers: { ...commonHeaders, authorization: `Bearer ${token}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) metricsError = true;
    else metricsText = await response.text();
  } catch {
    metricsError = true;
  }

  return evaluatePortalAlerts({ live, ready, metricsText, metricsError });
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node scripts/check-portal-alerts.mjs [--base-url URL] [--token-file PATH] [--json] [--allow-insecure-local]");
    return 0;
  }
  const rawBaseUrl = options.baseUrl ?? process.env.PORTAL_BASE_URL ?? "";
  const baseUrl = resolveBaseUrl(rawBaseUrl, options.allowInsecureLocal);
  const token = options.tokenFile
    ? (await readFile(resolve(options.tokenFile), "utf8")).trim()
    : (process.env.PORTAL_METRICS_TOKEN ?? "").trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`PORTAL_METRICS_TOKEN (or --token-file) must contain at least ${MIN_TOKEN_LENGTH} characters.`);
  }

  const evaluation = await runAlertCheck({ baseUrl, token, timeoutMs: options.timeoutMs, allowInsecureLocal: options.allowInsecureLocal });

  let delivery = null;
  if (!evaluation.ok && process.env.ALERT_WEBHOOK_URL) {
    const webhook = resolveWebhookUrl(process.env.ALERT_WEBHOOK_URL);
    if (webhook) delivery = await postAlertWebhook(webhook, evaluation);
  }

  const result = { ...evaluation, ...(delivery ? { webhook: delivery } : {}) };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (evaluation.ok) {
    console.log(`OK: portal alert check passed (${Math.round(evaluation.info.requests.total)} requests observed).`);
  } else {
    for (const alert of evaluation.alerts) console.log(`[${alert.severity.toUpperCase()}] ${alert.code}: ${alert.message}`);
    if (delivery) console.log(`Webhook delivery: ${delivery.delivered ? `ok (${delivery.status})` : `failed (${delivery.error ?? delivery.status})`}`);
  }
  return evaluation.ok ? 0 : 2;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main()
    .then(code => { process.exitCode = code; })
    .catch(error => {
      console.error(error instanceof Error ? error.message : "Portal alert check failed.");
      process.exitCode = 1;
    });
}
