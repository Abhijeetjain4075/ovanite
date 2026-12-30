#!/usr/bin/env node
/**
 * Bounded load test for a deliberately selected HTTP target.
 *
 * Security invariants:
 * - HTTPS and an explicit hostname allowlist are required unless
 *   --allow-insecure-local is passed for loopback tests.
 * - Resolved IPs are checked at TCP connect time via a custom DNS lookup so
 *   DNS rebinding cannot redirect traffic to private, loopback, or metadata IPs.
 * - Redirects are never followed and Host header overrides are forbidden.
 *
 * Latency covers the complete response body (not only time-to-first-byte).
 * Response bodies and latency samples are capped so a target cannot exhaust
 * the runner's memory. A real SLO verdict still requires representative data.
 *
 * Exit codes: 0 = objectives met, 1 = invalid usage, 2 = objective breached.
 */
import dns from "node:dns";
import { realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const DEFAULTS = {
  concurrency: 10,
  duration: 10,
  p95: 1_000,
  maxErrorRate: 0.01,
  timeoutMs: 5_000,
  maxResponseBytes: 1_048_576,
};
const MAX_CONCURRENCY = 100;
const MAX_LATENCY_SAMPLES = 20_000;

const USAGE = `Usage: node scripts/load-test.mjs --url <https URL> --allowed-hosts <h1,h2> [options]

Options:
  --url <url>               Target URL (required; HTTPS unless --allow-insecure-local)
  --allowed-hosts <hosts>   Comma-separated host allowlist (or OVANITE_LOAD_TEST_ALLOWED_HOSTS)
  --allow-insecure-local    Allow http:// and loopback IPs (127.0.0.0/8, ::1) for local tests
  --concurrency <n>         Parallel workers (default ${DEFAULTS.concurrency}, max ${MAX_CONCURRENCY})
  --duration <seconds>      Test duration (default ${DEFAULTS.duration}, max 300)
  --p95 <milliseconds>      Full-response p95 objective (default ${DEFAULTS.p95})
  --max-error-rate <ratio>  Maximum non-2xx ratio (default ${DEFAULTS.maxErrorRate})
  --timeout <milliseconds>  Per-request timeout (default ${DEFAULTS.timeoutMs})
  --max-response-bytes <n>  Max body bytes per response (default ${DEFAULTS.maxResponseBytes})
  --header <name: value>    Extra request header, repeatable (Host is forbidden)
  --json                    Print only the machine-readable summary`;

function parseIpv4Octets(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isDisallowedIpv4Octets([a, b, c], { allowLoopback = false } = {}) {
  if (a === 0) return true; // 0.0.0.0/8 "this host on this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return !allowLoopback; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 deprecated 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast (224/4), reserved (240/4), broadcast
  return false;
}

function expandIpv6(address) {
  let normalized = address.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const tail = normalized.slice(lastColon + 1);
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(missing).fill("0"), ...right]
    : left;
  if (groups.length !== 8) return null;
  const values = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    values.push(parseInt(group, 16));
  }
  return values;
}

/**
 * Returns true if the literal IP address is non-global (loopback, private,
 * link-local, CGNAT, benchmark, multicast, reserved, or embedded transition
 * ranges such as ::ffff:, ::ffff:0:0:0/96, 64:ff9b::, and 2002::).
 */
