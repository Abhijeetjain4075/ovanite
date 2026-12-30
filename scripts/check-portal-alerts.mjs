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
import dns from "node:dns";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createSafeLookup, isDisallowedIp } from "./load-test.mjs";

export const DEFAULT_THRESHOLDS = {
  errorRatio: 0.02,
  minRequestsForRatio: 20,
  p95LatencySeconds: 1,
  minRequestsForLatency: 20,
};

const MIN_TOKEN_LENGTH = 32;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function parsePrometheusText(text) {
  const samples = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+([^\s]+)(?:\s+-?\d+)?$/);
    if (!match) continue;
    const [, name, labelText = "", rawValue] = match;
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(rawValue)) continue;
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value < 0) continue;
    const labels = {};
    let cursor = 0;
    let labelsValid = true;
    while (cursor < labelText.length) {
      while (cursor < labelText.length && (labelText[cursor] === " " || labelText[cursor] === "\t")) cursor += 1;
      if (cursor >= labelText.length) break;
      const keyStart = cursor;
      if (!/[a-zA-Z_]/.test(labelText[cursor])) {
        labelsValid = false;
        break;
      }
      cursor += 1;
      while (cursor < labelText.length && /[a-zA-Z0-9_]/.test(labelText[cursor])) cursor += 1;
      const key = labelText.slice(keyStart, cursor);
      while (cursor < labelText.length && (labelText[cursor] === " " || labelText[cursor] === "\t")) cursor += 1;
      if (labelText[cursor] !== "=" || labelText[cursor + 1] !== "\"") {
        labelsValid = false;
        break;
      }
      cursor += 2;
      let val = "";
      let closed = false;
      while (cursor < labelText.length) {
        const ch = labelText[cursor];
        if (ch === "\\") {
          const next = labelText[cursor + 1];
          if (next === undefined) {
            labelsValid = false;
            break;
          }
          val += next === "n" ? "\n" : next;
          cursor += 2;
          continue;
        }
        if (ch === "\"") {
          cursor += 1;
          closed = true;
          break;
        }
        val += ch;
        cursor += 1;
      }
      if (!closed) {
        labelsValid = false;
        break;
      }
      labels[key] = val;
      while (cursor < labelText.length && (labelText[cursor] === " " || labelText[cursor] === "\t")) cursor += 1;
      if (cursor < labelText.length) {
        if (labelText[cursor] !== ",") {
          labelsValid = false;
          break;
        }
        cursor += 1;
      }
    }
    if (!labelsValid) continue;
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
  for (const [key, value] of Object.entries(thresholds)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid alert threshold: ${key}`);
    }
  }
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
  const hasExpectedMetric = samples.some(
    sample => sample.name === "portal_build_info" || sample.name === "portal_readiness_checks_total",
  );
  if (!hasExpectedMetric) {
    add("metrics_unavailable", "critical", "The metrics endpoint returned no expected portal metric samples (portal_build_info or portal_readiness_checks_total).");
    return { ok: false, alerts, info: { thresholds } };
  }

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
  // This counter is cumulative for the current process lifetime; use Prometheus
  // `increase(...[15m])` for windowed alerting or restart after fixing drift.
  if (notReadyChecks > 0) {
    add("readiness_history", "warning", `The portal reported not_ready ${Math.round(notReadyChecks)} time(s) during this process lifetime (cumulative counter). Check configuration or schema drift.`);
  }

  return { ok: alerts.length === 0, alerts, info };
}

export function resolveWebhookUrl(value) {
  const raw = String(value ?? "");
  if (!raw.trim()) return null;
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw new Error("ALERT_WEBHOOK_URL must not contain control characters.");
  }
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("ALERT_WEBHOOK_URL must be an absolute https URL without embedded credentials.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    (net.isIP(host) && isDisallowedIp(host, { allowLoopback: false }))
  ) {
    throw new Error("ALERT_WEBHOOK_URL must not target a loopback, private, or link-local host.");
  }
  return parsed.toString();
}

function isAllowedMetricsContentType(contentType) {
  const normalized = String(contentType ?? "").trim().toLowerCase();
  return (
    normalized.startsWith("text/plain") ||
    normalized.startsWith("application/openmetrics-text")
  );
}

async function readStreamWithLimit(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("response_body_too_large");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function requestWithSafeLookup(urlString, { method = "GET", headers = {}, body = null, timeoutMs = 10_000, allowInsecureLocal = false } = {}) {
  const url = new URL(urlString);
  const client = url.protocol === "https:" ? https : http;
  const lookup = createSafeLookup({ allowInsecureLocal, loopbackOnly: allowInsecureLocal, resolveImpl: dns.lookup });
  return new Promise((resolveReq, rejectReq) => {
    const req = client.request(
      url,
      { method, headers, lookup, agent: false },
      async (res) => {
        try {
          const text = await readStreamWithLimit(res, MAX_RESPONSE_BYTES);
          const status = res.statusCode ?? 0;
          resolveReq({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: (name) => res.headers[String(name).toLowerCase()] ?? null },
            text: async () => text,
            json: async () => JSON.parse(text),
          });
        } catch (error) {
          res.destroy();
          rejectReq(error);
        }
      },
    );
    const timer = setTimeout(() => {
      const error = new Error("TimeoutError");
      error.name = "TimeoutError";
      req.destroy(error);
    }, timeoutMs);
    timer.unref?.();
    req.on("close", () => clearTimeout(timer));
    req.on("error", rejectReq);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function readFetchResponseBounded(response) {
  if (!response.body) {
    const text = typeof response.text === "function" ? await response.text() : "";
    if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) throw new Error("response_body_too_large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("response_body_too_large");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function postAlertWebhook(url, evaluation, { fetchImpl, timeoutMs = 5000 } = {}) {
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
  const body = JSON.stringify(payload);
  const headers = { "content-type": "application/json", "user-agent": "ovanite-portal-alert-check" };
  try {
    const response = fetchImpl
      ? await fetchImpl(url, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        })
      : await requestWithSafeLookup(url, { method: "POST", headers, body, timeoutMs, allowInsecureLocal: false });
    return { delivered: response.ok, status: response.status };
  } catch (error) {
    return { delivered: false, error: error instanceof Error ? error.name : "Error" };
  }
}

function parseArguments(argv) {
  const options = { json: false, timeoutMs: 10_000, allowInsecureLocal: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const readValue = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for ${argument}`);
      }
      index += 1;
      return next;
    };
    if (argument === "--json") options.json = true;
    else if (argument === "--allow-insecure-local") options.allowInsecureLocal = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--base-url") options.baseUrl = readValue();
    else if (argument === "--token-file") options.tokenFile = readValue();
    else if (argument === "--timeout-ms") options.timeoutMs = Number(readValue());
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
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const isLoopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("The portal base URL must use https.");
  }
  if (allowInsecureLocal && !isLoopback) {
    throw new Error("--allow-insecure-local may only be used against loopback hosts (localhost, 127.0.0.1, [::1]).");
  }
  if (parsed.protocol === "http:" && !(allowInsecureLocal && isLoopback)) {
    throw new Error("The portal base URL must use https. Use --allow-insecure-local only for loopback tests.");
  }
  if (net.isIP(hostname) && !allowInsecureLocal && isDisallowedIp(hostname, { allowLoopback: false })) {
    throw new Error("The portal base URL must not target a non-public IP address.");
  }
  return parsed.origin;
}

