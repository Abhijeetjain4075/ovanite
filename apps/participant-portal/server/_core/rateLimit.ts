import { performance } from "node:perf_hooks";
import type { NextFunction, Request, Response } from "express";

/**
 * Dependency-free sliding-window limiter.
 *
 * The limiter is process-local and bounded. It is defence-in-depth for a
 * single Node process, not a distributed/global quota. Multi-instance
 * deployments must also enforce equivalent limits at a shared edge/gateway.
 */

export type RateLimitRule = { windowMs: number; max: number };

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
};

export type RateLimiter = {
  check(key: string, ruleName: string, at?: number): RateLimitDecision;
  reset(): void;
};

const MAX_TRACKED_KEYS = 50_000;

export function createRateLimiter(
  rules: Record<string, RateLimitRule>,
  maxTrackedKeys: number = MAX_TRACKED_KEYS,
): RateLimiter {
  const ruleEntries = Object.entries(rules);
  if (!Number.isSafeInteger(maxTrackedKeys) || maxTrackedKeys < ruleEntries.length + 1) {
    throw new Error("Rate limiter capacity must reserve one overflow bucket per surface.");
  }

  const perSurfaceCap = Math.max(2, Math.floor(maxTrackedKeys / Math.max(1, ruleEntries.length)));
  const surfaces = new Map<string, { buckets: Map<string, number[]>; overflowKey: string; lastSweepAt: number }>();

  for (const [ruleName, rule] of ruleEntries) {
    if (!Number.isSafeInteger(rule.windowMs) || rule.windowMs <= 0 ||
        !Number.isSafeInteger(rule.max) || rule.max <= 0) {
      throw new Error(`Invalid rate-limit rule: ${ruleName}`);
    }
    const overflowKey = `${ruleName}:\u0000overflow`;
    const buckets = new Map<string, number[]>();
    buckets.set(overflowKey, []);
    surfaces.set(ruleName, { buckets, overflowKey, lastSweepAt: Number.NEGATIVE_INFINITY });
  }

  // Sweep a fixed number of oldest buckets per overflow request. Inspect the
  // newest hit (hits[hits.length - 1]) so an actively hammering bucket whose
  // oldest hit expired is never mistakenly evicted and reset.
  function pruneStaleBuckets(ruleName: string, rule: RateLimitRule, at: number, budget = 128) {
    const surface = surfaces.get(ruleName);
    if (!surface) return;
    const { buckets, overflowKey } = surface;
    const candidates: Array<[string, number[]]> = [];
    const iterator = buckets.entries();
    for (let scanned = 0; scanned < budget; scanned += 1) {
      const next = iterator.next();
      if (next.done) break;
      candidates.push(next.value);
    }

    const cutoff = at - rule.windowMs;
    for (const [bucketKey, hits] of candidates) {
      if (bucketKey === overflowKey) {
        buckets.delete(bucketKey);
        buckets.set(bucketKey, hits);
        continue;
      }
      const newestHit = hits[hits.length - 1];
      if (newestHit === undefined || newestHit <= cutoff) {
        buckets.delete(bucketKey);
      } else {
        buckets.delete(bucketKey);
        buckets.set(bucketKey, hits);
      }
    }
  }

  function remember(buckets: Map<string, number[]>, bucketKey: string, hits: number[]) {
    if (buckets.has(bucketKey)) buckets.delete(bucketKey);
    if (buckets.size >= perSurfaceCap) {
      throw new Error("Rate limiter capacity invariant violated.");
    }
    buckets.set(bucketKey, hits);
  }

  const SWEEP_INTERVAL_MS = 60_000;

  return {
    check(key: string, ruleName: string, at: number = performance.now()): RateLimitDecision {
      const rule = rules[ruleName];
      const surface = surfaces.get(ruleName);
      if (!rule || !surface) throw new Error(`Unknown rate-limit rule: ${ruleName}`);
      if (!Number.isFinite(at)) throw new Error("Rate-limit clock value must be finite.");

      if (at - surface.lastSweepAt >= SWEEP_INTERVAL_MS) {
        surface.lastSweepAt = at;
        pruneStaleBuckets(ruleName, rule, at);
      }

      const { buckets, overflowKey } = surface;
      if (!buckets.has(key) && buckets.size >= perSurfaceCap) {
        pruneStaleBuckets(ruleName, rule, at);
      }
      const bucketKey = buckets.has(key) || buckets.size < perSurfaceCap
        ? key
        : overflowKey;
      const windowStart = at - rule.windowMs;
      const previous = buckets.get(bucketKey) ?? [];
      const hits = previous.filter(timestamp => timestamp > windowStart);

      if (hits.length >= rule.max) {
        const oldest = hits[0] ?? at;
        const waitMs = oldest + rule.windowMs - at;
        remember(buckets, bucketKey, hits);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
          remaining: 0,
        };
      }

      hits.push(at);
      remember(buckets, bucketKey, hits);
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: Math.max(0, rule.max - hits.length),
      };
    },

    reset() {
      for (const surface of surfaces.values()) {
        surface.lastSweepAt = Number.NEGATIVE_INFINITY;
        surface.buckets.clear();
        surface.buckets.set(surface.overflowKey, []);
      }
    },
  };
}

