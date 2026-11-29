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
  handleDeleteSubmission,
  handleFileDownload,
  handleFileList,
  handleList,
  handleStatus,
  handleSubmission,
} from "./core.js";
import { mirrorFromEnv } from "./mirror-supabase.js";
import { ensureSchema } from "./schema.js";
import { createD1Store } from "./store-d1.js";

const DEFAULT_ALLOWED_ORIGINS = ["https://ovanite.vercel.app"];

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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const allowlist = allowedOrigins(env);
    const origin = request.headers.get("origin");
    const allowlisted = !origin || allowlist.includes(origin);
    const cors = corsHeaders(origin, allowlist);
    // The preflight completes and the refusal is then readable, which is why the
    // handler checks the origin before reading a body.
    const refusal = allowlisted ? {} : refusalHeaders(origin);
    const requestId = crypto.randomUUID();

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: allowlisted ? cors : refusal,
      });
    }

    if (!env.DB) {
      return Response.json(
        { ok: false, error: "unavailable" },
        {
          status: 503,
          headers: {
            ...(allowlisted ? cors : refusal),
            "cache-control": "no-store",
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

    const operatorDeps = {
      store,
      attachments,
      mirror,
      storeName: "d1",
      token: env.INTAKE_ADMIN_TOKEN,
      rateSalt: env.RATE_SALT ?? "ovanite-intake",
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

    try {
      await ensureSchema(env.DB);

      if (url.pathname === "/healthz") {
        await store.ping();
        // The mirror is pinged too, so a daily health check keeps the free-plan
        // project from being paused for inactivity. A missing mirror is
        // reported, not hidden, and does not make the service unhealthy.
        let mirrorState = "not_configured";
        if (mirror) {
          try {
            await mirror.ping();
            mirrorState = "ok";
          } catch {
            mirrorState = "unavailable";
          }
        }
        return Response.json(
          { ok: true, store: "d1", mirror: mirrorState },
          { headers: { ...cors, "cache-control": "no-store" } },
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

      if (url.pathname.startsWith("/api/intake/")) {
        if (request.method !== "DELETE") {
          return Response.json(
            { ok: false, error: "method_not_allowed" },
            {
              status: 405,
              headers: { allow: "DELETE", "cache-control": "no-store" },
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
                rateSalt: env.RATE_SALT ?? "ovanite-intake",
                allowedOrigins: allowlist,
                requestId,
                waitUntil: operatorDeps.waitUntil,
              });
        for (const [header, value] of Object.entries(
          allowlisted ? cors : refusal,
        )) {
          response.headers.set(header, value);
        }
        return response;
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
            ...(allowlisted ? cors : refusal),
            "cache-control": "no-store",
          },
        },
      );
    }

    return Response.json(
      { ok: false, error: "not_found" },
      {
        status: 404,
        headers: {
          ...(allowlisted ? cors : refusal),
          "cache-control": "no-store",
        },
      },
    );
  },
};
