/**
 * Ovanite intake API — Worker entrypoint.
 *
 * Routing, CORS and request identity live here; the contract lives in
 * `core.js`. CORS is an explicit allowlist: an unknown browser origin is refused
 * rather than reflected, and no credentials are ever accepted. Attachments are
 * written to the R2 binding `FILES` and are only readable with the operator
 * token — there is no public download route.
 */
import {
  handleAdminFile,
  handleAdminLogin,
  handleAdminLogout,
  handleAdminReviewFile,
  handleAdminReviewSubmission,
  handleAdminSession,
  handleAdminSubmissions,
  resolveAdminAuth,
} from "./admin.js";
import {
  ADMIN_PAGE_CSP,
  ADMIN_PAGE_CSS,
  ADMIN_PAGE_HTML,
  ADMIN_PAGE_JS,
} from "./admin-page.js";
import {
  handleDeleteSubmission,
  handleFileDownload,
  handleFileList,
  handleList,
  handleStatus,
  handleSubmission,
  handleSubmissionStatus,
} from "./core.js";
import { mirrorFromEnv } from "./mirror-supabase.js";
import {
  handleApplicationStatus,
  handleApplicationSubmit,
  handlePublicVacancies,
  handlePublicVacancyDetail,
} from "./recruitment-core.js";
import { handleRecruitmentAdmin } from "./recruitment-admin.js";
import {
  RECRUITMENT_PAGE_CSP,
  RECRUITMENT_PAGE_CSS,
  RECRUITMENT_PAGE_HTML,
  RECRUITMENT_PAGE_JS,
} from "./recruitment-page.js";
import { ensureRecruitmentSchema } from "./recruitment-schema.js";
import { createRecruitmentStore } from "./recruitment-store.js";
import { ensureSchema } from "./schema.js";
import { createD1Store } from "./store-d1.js";

const DEFAULT_ALLOWED_ORIGINS = ["https://ovanite.vercel.app"];
const HEALTHZ_CACHE_TTL_MS = 60_000;
let healthzCache = { expiresAt: 0, mirrorState: "not_configured" };
let healthzInFlight = null;

async function cachedHealthz(store, mirror) {
  const now = Date.now();
  if (healthzCache.expiresAt > now) {
    return healthzCache.mirrorState;
  }
  if (!healthzInFlight) {
    healthzInFlight = (async () => {
      await store.ping();
      let mirrorState = "not_configured";
      if (mirror) {
        try {
          await mirror.ping();
          mirrorState = "ok";
        } catch {
          mirrorState = "unavailable";
        }
      }
      healthzCache = { expiresAt: Date.now() + HEALTHZ_CACHE_TTL_MS, mirrorState };
      return mirrorState;
    })().finally(() => {
      healthzInFlight = null;
    });
  }
  return healthzInFlight;
}

function allowedOrigins(env) {
  const configured = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;
}

function corsHeaders(origin, allowlist) {
  if (!origin || !allowlist.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    // Only the public submission shape is allowed cross-origin. Operator calls
    // carry a bearer token and are made by scripts, never by a browser, so a
    // page running on the site origin cannot replay a stolen token either.
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

/**
 * Headers for a refused browser origin.
 *
 * Without these a refused origin reaches the browser as an opaque network
 * failure, so a visitor on a deployment that was never registered is told the
 * service is unreachable when it is only refusing their origin. Echoing the
 * refused origin back lets the client say what actually happened. Nothing is
 * granted: the response is a 403 carrying a static error code, no record data,
 * no credentials and no readable route.
 */
function refusalHeaders(origin) {
  if (!origin) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "60",
    vary: "origin",
  };
}

const PUBLIC_POST_PATHS = new Set([
  "/api/intake",
  "/api/intake/status",
  "/api/careers/applications",
  "/api/careers/status",
]);

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

let warnedMissingRateSalt = false;

function resolveRateSalt(env) {
  const configured = typeof env.RATE_SALT === "string" ? env.RATE_SALT.trim() : "";
  if (configured) return configured;
  const isTest =
    typeof globalThis.process !== "undefined" &&
    globalThis.process?.env?.NODE_ENV === "test";
  if (isTest || env.ALLOW_DEFAULT_RATE_SALT === "1") {
    if (!isTest && !warnedMissingRateSalt) {
      warnedMissingRateSalt = true;
      console.warn(JSON.stringify({ level: "warn", event: "intake_rate_salt_unset" }));
    }
    return "ovanite-intake";
  }
  const error = new Error("RATE_SALT is required in production.");
  error.code = "rate_salt_missing";
  throw error;
}

function applyCors(response, cors, refusal, allowlisted) {
  const headers = allowlisted
    ? cors
    : response.status === 403
      ? refusal
      : {};
  for (const [header, value] of Object.entries(headers)) {
    response.headers.set(header, value);
  }
  return response;
}

function methodNotAllowedPlain(allow) {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { allow, ...SECURITY_HEADERS },
  });
}