export function isDisallowedIp(rawAddress, { allowLoopback = false } = {}) {
  const cleaned = String(rawAddress ?? "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%", 1)[0];
  const version = net.isIP(cleaned);
  if (version === 4) {
    const octets = parseIpv4Octets(cleaned);
    return !octets || isDisallowedIpv4Octets(octets, { allowLoopback });
  }
  if (version === 6) {
    const g = expandIpv6(cleaned);
    if (!g) return true;
    const allZeroPrefix6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    // :: unspecified
    if (allZeroPrefix6 && g[6] === 0 && g[7] === 0) return true;
    // ::1 loopback
    if (allZeroPrefix6 && g[6] === 0 && g[7] === 1) return !allowLoopback;
    // ::/96 deprecated IPv4-compatible
    if (allZeroPrefix6) return true;
    // ::ffff:0:0/96 IPv4-mapped
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isDisallowedIpv4Octets([(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff], { allowLoopback });
    }
    // ::ffff:0:0:0/96 RFC 2765 SIIT IPv4-translated
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      return true;
    }
    // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
    // 100::/64 discard prefix
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001::/32 Teredo, 2001:3::/32 AMT, 2001:10::/28 ORCHID, 2001:20::/28 ORCHIDv2, 2001:db8::/32 docs
    if (g[0] === 0x2001) {
      if (g[1] === 0x0000 || g[1] === 0x0003 || g[1] === 0x0db8) return true;
      if ((g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020) return true;
    }
    // 2002::/16 6to4
    if (g[0] === 0x2002) return true;
    // 3fff::/20 RFC 9637 documentation
    if (g[0] === 0x3fff && (g[1] & 0xf000) === 0x0000) return true;
    // 5f00::/16 SRv6 SIDs
    if (g[0] === 0x5f00) return true;
    // fc00::/7 unique local
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 deprecated site-local
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

/**
 * Returns a net.connect-compatible DNS lookup callback that validates every
 * resolved address before allowing a socket connection.
 */
function isLoopbackAddress(address) {
  return !isDisallowedIp(address, { allowLoopback: true }) && isDisallowedIp(address, { allowLoopback: false });
}

export function createSafeLookup({ allowInsecureLocal = false, loopbackOnly = false, resolveImpl = dns.lookup } = {}) {
  const isAllowed = (address) => {
    if (loopbackOnly) return isLoopbackAddress(address);
    return !isDisallowedIp(address, { allowLoopback: allowInsecureLocal });
  };
  return (hostname, options, callback) => {
    const opts = typeof options === "function" ? {} : (options ?? {});
    const cb = typeof options === "function" ? options : callback;
    const host = String(hostname ?? "").replace(/^\[|\]$/g, "").replace(/\.$/, "").split("%", 1)[0];

    if (net.isIP(host)) {
      if (!isAllowed(host)) {
        cb(new Error("Target IP address is disallowed (non-public address)."));
        return;
      }
      const family = net.isIP(host);
      if (opts.family && opts.family !== 0 && opts.family !== family) {
        cb(new Error("Resolved IP address family does not match requested family."));
        return;
      }
      if (opts.all) cb(null, [{ address: host, family }]);
      else cb(null, host, family);
      return;
    }

    resolveImpl(host, { all: true, verbatim: true }, (error, results) => {
      if (error) {
        cb(error);
        return;
      }
      const records = Array.isArray(results) ? results : [];
      if (records.length === 0) {
        cb(new Error("DNS lookup returned no addresses."));
        return;
      }
      for (const record of records) {
        if (!record?.address || !isAllowed(record.address)) {
          cb(new Error("Target hostname resolved to a disallowed IP address."));
          return;
        }
      }
      const filtered = opts.family && opts.family !== 0
        ? records.filter(record => record.family === opts.family)
        : records;
      if (filtered.length === 0) {
        cb(new Error("DNS lookup returned no addresses matching requested family."));
        return;
      }
      if (opts.all) cb(null, filtered);
      else cb(null, filtered[0].address, filtered[0].family);
    });
  };
}

const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "upgrade",
]);

export function normalizeHeaders(rawHeaders) {
  const normalized = {};
  for (const [rawName, rawValue] of Object.entries(rawHeaders ?? {})) {
    const name = String(rawName).trim().toLowerCase();
    const headerValue = String(rawValue).trim();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name) || /[\x00-\x08\x0a-\x1f\x7f]/.test(headerValue)) {
      throw new Error("Invalid --header name or value.");
    }
    if (FORBIDDEN_HEADERS.has(name)) {
      throw new Error(`Overriding the ${name} header is forbidden.`);
    }
    normalized[name] = headerValue;
  }
  return normalized;
}

export function parseArgs(argv) {
  const options = {
    ...DEFAULTS,
    url: null,
    allowedHosts: null,
    allowInsecureLocal: false,
    headers: {},
    json: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`Missing value for ${flag}`);
      index += 1;
      return next;
    };
    switch (flag) {
      case "--url": options.url = value(); break;
      case "--allowed-hosts": options.allowedHosts = value(); break;
      case "--allow-insecure-local": options.allowInsecureLocal = true; break;
      case "--concurrency": options.concurrency = Number(value()); break;
      case "--duration": options.duration = Number(value()); break;
      case "--p95": options.p95 = Number(value()); break;
      case "--max-error-rate": options.maxErrorRate = Number(value()); break;
      case "--timeout": options.timeoutMs = Number(value()); break;
      case "--max-response-bytes": options.maxResponseBytes = Number(value()); break;
      case "--header": {
        const header = value();
        const separator = header.indexOf(":");
        if (separator <= 0) throw new Error("Invalid --header value.");
        const name = header.slice(0, separator);
        const headerValue = header.slice(separator + 1);
        const entry = normalizeHeaders({ [name]: headerValue });
        Object.assign(options.headers, entry);
        break;
      }
      case "--json": options.json = true; break;
      case "--help":
      case "-h": options.help = true; break;
      default: throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return options;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map(item => item.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean),
  );
}

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost") return true;
  if (net.isIP(host)) return !isDisallowedIp(host, { allowLoopback: true }) && isDisallowedIp(host, { allowLoopback: false });
  return false;
}

