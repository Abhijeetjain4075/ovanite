import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { eq } from "drizzle-orm";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { registerAssessmentCallbackRoute } from "../portal/assessmentCallbackRoute";
import { closeDb, getDb } from "../db";
import {
  automatedAssessmentRuns,
  decisions,
  evaluations,
  portalAuditChainState,
  portalAuditEvents,
  rubricVersions,
  submissions,
  termsVersions,
  users,
  validationResults,
  withdrawals,
} from "../../drizzle/schema";
import { ENV } from "./env";
import { checkPortalReadiness, createReadinessCache } from "./readiness";
import { registerStorageProxy } from "./storageProxy";
import { createRateLimitMiddleware, parseTrustedProxyHops } from "./rateLimit";
import { describeOperationalFailure } from "./redact";
import {
  createHttpMetricsMiddleware,
  createMetricsHandler,
  createMetricsRegistry,
  createRequestIdMiddleware,
} from "./metrics";
import { createErrorReporter } from "./errorTracking";

// Build identity for logs and metrics. A release name is public, never a secret.
const release = (process.env.RELEASE ?? process.env.GIT_SHA ?? "development").trim();
const metrics = createMetricsRegistry({ release });
const errorReporter = createErrorReporter({
  release,
  webhookUrl: process.env.ERROR_WEBHOOK_URL,
});

function currentRequestId(res: express.Response): string | null {
  const value = res.locals.requestId;
  return typeof value === "string" ? value : null;
}

function isAllowedMutationOrigin(req: express.Request): boolean {
  const fetchSite = req.header("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") return false;

  const originHeader = req.header("origin");
  if (!originHeader) return true;

  let origin: URL;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }

  const configuredBase = ENV.assessmentPortalBaseUrl.trim();
  if (configuredBase) {
    try {
      return origin.origin === new URL(configuredBase).origin;
    } catch {
      return false;
    }
  }
  if (ENV.isProduction && origin.protocol !== "https:") return false;

  const host = req.get("host");
  if (!host) return false;
  return origin.host.toLowerCase() === host.toLowerCase();
}

function resolveFrameAncestors(allowIframe: boolean): string {
  if (!allowIframe) return "'none'";
  const raw = (process.env.OVANITE_IFRAME_ALLOWED_ORIGINS ?? "").trim();
  if (!raw) return "'none'";
  const origins = raw.split(",").map(s => s.trim()).filter(Boolean);
  const valid: string[] = [];
  for (const item of origins) {
    try {
      const parsed = new URL(item);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash) {
        valid.push(parsed.origin);
      }
    } catch {
      // Ignore malformed origins so CSP stays restrictive.
    }
  }
  return valid.length > 0 ? valid.join(" ") : "'none'";
}