export type RateLimitClass = "callback" | "auth" | "read" | "write";

function normalizeRequestPath(path: string): string {
  const withoutQuery = path.split("?", 1)[0] ?? path;
  try {
    return decodeURIComponent(withoutQuery).toLowerCase();
  } catch {
    // Malformed encodings still receive API limits; never fail open.
    return withoutQuery.toLowerCase();
  }
}

/**
 * Classify every API route consistently with Express's default
 * case-insensitive routing. Only GET/HEAD on the cheap liveness endpoint
 * bypass limits; readiness and similarly prefixed paths remain rate-limited.
 */
export function rateLimitClass(method: string, path: string): RateLimitClass | null {
  const normalizedPath = normalizeRequestPath(path);
  const normalizedMethod = method.toUpperCase();
  if (normalizedPath === "/manus-storage" || normalizedPath.startsWith("/manus-storage/")) {
    return "read";
  }
  if (normalizedPath !== "/api" && !normalizedPath.startsWith("/api/")) return null;

  if (
    (normalizedMethod === "GET" || normalizedMethod === "HEAD") &&
    (normalizedPath === "/api/health/live" || normalizedPath === "/api/health/live/")
  ) {
    return null;
  }

  if (normalizedPath === "/api/assessment/callback" ||
      normalizedPath.startsWith("/api/assessment/callback/")) {
    return "callback";
  }
  if (normalizedPath === "/api/oauth" ||
      normalizedPath.startsWith("/api/oauth/") ||
      normalizedPath === "/api/auth" ||
      normalizedPath.startsWith("/api/auth/") ||
      normalizedPath === "/api/trpc/auth.logout" ||
      normalizedPath === "/api/trpc/auth.logout/") {
    return "auth";
  }

  if (normalizedMethod === "GET" || normalizedMethod === "HEAD" || normalizedMethod === "OPTIONS") {
    return "read";
  }
  return "write";
}

/**
 * Numeric proxy-hop trust is safe only when the origin is reachable exclusively
 * through the configured, fixed proxy chain. Keep zero (the default) otherwise.
 * Restrict the range and reject malformed values instead of parseInt's
 * permissive "1garbage" behaviour.
 */
export function parseTrustedProxyHops(value: string | undefined): number {
  const normalized = value?.trim() ?? "";
  if (normalized === "") return 0;
  if (!/^(?:0|[1-5])$/.test(normalized)) {
    throw new Error("TRUST_PROXY_HOPS must be an integer from 0 through 5.");
  }
  return Number(normalized);
}

export const DEFAULT_RATE_LIMITS: Record<RateLimitClass, RateLimitRule> = {
  callback: { windowMs: 60_000, max: 60 },
  auth: { windowMs: 60_000, max: 30 },
  read: { windowMs: 60_000, max: 300 },
  write: { windowMs: 60_000, max: 120 },
};

function expandIpv6(address: string): string[] | null {
  let raw = address.toLowerCase();
  const mappedMatch = raw.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (mappedMatch) {
    const octets = mappedMatch.slice(2).map(Number);
    if (octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    raw = `${mappedMatch[1]}${hi}:${lo}`;
  }
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some(g => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map(g => g.padStart(4, "0"));
}

export function normalizeClientAddress(raw: string): string {
  const cleaned = raw.trim().replace(/^\[|\]$/g, "").split("%", 1)[0] ?? "";
  if (!cleaned) return "unknown";
  if (!cleaned.includes(":")) return cleaned;
  const groups = expandIpv6(cleaned);
  if (!groups) return "unknown";
  // Unwrap IPv4-mapped IPv6 addresses so ::ffff:192.0.2.1 shares a bucket with 192.0.2.1.
  if (
    groups[0] === "0000" && groups[1] === "0000" && groups[2] === "0000" &&
    groups[3] === "0000" && groups[4] === "0000" && groups[5] === "ffff"
  ) {
    const hi = parseInt(groups[6], 16);
    const lo = parseInt(groups[7], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

export function clientKey(req: Request): string {
  // Express's req.ip observes only proxies selected by the explicit trust
  // configuration. Never parse X-Forwarded-For directly.
  return normalizeClientAddress(req.ip || req.socket?.remoteAddress || "");
}

export function createRateLimitMiddleware(
  rules: Record<string, RateLimitRule> = DEFAULT_RATE_LIMITS,
): (req: Request, res: Response, next: NextFunction) => void {
  const limiter = createRateLimiter(rules);

  return (req, res, next) => {
    const surface = rateLimitClass(req.method, req.path);
    if (!surface) return next();

    const decision = limiter.check(clientKey(req), surface);
    res.setHeader("RateLimit-Limit", String(rules[surface].max));
    res.setHeader("RateLimit-Remaining", String(decision.remaining));

    if (!decision.allowed) {
      res.setHeader("Retry-After", String(decision.retryAfterSeconds));
      res.setHeader("Cache-Control", "no-store");
      res.status(429).json({
        error: "Too many requests. Retry later.",
        retryAfterSeconds: decision.retryAfterSeconds,
      });
      return;
    }

    return next();
  };
}