export function validateOptions(options, env = process.env) {
  const rawUrl = String(options.url ?? "");
  if (!rawUrl || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error("--url must be an absolute HTTPS URL without control characters.");
  }
  let url;
  try { url = new URL(rawUrl); }
  catch { throw new Error("--url must be an absolute HTTPS URL."); }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("--url must use https (or http only with --allow-insecure-local for loopback).");
  }
  if (url.username || url.password) throw new Error("--url must not contain credentials.");

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) throw new Error("--url must include a hostname.");

  if (options.allowInsecureLocal) {
    if (!isLoopbackHostname(host)) {
      throw new Error("--allow-insecure-local may only be used against loopback hosts (localhost, 127.0.0.1, [::1]).");
    }
  } else {
    if (url.protocol !== "https:") {
      throw new Error("--url must use https. Use --allow-insecure-local only for loopback tests.");
    }
    const allowed = parseAllowlist(options.allowedHosts ?? env.OVANITE_LOAD_TEST_ALLOWED_HOSTS ?? "");
    if (allowed.size === 0 || !allowed.has(host)) {
      throw new Error("Target hostname is not in the explicit allowlist (--allowed-hosts or OVANITE_LOAD_TEST_ALLOWED_HOSTS).");
    }
    if (net.isIP(host) && isDisallowedIp(host, { allowLoopback: false })) {
      throw new Error("Target IP address is disallowed (non-public address).");
    }
  }

  options.headers = normalizeHeaders(options.headers);

  const bounded = (name, min, max) => {
    if (!Number.isSafeInteger(options[name]) || options[name] < min || options[name] > max) {
      throw new Error(`--${name.replace(/[A-Z]/g, char => `-${char.toLowerCase()}`)} must be an integer between ${min} and ${max}.`);
    }
  };
  bounded("concurrency", 1, MAX_CONCURRENCY);
  bounded("duration", 1, 300);
  bounded("p95", 1, 600_000);
  bounded("timeoutMs", 100, 120_000);
  bounded("maxResponseBytes", 1, 10 * 1024 * 1024);
  if (!Number.isFinite(options.maxErrorRate) || options.maxErrorRate < 0 || options.maxErrorRate > 1) {
    throw new Error("--max-error-rate must be between 0 and 1.");
  }
  return url;
}

export function percentile(sorted, ratio) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index];
}

function createLatencyBucket() {
  const samples = [];
  let count = 0;
  return {
    record(value) {
      count += 1;
      if (samples.length < MAX_LATENCY_SAMPLES) {
        samples.push(value);
        return;
      }
      const candidate = Math.floor(Math.random() * count);
      if (candidate < MAX_LATENCY_SAMPLES) samples[candidate] = value;
    },
    summarize() {
      const sorted = [...samples].sort((a, b) => a - b);
      return {
        sampleCount: sorted.length,
        sampleLimit: MAX_LATENCY_SAMPLES,
        percentileMethod: "nearest-rank over bounded reservoir sample",
        p50: percentile(sorted, 0.5),
        p90: percentile(sorted, 0.9),
        p95: percentile(sorted, 0.95),
        p99: percentile(sorted, 0.99),
        maxSampled: sorted.at(-1) ?? 0,
      };
    },
  };
}

function sendOnce(url, options, lookup) {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolveReq, rejectReq) => {
    let settled = false;
    const finishOk = (status) => {
      if (settled) return;
      settled = true;
      resolveReq(status);
    };
    const finishErr = (error) => {
      if (settled) return;
      settled = true;
      rejectReq(error);
    };

    const req = client.request(
      url,
      {
        method: "GET",
        headers: options.headers,
        lookup,
        agent: false,
      },
      (res) => {
        let received = 0;
        res.on("data", (chunk) => {
          received += chunk.length;
          if (received > options.maxResponseBytes) {
            const error = new Error("response_body_too_large");
            error.code = "RESPONSE_BODY_TOO_LARGE";
            res.destroy();
            req.destroy();
            finishErr(error);
          }
        });
        res.on("end", () => finishOk(res.statusCode ?? 0));
        res.on("error", finishErr);
      },
    );

    const timer = setTimeout(() => {
      const error = new Error("request_timeout");
      error.code = "TIMEOUT";
      req.destroy(error);
      finishErr(error);
    }, options.timeoutMs);
    timer.unref?.();

    req.on("close", () => clearTimeout(timer));
    req.on("error", finishErr);
    req.end();
  });
}