async function startServer() {
  const app = express();
  const server = createServer(app);
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  // This portal accepts links and text metadata, not source-archive uploads.
  // Small request limits reduce memory pressure from oversized request bodies.
  app.disable("x-powered-by");

  // Correlation id and metrics run before authentication and rate limiting so
  // rejected traffic is measured and every log line can be tied to a request.
  app.use(createRequestIdMiddleware());
  app.use(createHttpMetricsMiddleware(metrics));
  app.use((_req, res, next) => {
    const allowIframe = ENV.allowIframeCookies;
    const frameAncestors = resolveFrameAncestors(allowIframe);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (frameAncestors === "'none'") res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    const cspDirectives = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com",
      "font-src 'self' https://fonts.gstatic.com https://cdn.fontshare.com",
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      `frame-ancestors ${frameAncestors}`,
    ];
    res.setHeader("Content-Security-Policy", cspDirectives.join("; "));
    // Only in production: local and test traffic is plain HTTP, and HSTS there
    // would pin a scheme the developer cannot serve. Subdomains are excluded
    // deliberately—sibling hosts may still be HTTP-only—so this header cannot
    // lock a domain the portal does not own the TLS story for.
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=15552000");
    }
    next();
  });
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Trust only a bounded number of proxy hops. With the default of zero,
  // req.ip is the socket address and X-Forwarded-For cannot be spoofed to
  // evade per-client rate limits. Set TRUST_PROXY_HOPS only behind a known proxy.
  const proxyHops = parseTrustedProxyHops(process.env.TRUST_PROXY_HOPS);
  if (proxyHops > 0) app.set("trust proxy", proxyHops);

  // Anonymous abuse protection for every API surface. Only the cheap liveness
  // endpoint is exempt; readiness probes are read-limited and short-TTL cached.
  // Static assets outside /api are never limited.
  app.use(createRateLimitMiddleware());

  // The callback route registers its own bounded JSON parser before its handler.
  // Production and HTTP tests share this exact route-registration function.
  registerAssessmentCallbackRoute(app);

  // Remaining application APIs share bounded body parsers.
  app.use("/api", express.json({ limit: "1mb" }));
  app.use("/api", express.urlencoded({ limit: "32kb", extended: false, parameterLimit: 100 }));

  // Liveness proves only that the process can answer HTTP requests.
  app.get(["/api/health/live", "/api/health/live/"], (_req, res) => res.json({ status: "ok" }));

  // Readiness also verifies secrets/configuration, database connectivity, and
  // every table required for submissions, terms, evaluations, and audit history.
  // Keep /api/health as a backwards-compatible readiness check; it must not
  // report "ok" merely because the Node process started.
  const cachedPortalReadiness = createReadinessCache(() => checkPortalReadiness(process.env, async () => {
      const db = await getDb();
      if (!db) throw new Error("Database is not configured or unavailable.");
      await db.select().from(users).limit(0);
      await db.select().from(termsVersions).limit(0);
      await db.select().from(submissions).limit(0);
      await db.select().from(rubricVersions).limit(0);
      await db.select().from(validationResults).limit(0);
      await db.select().from(evaluations).limit(0);
      await db.select().from(decisions).limit(0);
      await db.select().from(withdrawals).limit(0);
      await db.select().from(automatedAssessmentRuns).limit(0);
      await db.select().from(portalAuditEvents).limit(0);
      const [chainState] = await db.select({ id: portalAuditChainState.id })
        .from(portalAuditChainState)
        .where(eq(portalAuditChainState.id, 1))
        .limit(1);
      if (!chainState) throw new Error("Audit chain state row is missing.");
    }), 5_000);

  const readinessHandler: express.RequestHandler = (_req, res, next) => {
    void cachedPortalReadiness().then(result => {
      metrics.countReadiness(result.ready ? "ready" : "not_ready");
      if (!result.ready) {
        // Only variable names or a generic probe label are logged—never values.
        console.warn("[Readiness] Portal is not ready:", result.missing);
        res.status(503).json({ status: "not_ready" });
        return;
      }
      res.status(200).json({ status: "ready" });
    }).catch(error => {
      metrics.countError("readiness_probe");
      errorReporter.report("readiness_probe", error, {
        requestId: currentRequestId(res),
      });
      next(error);
    });
  };
  app.get("/api/health", readinessHandler);
  app.get("/api/health/ready", readinessHandler);
  // Scraping requires a long METRICS_TOKEN. Without one the route does not
  // exist, so traffic volumes and error rates are never public.
  app.get(
    "/api/metrics",
    createMetricsHandler({ registry: metrics, token: process.env.METRICS_TOKEN }),
  );
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  registerOAuthRoutes(app);
  // Storage helpers hand clients `/manus-storage/<key>` links; without this
  // mount those links fall through to the SPA fallback and return HTML.
  registerStorageProxy(app);

  // Defense-in-depth CSRF check for state-changing tRPC requests.
  app.use("/api/trpc", (req, res, next) => {
    const method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      next();
      return;
    }
    if (!isAllowedMutationOrigin(req)) {
      res.status(403).json({ error: "Cross-origin request rejected." });
      return;
    }
    next();
  });

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
      allowBatching: false,
      onError({ error, path, req }) {
        if (error.code === "INTERNAL_SERVER_ERROR") {
          metrics.countError("trpc_internal");
          errorReporter.report("trpc_internal", error.cause ?? error, {
            requestId: typeof req.res?.locals.requestId === "string" ? req.res.locals.requestId : null,
          });
          console.error(describeOperationalFailure(path ? `trpc_${path.replace(/[^A-Za-z0-9_]/g, "_")}` : "trpc_internal", error.cause ?? error));
        }
      },
    })
  );

  // Do not return parser stack traces or request contents to clients.
  app.use("/api", (error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const details = typeof error === "object" && error !== null
      ? error as { status?: unknown; statusCode?: unknown; type?: unknown }
      : {};
    const status = details.status === 413 || details.statusCode === 413 || details.type === "entity.too.large"
      ? 413
      : details.status === 400 || details.statusCode === 400 || details.type === "entity.parse.failed"
        ? 400
        : 500;
    if (status === 500) {
      metrics.countError("http_request");
      errorReporter.report("http_request", error, {
        requestId: currentRequestId(res),
      });
    }
    res.status(status).json({
      error: status === 413
        ? "Request body exceeds the allowed limit."
        : status === 400
          ? "Invalid request body."
          : "Request could not be processed.",
    });
  });

  // Unknown API paths must not fall through to the SPA fallback below, which
  // would answer a client with HTML and HTTP 200 instead of a JSON 404.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => {
    console.error(describeOperationalFailure("server_runtime", error));
    metrics.countError("server_runtime");
    errorReporter.report("server_runtime", error);
    process.exit(1);
  });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully.`);
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    forceTimer.unref?.();
    server.close(() => {
      void closeDb()
        .catch(error => console.error(describeOperationalFailure("db_shutdown", error)))
        .finally(() => {
          clearTimeout(forceTimer);
          process.exit(0);
        });
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch(error => {
  console.error(describeOperationalFailure("server_start", error));
  metrics.countError("server_start");
  errorReporter.report("server_start", error);
  process.exit(1);
});