export async function runAlertCheck({
  baseUrl,
  token,
  timeoutMs = 10_000,
  fetchImpl,
  allowInsecureLocal = false,
} = {}) {
  const origin = resolveBaseUrl(baseUrl, allowInsecureLocal);
  const trimmedToken = typeof token === "string" ? token.trim() : "";
  if (trimmedToken.length < MIN_TOKEN_LENGTH) {
    throw new Error(`PORTAL_METRICS_TOKEN must contain at least ${MIN_TOKEN_LENGTH} characters.`);
  }
  const commonHeaders = { accept: "application/json", "user-agent": "ovanite-portal-alert-check" };

  const doGet = (path, headers) =>
    fetchImpl
      ? fetchImpl(`${origin}${path}`, {
          headers,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(timeoutMs),
        })
      : requestWithSafeLookup(`${origin}${path}`, { headers, timeoutMs, allowInsecureLocal });

  const jsonProbe = async (path, headers = commonHeaders) => {
    try {
      const response = await doGet(path, headers);
      let body = null;
      try {
        const text = fetchImpl ? await readFetchResponseBounded(response) : await response.text();
        body = JSON.parse(text);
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
    const response = await doGet("/api/metrics", {
      accept: "text/plain, application/openmetrics-text;q=0.9",
      "user-agent": "ovanite-portal-alert-check",
      authorization: `Bearer ${trimmedToken}`,
    });
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!response.ok || !isAllowedMetricsContentType(contentType)) {
      metricsError = true;
    } else {
      metricsText = fetchImpl ? await readFetchResponseBounded(response) : await response.text();
    }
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
  const webhook = process.env.ALERT_WEBHOOK_URL ? resolveWebhookUrl(process.env.ALERT_WEBHOOK_URL) : null;
  const token = options.tokenFile
    ? (await readFile(resolve(options.tokenFile), "utf8")).trim()
    : (process.env.PORTAL_METRICS_TOKEN ?? "").trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`PORTAL_METRICS_TOKEN (or --token-file) must contain at least ${MIN_TOKEN_LENGTH} characters.`);
  }

  const evaluation = await runAlertCheck({ baseUrl, token, timeoutMs: options.timeoutMs, allowInsecureLocal: options.allowInsecureLocal });

  let delivery = null;
  if (!evaluation.ok && webhook) {
    delivery = await postAlertWebhook(webhook, evaluation);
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

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main()
    .then(code => { process.exitCode = code; })
    .catch(error => {
      console.error(error instanceof Error ? error.message : "Portal alert check failed.");
      process.exitCode = 1;
    });
}