export async function runLoadTest(options, { lookupImpl } = {}) {
  const url = validateOptions(options);
  const safeLookup = lookupImpl ?? createSafeLookup({ allowInsecureLocal: options.allowInsecureLocal, loopbackOnly: options.allowInsecureLocal });

  const allLatency = createLatencyBucket();
  const okLatency = createLatencyBucket();
  const errorLatency = createLatencyBucket();
  let measured = 0;
  let ok = 0;
  let failed = 0;
  let statusErrors = 0;
  let networkErrors = 0;
  let responseTooLargeErrors = 0;
  const startedAt = performance.now();
  const deadline = startedAt + options.duration * 1_000;

  async function worker() {
    while (performance.now() < deadline) {
      const requestStarted = performance.now();
      let succeeded = false;
      try {
        const status = await sendOnce(url, options, safeLookup);
        if (status >= 200 && status < 300) {
          ok += 1;
          succeeded = true;
        } else {
          failed += 1;
          statusErrors += 1;
        }
      } catch (error) {
        failed += 1;
        if (error && typeof error === "object" && error.code === "RESPONSE_BODY_TOO_LARGE") {
          responseTooLargeErrors += 1;
        } else {
          networkErrors += 1;
        }
      } finally {
        const elapsedMs = performance.now() - requestStarted;
        measured += 1;
        allLatency.record(elapsedMs);
        if (succeeded) okLatency.record(elapsedMs);
        else errorLatency.record(elapsedMs);
      }
    }
  }

  await Promise.all(Array.from({ length: options.concurrency }, () => worker()));

  const elapsedSeconds = Math.max(0.001, (performance.now() - startedAt) / 1_000);
  const errorRate = measured === 0 ? 1 : failed / measured;
  const latencySummary = allLatency.summarize();
  const okLatencySummary = okLatency.summarize();
  const errorLatencySummary = errorLatency.summarize();
  const evaluatedP95 = okLatencySummary.sampleCount > 0 ? okLatencySummary.p95 : latencySummary.p95;

  const summary = {
    target: url.origin + url.pathname,
    concurrency: options.concurrency,
    durationSeconds: Number(elapsedSeconds.toFixed(2)),
    requests: measured,
    requestsPerSecond: Number((measured / elapsedSeconds).toFixed(2)),
    ok,
    failed,
    statusErrors,
    networkErrors,
    responseTooLargeErrors,
    errorRate: Number(errorRate.toFixed(4)),
    latencyMs: latencySummary,
    okLatencyMs: okLatencySummary,
    errorLatencyMs: errorLatencySummary,
    maxResponseBytes: options.maxResponseBytes,
    objectives: { p95Ms: options.p95, maxErrorRate: options.maxErrorRate },
    passed: true,
  };

  if (measured === 0 || latencySummary.sampleCount === 0) summary.passed = false;
  if (evaluatedP95 > options.p95 || errorRate > options.maxErrorRate) summary.passed = false;
  return summary;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.info(USAGE);
      return;
    }
    validateOptions(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const summary = await runLoadTest(options);
  if (options.json) {
    console.info(JSON.stringify(summary));
  } else {
    console.info(`Target            ${summary.target}`);
    console.info(`Concurrency       ${summary.concurrency}`);
    console.info(`Duration          ${summary.durationSeconds}s`);
    console.info(`Requests          ${summary.requests} (${summary.requestsPerSecond}/s)`);
    console.info(`Errors            ${summary.failed} (rate ${summary.errorRate})`);
    console.info(`Large bodies      ${summary.responseTooLargeErrors}`);
    console.info(`Latency (all)     p50 ${summary.latencyMs.p50}ms  p90 ${summary.latencyMs.p90}ms  p95 ${summary.latencyMs.p95}ms  p99 ${summary.latencyMs.p99}ms  max sampled ${summary.latencyMs.maxSampled}ms`);
    console.info(`Latency (ok)      p50 ${summary.okLatencyMs.p50}ms  p95 ${summary.okLatencyMs.p95}ms  samples ${summary.okLatencyMs.sampleCount}`);
    console.info(`Latency (error)   p50 ${summary.errorLatencyMs.p50}ms  p95 ${summary.errorLatencyMs.p95}ms  samples ${summary.errorLatencyMs.sampleCount}`);
    console.info(`Objectives        p95 <= ${options.p95}ms, error rate <= ${options.maxErrorRate}`);
    console.info(summary.passed ? "Result            PASS" : "Result            FAIL");
  }
  process.exitCode = summary.passed ? 0 : 2;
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
  await main();
}