/** Narrow R2 surface the contract needs: put, get, delete. */
function createR2Attachments(bucket) {
  return {
    async put(key, bytes, meta) {
      await bucket.put(key, bytes, {
        httpMetadata: { contentType: meta.contentType },
        customMetadata: {
          originalName: meta.originalName,
          submissionId: meta.submissionId,
        },
      });
    },
    async get(key) {
      return bucket.get(key);
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

export { allowedOrigins, corsHeaders, refusalHeaders };

/**
 * Serves the static admin shell and its assets. Returns null for any other
 * path. The shell is safe to serve when the database is down: it contains no
 * data and every API call still fails closed.
 */
function adminPageResponse(url, request) {
  if (url.pathname === "/admin" || url.pathname === "/admin/") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(ADMIN_PAGE_HTML, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": ADMIN_PAGE_CSP,
        ...SECURITY_HEADERS,
      },
    });
  }
  if (url.pathname === "/admin/assets/admin.js") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(ADMIN_PAGE_JS, {
      status: 200,
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        ...SECURITY_HEADERS,
      },
    });
  }
  if (
    url.pathname === "/admin/recruitment" ||
    url.pathname === "/admin/recruitment/"
  ) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(RECRUITMENT_PAGE_HTML, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "x-frame-options": "DENY",
        "content-security-policy": RECRUITMENT_PAGE_CSP,
        ...SECURITY_HEADERS,
      },
    });
  }
  if (url.pathname === "/admin/assets/recruitment.js") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(RECRUITMENT_PAGE_JS, {
      status: 200,
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        ...SECURITY_HEADERS,
      },
    });
  }
  if (url.pathname === "/admin/assets/recruitment.css") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(RECRUITMENT_PAGE_CSS, {
      status: 200,
      headers: {
        "content-type": "text/css; charset=utf-8",
        ...SECURITY_HEADERS,
      },
    });
  }
  if (url.pathname === "/admin/assets/admin.css") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowedPlain("GET");
    }
    return new Response(ADMIN_PAGE_CSS, {
      status: 200,
      headers: {
        "content-type": "text/css; charset=utf-8",
        ...SECURITY_HEADERS,
      },
    });
  }
  return null;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const allowlist = allowedOrigins(env);
    const origin = request.headers.get("origin");
    const allowlisted = !origin || allowlist.includes(origin);
    const cors = corsHeaders(origin, allowlist);
    // Refusal CORS headers apply only to public POST endpoints and their
    // preflight OPTIONS requests, never to GET, 404, 503 or /api/admin/*.
    const refusal = allowlisted ? {} : refusalHeaders(origin);
    const requestId = crypto.randomUUID();

    if (request.method === "OPTIONS") {
      const headers = allowlisted
        ? cors
        : PUBLIC_POST_PATHS.has(url.pathname)
          ? refusal
          : {};
      return new Response(null, {
        status: 204,
        headers: { ...SECURITY_HEADERS, ...headers },
      });
    }

    const staticAdmin = adminPageResponse(url, request);
    if (staticAdmin) return staticAdmin;

    if (!env.DB) {
      return Response.json(
        { ok: false, error: "unavailable" },
        {
          status: 503,
          headers: {
            ...(allowlisted ? cors : {}),
            ...SECURITY_HEADERS,
          },
        },
      );
    }

    const store = createD1Store(env.DB);
    const attachments = env.FILES ? createR2Attachments(env.FILES) : null;

    // Supabase is an off-host mirror, never the write path: D1 + R2 store the
    // submission first. A paused project (the free plan pauses after a week
    // without traffic), a full bucket or a bad key therefore degrades to "the
    // copy is behind", which `--sync` repairs — never to a lost submission.
    let mirror = null;
    try {
      mirror = mirrorFromEnv(env, {
        log: (entry) => console.error(JSON.stringify({ ...entry, requestId })),
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "intake_mirror_config_invalid",
          requestId,
          message: error instanceof Error ? error.message : "unknown",
        }),
      );
      mirror = null;
    }

    // The owner console is disabled (404) unless a valid owner email and a
    // code secret are configured. A malformed value fails closed and is logged
    // without echoing it.
    let adminAuth = null;
    try {
      adminAuth = await resolveAdminAuth(env);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "intake_admin_config_invalid",
          requestId,
          message: error instanceof Error ? error.message : "unknown",
        }),
      );
      adminAuth = null;
    }

    const rateSalt = resolveRateSalt(env);
    const trustCfConnectingIp = String(env.TRUST_CF_CONNECTING_IP ?? "1").trim() !== "0";
    const trustForwardedFor = String(env.TRUST_X_FORWARDED_FOR ?? "").trim() === "1";
    const forwardedHops = Math.max(1, Math.trunc(Number(env.TRUST_X_FORWARDED_FOR_HOPS) || 1));
    const trimmedToken =
      typeof env.INTAKE_ADMIN_TOKEN === "string"
        ? env.INTAKE_ADMIN_TOKEN.trim()
        : undefined;

    const operatorDeps = {
      store,
      attachments,
      mirror,
      storeName: "d1",
      token: trimmedToken,
      rateSalt,
      trustCfConnectingIp,
      trustForwardedFor,
      forwardedHops,
      now: Date.now(),
      requestId,
      // Only present when the runtime can keep the isolate alive after the
      // response; otherwise the caller awaits the mirror and failures are still
      // swallowed by the mirror wrapper.
      waitUntil:
        ctx && typeof ctx.waitUntil === "function"
          ? (task) => ctx.waitUntil(task)
          : undefined,
    };
    const adminDeps = { ...operatorDeps, adminAuth };
    const recruitmentStore = createRecruitmentStore(env.DB);
    const careersAdminDeps = {
      ...adminDeps,
      rec: recruitmentStore,
    };
    const publicCareersDeps = {
      store: recruitmentStore,
      attachments,
      now: Date.now(),
      rateSalt,
      trustCfConnectingIp,
      trustForwardedFor,
      forwardedHops,
      allowedOrigins: allowlist,
      requestId,
    };

    try {
      await ensureSchema(env.DB);
      await ensureRecruitmentSchema(env.DB);

      if (url.pathname === "/healthz") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return Response.json(
            { ok: false, error: "method_not_allowed" },
            { status: 405, headers: { ...cors, ...SECURITY_HEADERS, allow: "GET, HEAD" } },
          );
        }
        const mirrorState = await cachedHealthz(store, mirror);
        return Response.json(
          { ok: true, store: "d1", mirror: mirrorState },
          { headers: { ...cors, ...SECURITY_HEADERS } },
        );
      }

      if (url.pathname === "/api/admin/login") {
        return await handleAdminLogin(request, adminDeps);
      }
      if (url.pathname === "/api/admin/session") {
        return await handleAdminSession(request, adminDeps);
      }
      if (url.pathname === "/api/admin/logout") {
        return await handleAdminLogout(request, adminDeps);
      }
      if (url.pathname === "/api/admin/submissions") {
        return await handleAdminSubmissions(request, adminDeps);
      }
      if (/^\/api\/admin\/submissions\/[^/]+\/review$/.test(url.pathname)) {
        return await handleAdminReviewSubmission(request, adminDeps);
      }
      if (/^\/api\/admin\/files\/[^/]+\/review$/.test(url.pathname)) {
        return await handleAdminReviewFile(request, adminDeps);
      }
      if (/^\/api\/admin\/files\/[^/]+$/.test(url.pathname)) {
        return await handleAdminFile(request, adminDeps);
      }
      if (url.pathname.startsWith("/api/admin/careers/")) {
        const response = await handleRecruitmentAdmin(
          request,
          { ...careersAdminDeps, now: Date.now() },
          url,
        );
        if (response) return response;
      }
      if (url.pathname.startsWith("/api/admin/")) {
        return Response.json(
          { ok: false, error: "not_found" },
          { status: 404, headers: { ...SECURITY_HEADERS } },
        );
      }

      if (url.pathname === "/api/status") {
        return await handleStatus(request, operatorDeps);
      }

      if (url.pathname === "/api/files") {
        return await handleFileList(request, operatorDeps);
      }

      if (url.pathname.startsWith("/api/files/")) {
        return await handleFileDownload(request, operatorDeps);
      }

      if (url.pathname === "/api/careers/vacancies") {
        const response = await handlePublicVacancies(request, publicCareersDeps);
        return applyCors(response, cors, {}, allowlisted);
      }

      if (url.pathname.startsWith("/api/careers/vacancies/")) {
        const response = await handlePublicVacancyDetail(request, publicCareersDeps);
        return applyCors(response, cors, {}, allowlisted);
      }

      if (url.pathname === "/api/careers/applications") {
        const response = await handleApplicationSubmit(request, publicCareersDeps);
        return applyCors(response, cors, refusal, allowlisted);
      }

      if (url.pathname === "/api/careers/status") {
        const response = await handleApplicationStatus(request, publicCareersDeps);
        return applyCors(response, cors, refusal, allowlisted);
      }

      if (url.pathname === "/api/intake/status") {
        const response = await handleSubmissionStatus(request, {
          store,
          now: Date.now(),
          rateSalt,
          trustCfConnectingIp,
          trustForwardedFor,
          forwardedHops,
          allowedOrigins: allowlist,
          requestId,
        });
        return applyCors(response, cors, refusal, allowlisted);
      }

      if (url.pathname.startsWith("/api/intake/")) {
        if (request.method !== "DELETE") {
          return Response.json(
            { ok: false, error: "method_not_allowed" },
            {
              status: 405,
              headers: { allow: "DELETE", ...SECURITY_HEADERS },
            },
          );
        }
        return await handleDeleteSubmission(request, operatorDeps);
      }

      if (url.pathname === "/api/intake") {
        const response =
          request.method === "GET"
            ? await handleList(request, operatorDeps)
            : await handleSubmission(request, {
                store,
                attachments,
                mirror,
                now: Date.now(),
                rateSalt,
                trustCfConnectingIp,
                trustForwardedFor,
                forwardedHops,
                allowedOrigins: allowlist,
                requestId,
                waitUntil: operatorDeps.waitUntil,
              });
        return applyCors(response, cors, request.method === "GET" ? {} : refusal, allowlisted);
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "intake_request_failed",
          requestId,
          path: url.pathname,
          message: error instanceof Error ? error.message : "unknown",
        }),
      );
      return Response.json(
        { ok: false, error: "unavailable" },
        {
          status: 503,
          headers: {
            ...(allowlisted ? cors : {}),
            ...SECURITY_HEADERS,
          },
        },
      );
    }

    return Response.json(
      { ok: false, error: "not_found" },
      {
        status: 404,
        headers: {
          ...(allowlisted ? cors : {}),
          ...SECURITY_HEADERS,
        },
      },
    );
  },
};
