import assert from "node:assert/strict";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { SESSION_COOKIE } from "../src/admin.js";
import { ADMIN_PAGE_CSP, ADMIN_PAGE_HTML } from "../src/admin-page.js";
import { DEFAULT_CRITERIA } from "../src/recruitment-data.js";
import { RECRUITMENT_PAGE_CSP, RECRUITMENT_PAGE_HTML } from "../src/recruitment-page.js";
import { decodeBase32, encodeBase32, totp } from "../src/totp.js";
import worker from "../src/worker.js";

const OWNER_EMAIL = "therealabhijeetjain@gmail.com";
const PUBLIC_ORIGIN = "https://ovanite.vercel.app";
const OPERATOR_TOKEN = "op-9f8e7d6c5b4a39281706f5e4d3c2b1a0-test-token";
const TOTP_SECRET = encodeBase32(new TextEncoder().encode("12345678901234567890"));
const SECRET_BYTES = decodeBase32(TOTP_SECRET);
const UUID = "11111111-1111-4111-8111-111111111111";

function normalize(value) {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function createD1() {
  const raw = new DatabaseSync(":memory:");
  function build(sql, params = []) {
    return {
      bind(...args) {
        return build(sql, args.map(normalize));
      },
      async run() {
        const stmt = raw.prepare(sql);
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) }, success: true };
      },
      async first() {
        const stmt = raw.prepare(sql);
        const row = stmt.get(...params);
        return row ? { ...row } : null;
      },
      async all() {
        const stmt = raw.prepare(sql);
        const rows = stmt.all(...params);
        return { results: rows.map((row) => ({ ...row })) };
      },
      runSync() {
        const stmt = raw.prepare(sql);
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  const d1 = {
    prepare(sql) {
      return build(sql);
    },
    async batch(statements) {
      return statements.map((statement) => statement.runSync());
    },
  };
  return { d1, raw };
}

function createBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, bytes) {
      objects.set(key, bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes)));
    },
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { body: bytes } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

/** Starts a real local HTTP server in front of the Worker with a real SQLite D1. */
async function startInstance() {
  const { d1, raw } = createD1();
  const env = {
    DB: d1,
    FILES: createBucket(),
    INTAKE_ADMIN_TOKEN: OPERATOR_TOKEN,
    RATE_SALT: "access-test-salt",
    ADMIN_TOTP_SECRET: TOTP_SECRET,
    ADMIN_EMAIL: OWNER_EMAIL,
  };
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (["host", "connection", "content-length", "transfer-encoding"].includes(name)) continue;
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const address = server.address();
      const url = `http://127.0.0.1:${address.port}${req.url}`;
      const init = { method: req.method, headers };
      if (body && req.method !== "GET" && req.method !== "HEAD") init.body = body;
      const response = await worker.fetch(new Request(url, init), env);
      res.statusCode = response.status;
      const cookies =
        typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
      for (const [name, value] of response.headers) {
        if (name.toLowerCase() === "set-cookie") continue;
        res.setHeader(name, value);
      }
      if (cookies.length > 0) res.setHeader("set-cookie", cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    raw,
    env,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function request(base, path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.ip) headers["cf-connecting-ip"] = options.ip;
  let body;
  if (options.body !== undefined) {
    if (typeof options.body === "string") {
      body = options.body;
    } else {
      body = JSON.stringify(options.body);
      if (!headers["content-type"]) headers["content-type"] = "application/json";
    }
  }
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, text, data };
}

function adminHeaders(base, extra = {}) {
  return {
    origin: base,
    "x-ovanite-admin": "1",
    "content-type": "application/json",
    ...extra,
  };
}

async function waitForStepStart() {
  const position = Date.now() % 30000;
  if (position > 20000) {
    await new Promise((resolve) => setTimeout(resolve, 30000 - position + 50));
  }
}

async function codeAt(stepOffset = 0) {
  return totp(SECRET_BYTES, Date.now() + stepOffset * 30000);
}

async function ownerLogin(base, ip = "203.0.113.20", stepOffset = 0) {
  const code = await codeAt(stepOffset);
  const response = await request(base, "/api/admin/login", {
    method: "POST",
    headers: adminHeaders(base),
    body: { email: OWNER_EMAIL, code },
    ip,
  });
  const raw = response.headers.get("set-cookie") ?? "";
  return { response, code, raw, cookie: raw.split(";")[0] };
}

function cookieToken(cookiePair) {
  return cookiePair.slice(`${SESSION_COOKIE}=`.length);
}

describe("admin access control on a live local intake server", () => {
  it("refuses unauthenticated, forged, tampered and expired sessions on every admin API", async (t) => {
    const instance = await startInstance();
    t.after(() => instance.close());
    const B = instance.base;

    const endpoints = [
      ["GET", "/api/admin/session"],
      ["GET", "/api/admin/submissions"],
      ["GET", `/api/admin/files/${UUID}`],
      ["POST", `/api/admin/submissions/${UUID}/review`],
      ["POST", `/api/admin/files/${UUID}/review`],
      ["POST", "/api/admin/logout"],
      ["GET", "/api/admin/careers/me"],
      ["GET", "/api/admin/careers/overview"],
      ["GET", "/api/admin/careers/vacancies"],
      ["POST", "/api/admin/careers/vacancies"],
      ["POST", `/api/admin/careers/vacancies/${UUID}`],
      ["POST", `/api/admin/careers/vacancies/${UUID}/transition`],
      ["GET", "/api/admin/careers/rubrics"],
      ["POST", "/api/admin/careers/rubrics"],
      ["POST", `/api/admin/careers/rubrics/${UUID}/publish`],
      ["GET", "/api/admin/careers/templates"],
      ["POST", "/api/admin/careers/templates"],
      ["POST", `/api/admin/careers/templates/${UUID}/publish`],
      ["GET", "/api/admin/careers/applications"],
      ["GET", `/api/admin/careers/applications/${UUID}`],
      ["POST", `/api/admin/careers/applications/${UUID}/transition`],
      ["POST", `/api/admin/careers/applications/${UUID}/assessment`],
      ["POST", `/api/admin/careers/applications/${UUID}/interviews`],
      ["POST", `/api/admin/careers/applications/${UUID}/decisions`],
      ["POST", `/api/admin/careers/applications/${UUID}/offers`],
      ["POST", `/api/admin/careers/applications/${UUID}/erase`],
      ["GET", `/api/admin/careers/files/${UUID}`],
      ["GET", `/api/admin/careers/runs/${UUID}`],
      ["POST", `/api/admin/careers/runs/${UUID}/status`],
      ["POST", `/api/admin/careers/runs/${UUID}/assignments`],
      ["POST", `/api/admin/careers/runs/${UUID}/scorecards`],
      ["POST", `/api/admin/careers/runs/${UUID}/gates`],
      ["POST", `/api/admin/careers/runs/${UUID}/adjudicate`],
      ["POST", `/api/admin/careers/gates/${UUID}`],
      ["POST", `/api/admin/careers/interviews/${UUID}/feedback`],
      ["POST", `/api/admin/careers/interviews/${UUID}/complete`],
      ["POST", `/api/admin/careers/offers/${UUID}/issue`],
      ["POST", `/api/admin/careers/offers/${UUID}/respond`],
      ["GET", "/api/admin/careers/privacy"],
      ["POST", "/api/admin/careers/privacy"],
      ["POST", `/api/admin/careers/privacy/${UUID}`],
      ["GET", "/api/admin/careers/staff"],
      ["POST", "/api/admin/careers/staff"],
      ["POST", `/api/admin/careers/staff/${UUID}/invite`],
      ["POST", `/api/admin/careers/staff/${UUID}/revoke`],
      ["GET", "/api/admin/careers/audit"],
      ["POST", "/api/admin/careers/export"],
    ];

    for (const [method, path] of endpoints) {
      const response = await request(B, path, {
        method,
        headers: method === "GET" ? {} : adminHeaders(B),
        body: method === "GET" ? undefined : {},
        ip: "203.0.113.30",
      });
      assert.equal(response.status, 401, `${method} ${path} -> ${response.status} ${response.text}`);
      assert.equal(response.data?.ok, false, `${method} ${path} body`);
    }

    // Malformed ids must not be validated before authentication.
    const malformed = [
      ["GET", "/api/admin/careers/applications/not-a-uuid"],
      ["GET", "/api/admin/careers/runs/not-a-uuid"],
      ["POST", "/api/admin/careers/runs/not-a-uuid/gates"],
      ["POST", "/api/admin/careers/staff/not-a-uuid/invite"],
      ["POST", "/api/admin/careers/vacancies/not-a-uuid/transition"],
      ["POST", "/api/admin/careers/gates/not-a-uuid"],
    ];
    for (const [method, path] of malformed) {
      const response = await request(B, path, {
        method,
        headers: adminHeaders(B),
        body: method === "GET" ? undefined : {},
        ip: "203.0.113.31",
      });
      assert.equal(response.status, 401, `${method} ${path} -> ${response.status} ${response.text}`);
    }

    // The invite exchange is authenticated by its token; a wrong token is refused.
    const badExchange = await request(B, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      headers: adminHeaders(B),
      body: { token: "x".repeat(43) },
      ip: "203.0.113.60",
    });
    assert.equal(badExchange.status, 401);
    assert.equal(badExchange.data.error, "invalid_token");

    // Forged, short and unrelated cookies are refused.
    for (const cookie of [
      `${SESSION_COOKIE}=${"A".repeat(43)}`,
      `${SESSION_COOKIE}=short`,
      "other=value",
    ]) {
      const response = await request(B, "/api/admin/careers/overview", { headers: { cookie } });
      assert.equal(response.status, 401, cookie);
    }

    // A real session works, then a tampered token and an expired row fail.
    await waitForStepStart();
    const login = await ownerLogin(B, "203.0.113.21");
    assert.equal(login.response.status, 200, login.response.text);
    const token = cookieToken(login.cookie);
    const valid = await request(B, "/api/admin/careers/me", { headers: { cookie: login.cookie } });
    assert.equal(valid.status, 200);
    const last = token.slice(-1) === "A" ? "B" : "A";
    const tampered = await request(B, "/api/admin/careers/me", {
      headers: { cookie: `${SESSION_COOKIE}=${token.slice(0, -1)}${last}` },
    });
    assert.equal(tampered.status, 401);
    instance.raw.prepare("UPDATE intake_admin_session SET expires_at = ?").run(Date.now() - 1000);
    const expired = await request(B, "/api/admin/careers/me", { headers: { cookie: login.cookie } });
    assert.equal(expired.status, 401);
  });

  it("owner login follows the documented flow and refuses wrong codes, replay, bad origin and brute force", async (t) => {
    const instance = await startInstance();
    t.after(() => instance.close());
    const B = instance.base;

    await waitForStepStart();
    const currentCode = await codeAt(0);

    const badOrigin = await request(B, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(B, { origin: "https://evil.example" }),
      body: { email: OWNER_EMAIL, code: currentCode },
      ip: "203.0.113.32",
    });
    assert.equal(badOrigin.status, 403);
    const noHeader = await request(B, "/api/admin/login", {
      method: "POST",
      headers: { origin: B, "content-type": "application/json" },
      body: { email: OWNER_EMAIL, code: currentCode },
      ip: "203.0.113.33",
    });
    assert.equal(noHeader.status, 403);

    const wrongEmail = await request(B, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(B),
      body: { email: "editor@example.test", code: currentCode },
      ip: "203.0.113.34",
    });
    assert.equal(wrongEmail.status, 401);
    assert.equal(wrongEmail.data.error, "invalid_credentials");

    const wrongCode = currentCode === "000000" ? "111111" : "000000";
    const badCode = await request(B, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(B),
      body: { email: OWNER_EMAIL, code: wrongCode },
      ip: "203.0.113.35",
    });
    assert.equal(badCode.status, 401);

    // Valid login and response hardening.
    const logs = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => {
      logs.push(args.join(" "));
      originalLog(...args);
    };
    console.error = (...args) => {
      logs.push(args.join(" "));
      originalError(...args);
    };
    t.after(() => {
      console.log = originalLog;
      console.error = originalError;
    });

    const login = await ownerLogin(B, "203.0.113.36");
    assert.equal(login.response.status, 200, login.response.text);
    assert.deepEqual(login.response.data, { ok: true, email: OWNER_EMAIL });
    const rawCookie = login.raw;
    assert.match(rawCookie, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{40,};`));
    assert.match(rawCookie, /HttpOnly/);
    assert.match(rawCookie, /Secure/);
    assert.match(rawCookie, /SameSite=Strict/);
    assert.match(rawCookie, /Path=\//);
    assert.match(rawCookie, /Max-Age=28800/);
    const token = cookieToken(login.cookie);
    assert.equal(login.response.text.includes(token), false);
    assert.equal(login.response.text.includes(OPERATOR_TOKEN), false);
    assert.equal(login.response.text.includes(TOTP_SECRET), false);
    assert.equal(login.response.text.includes(currentCode), false);

    // Replaying the same code in the same time step fails.
    const replay = await request(B, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(B),
      body: { email: OWNER_EMAIL, code: currentCode },
      ip: "203.0.113.37",
    });
    assert.equal(replay.status, 401);
    assert.equal(replay.data.error, "invalid_credentials");

    // Session works with the documented 8-hour cookie.
    const session = await request(B, "/api/admin/session", { headers: { cookie: login.cookie } });
    assert.equal(session.status, 200);
    assert.equal(session.data.email, OWNER_EMAIL);
    const me = await request(B, "/api/admin/careers/me", { headers: { cookie: login.cookie } });
    assert.equal(me.status, 200);
    assert.equal(me.data.actor.role, "owner");
    assert.deepEqual(me.data.permissions, ["*"]);
    const overview = await request(B, "/api/admin/careers/overview", {
      headers: { cookie: login.cookie },
    });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.vacancies.draft, 6);
    assert.equal(overview.data.vacancies.active, 0);
    const vacancies = await request(B, "/api/admin/careers/vacancies", {
      headers: { cookie: login.cookie },
    });
    assert.equal(vacancies.status, 200);
    assert.equal(vacancies.data.count, 6);

    // Brute force: 10 failures then 429 with retry-after for that client.
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const failure = await request(B, "/api/admin/login", {
        method: "POST",
        headers: adminHeaders(B),
        body: { email: "intruder@example.test", code: "000000" },
        ip: "203.0.113.40",
      });
      assert.equal(failure.status, 401, `attempt ${attempt}`);
    }
    const limited = await request(B, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(B),
      body: { email: OWNER_EMAIL, code: currentCode },
      ip: "203.0.113.40",
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);

    // Sign-out requires a valid session and revokes it.
    const unauthLogout = await request(B, "/api/admin/logout", {
      method: "POST",
      headers: adminHeaders(B),
      body: {},
      ip: "203.0.113.38",
    });
    assert.equal(unauthLogout.status, 401);
    const logout = await request(B, "/api/admin/logout", {
      method: "POST",
      headers: adminHeaders(B, { cookie: login.cookie }),
      body: {},
      ip: "203.0.113.38",
    });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);
    const afterLogout = await request(B, "/api/admin/session", {
      headers: { cookie: login.cookie },
    });
    assert.equal(afterLogout.status, 401);

    // Clock-skew window: the previous step is accepted, replay of it is not,
    // and the current step is still accepted afterwards.
    const skew = await startInstance();
    t.after(() => skew.close());
    await waitForStepStart();
    const previousCode = await codeAt(-1);
    const skewed = await request(skew.base, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(skew.base),
      body: { email: OWNER_EMAIL, code: previousCode },
      ip: "203.0.113.41",
    });
    assert.equal(skewed.status, 200, skewed.text);
    const skewedReplay = await request(skew.base, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(skew.base),
      body: { email: OWNER_EMAIL, code: previousCode },
      ip: "203.0.113.42",
    });
    assert.equal(skewedReplay.status, 401);
    const nextCode = await codeAt(0);
    const afterSkew = await request(skew.base, "/api/admin/login", {
      method: "POST",
      headers: adminHeaders(skew.base),
      body: { email: OWNER_EMAIL, code: nextCode },
      ip: "203.0.113.43",
    });
    assert.equal(afterSkew.status, 200, afterSkew.text);

    // No secret or session token in logs.
    const joined = logs.join("\n");
    assert.equal(joined.includes(token), false);
    assert.equal(joined.includes(OPERATOR_TOKEN), false);
    assert.equal(joined.includes(TOTP_SECRET), false);
  });

  it("claims a TOTP time step atomically when two logins use the same code", async (t) => {
    const instance = await startInstance();
    t.after(() => instance.close());
    await waitForStepStart();
    const code = await codeAt(0);
    const [first, second] = await Promise.all([
      request(instance.base, "/api/admin/login", {
        method: "POST",
        headers: adminHeaders(instance.base),
        body: { email: OWNER_EMAIL, code },
        ip: "203.0.113.71",
      }),
      request(instance.base, "/api/admin/login", {
        method: "POST",
        headers: adminHeaders(instance.base),
        body: { email: OWNER_EMAIL, code },
        ip: "203.0.113.72",
      }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 401]);
  });

  it("enforces owner, editor, viewer and reviewer scope with invite expiry, revocation and brute-force limits", async (t) => {
    const instance = await startInstance();
    t.after(() => instance.close());
    const B = instance.base;
    const logs = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args) => {
      logs.push(args.join(" "));
      originalLog(...args);
    };
    console.error = (...args) => {
      logs.push(args.join(" "));
      originalError(...args);
    };
    t.after(() => {
      console.log = originalLog;
      console.error = originalError;
    });

    await waitForStepStart();
    const owner = await ownerLogin(B, "203.0.113.50");
    assert.equal(owner.response.status, 200, owner.response.text);
    const ownerCookie = owner.cookie;

    const addStaff = async (email, role) => {
      const response = await request(B, "/api/admin/careers/staff", {
        method: "POST",
        headers: adminHeaders(B, { cookie: ownerCookie }),
        body: { email, role },
        ip: "203.0.113.50",
      });
      assert.equal(response.status, 201, response.text);
      return response.data.staff.find((row) => row.email === email);
    };
    const editorRow = await addStaff("editor@example.test", "editor");
    const viewerRow = await addStaff("viewer@example.test", "viewer");
    const tempRow = await addStaff("temp@example.test", "editor");

    const invite = async (id) => {
      const response = await request(B, `/api/admin/careers/staff/${id}/invite`, {
        method: "POST",
        headers: adminHeaders(B, { cookie: ownerCookie }),
        body: {},
        ip: "203.0.113.50",
      });
      assert.equal(response.status, 201, response.text);
      assert.match(response.data.link, new RegExp(`^${B}/admin/recruitment#reviewer=[A-Za-z0-9_-]{40,}$`));
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.data.link.split("#reviewer=")[1];
    };
    const exchange = async (token, ip) =>
      request(B, "/api/admin/careers/reviewer/exchange", {
        method: "POST",
        headers: adminHeaders(B),
        body: { token },
        ip,
      });

    const editorToken = await invite(editorRow.id);
    const editorExchange = await exchange(editorToken, "203.0.113.51");
    assert.equal(editorExchange.status, 200, editorExchange.text);
    assert.deepEqual(editorExchange.data, {
      ok: true,
      email: "editor@example.test",
      role: "editor",
    });
    const editorRawCookie = editorExchange.headers.get("set-cookie") ?? "";
    assert.match(editorRawCookie, /Max-Age=43200/);
    assert.match(editorRawCookie, /HttpOnly/);
    assert.match(editorRawCookie, /SameSite=Strict/);
    const editorCookie = editorRawCookie.split(";")[0];
    const editorSessionToken = cookieToken(editorCookie);
    assert.equal(editorExchange.text.includes(editorToken), false);
    assert.equal(editorExchange.text.includes(editorSessionToken), false);

    const editorReplay = await exchange(editorToken, "203.0.113.52");
    assert.equal(editorReplay.status, 401);
    assert.equal(editorReplay.data.error, "invalid_token");

    const viewerToken = await invite(viewerRow.id);
    const viewerExchange = await exchange(viewerToken, "203.0.113.53");
    assert.equal(viewerExchange.status, 200, viewerExchange.text);
    const viewerCookie = (viewerExchange.headers.get("set-cookie") ?? "").split(";")[0];

    const as = (cookie, path, options = {}) =>
      request(B, path, {
        ...options,
        cookie,
        headers: options.method && options.method !== "GET" ? adminHeaders(B) : {},
      });

    // Viewer: read-only, and never an owner-console session or candidate PII reader.
    assert.equal((await as(viewerCookie, "/api/admin/careers/overview")).status, 200);
    assert.equal((await as(viewerCookie, "/api/admin/careers/applications")).status, 403);
    assert.equal((await as(viewerCookie, "/api/admin/careers/staff")).status, 403);
    assert.equal(
      (await as(viewerCookie, "/api/admin/careers/staff", {
        method: "POST",
        body: { email: "x@example.test", role: "viewer" },
      })).status,
      403,
    );
    assert.equal(
      (await as(viewerCookie, "/api/admin/careers/vacancies", { method: "POST", body: {} })).status,
      403,
    );
    assert.equal((await as(viewerCookie, "/api/admin/submissions")).status, 401);
    assert.equal((await as(viewerCookie, "/api/admin/session")).status, 401);

    // Editor: workflow only; no staff, audit, privacy, export, decisions or erasure.
    assert.equal((await as(editorCookie, "/api/admin/careers/overview")).status, 200);
    assert.equal((await as(editorCookie, "/api/admin/careers/applications")).status, 200);
    assert.equal((await as(editorCookie, "/api/admin/careers/staff")).status, 403);
    assert.equal((await as(editorCookie, "/api/admin/careers/audit")).status, 403);
    assert.equal((await as(editorCookie, "/api/admin/careers/privacy")).status, 403);
    for (const [path, body] of [
      ["/api/admin/careers/staff", { email: "x@example.test", role: "viewer" }],
      ["/api/admin/careers/export", {}],
      ["/api/admin/careers/privacy", { requesterEmail: "a@example.test", requestType: "access" }],
      ["/api/admin/careers/applications/11111111-1111-4111-8111-111111111111/decisions", { recommendation: "hire", rationale: "Enough rationale for the decision." }],
      ["/api/admin/careers/applications/11111111-1111-4111-8111-111111111111/offers", {}],
      ["/api/admin/careers/applications/11111111-1111-4111-8111-111111111111/erase", {}],
      ["/api/admin/careers/offers/11111111-1111-4111-8111-111111111111/issue", {}],
    ]) {
      const response = await as(editorCookie, path, { method: "POST", body });
      assert.equal(response.status, 403, `${path} -> ${response.status} ${response.text}`);
    }
    assert.equal((await as(editorCookie, "/api/admin/submissions")).status, 401);
    assert.equal((await as(editorCookie, "/api/admin/session")).status, 401);

    // Editor can create a draft but cannot approve (publish) it.
    const draftResponse = await as(editorCookie, "/api/admin/careers/vacancies", {
      method: "POST",
      body: {
        title: "Editor draft role",
        summary: "A role draft created by an editor to check permission boundaries.",
        rolePurpose: "Prove editors can draft roles but cannot publish them without the owner.",
        responsibilities: ["Draft responsibilities"],
        requiredSkills: ["Draft skills"],
        preferredSkills: [],
        evidenceExpectations: ["Draft evidence"],
        qualificationCriteria: ["Draft criteria"],
        assessmentExpectations: "Draft assessment expectations for the role.",
        priority: 60,
      },
    });
    assert.equal(draftResponse.status, 201, draftResponse.text);
    const draftId = draftResponse.data.vacancy.id;
    const submitDraft = await as(editorCookie, `/api/admin/careers/vacancies/${draftId}/transition`, {
      method: "POST",
      body: { action: "submit" },
    });
    assert.equal(submitDraft.status, 200, submitDraft.text);
    const approveDraft = await as(editorCookie, `/api/admin/careers/vacancies/${draftId}/transition`, {
      method: "POST",
      body: { action: "approve" },
    });
    assert.equal(approveDraft.status, 403);

    // Owner publishes one seeded vacancy, then a candidate applies.
    const list = await as(ownerCookie, "/api/admin/careers/vacancies");
    const vacancy = list.data.vacancies.find((row) => row.slug === "founding-full-stack-product-engineer");
    assert.ok(vacancy);
    for (const action of ["submit", "approve"]) {
      const moved = await as(ownerCookie, `/api/admin/careers/vacancies/${vacancy.id}/transition`, {
        method: "POST",
        body: { action },
      });
      assert.equal(moved.status, 200, moved.text);
    }
    const applied = await request(B, "/api/careers/applications", {
      method: "POST",
      headers: { origin: PUBLIC_ORIGIN },
      body: {
        vacancySlug: "founding-full-stack-product-engineer",
        fullName: "Ada Lovelace",
        email: "candidate@example.test",
        projectDescription: "A complete task tracker with authentication, teams, tasks and tests that runs end to end.",
        contribution: "I designed and built the whole application.",
        technicalExplanation: "TypeScript frontend, Node API, SQL schema with constraints and integration tests.",
        assessmentRoute: "existing_product",
        consent: true,
      },
      ip: "203.0.113.70",
    });
    assert.equal(applied.status, 201, applied.text);
    const apps = await as(ownerCookie, "/api/admin/careers/applications?q=Ada");
    assert.equal(apps.data.total, 1);
    const applicationId = apps.data.applications[0].id;

    for (const status of ["under_initial_review", "evidence_review"]) {
      const moved = await as(editorCookie, `/api/admin/careers/applications/${applicationId}/transition`, {
        method: "POST",
        body: { status },
      });
      assert.equal(moved.status, 200, moved.text);
    }
    const invited = await as(editorCookie, `/api/admin/careers/applications/${applicationId}/assessment`, {
      method: "POST",
      body: { route: "existing_product" },
    });
    assert.equal(invited.status, 201, invited.text);
    const runId = invited.data.run.run.id;

    for (const body of [
      { status: "in_progress" },
      { status: "submitted", submissionSummary: "Candidate submitted the repository and live demo." },
    ]) {
      const moved = await as(editorCookie, `/api/admin/careers/runs/${runId}/status`, {
        method: "POST",
        body,
      });
      assert.equal(moved.status, 200, moved.text);
    }

    const ratings = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, 4]));
    const evidence = Object.fromEntries(
      DEFAULT_CRITERIA.map((c) => [c.key, `Verified evidence for ${c.key}.`]),
    );
    const gateBody = {
      code: "fabricated_evidence",
      severity: "critical",
      finding: "The submitted test report appears to be fabricated.",
      evidence: "The reported test count does not match the repository.",
      verification: "Ran the suite locally: 0 tests.",
    };

    // Reviewer scope: nobody, including the owner, can score or gate a run
    // without an assignment to that run.
    for (const [label, cookie] of [
      ["owner", ownerCookie],
      ["editor", editorCookie],
    ]) {
      const unassignedCard = await as(cookie, `/api/admin/careers/runs/${runId}/scorecards`, {
        method: "POST",
        body: { ratings, evidence },
      });
      assert.equal(unassignedCard.status, 403, `${label} scorecard ${unassignedCard.text}`);
      assert.equal(unassignedCard.data.error, "not_assigned");
      const unassignedGate = await as(cookie, `/api/admin/careers/runs/${runId}/gates`, {
        method: "POST",
        body: gateBody,
      });
      assert.equal(unassignedGate.status, 403, `${label} gate ${unassignedGate.text}`);
      assert.equal(unassignedGate.data.error, "not_assigned");
    }
    const viewerCard = await as(viewerCookie, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      body: { ratings, evidence },
    });
    assert.equal(viewerCard.status, 403);
    assert.equal(viewerCard.data.error, "forbidden");

    // Assign editor and owner as reviewers.
    for (const reviewerEmail of ["editor@example.test", OWNER_EMAIL]) {
      const assigned = await as(ownerCookie, `/api/admin/careers/runs/${runId}/assignments`, {
        method: "POST",
        body: { reviewerEmail, assignmentRole: "reviewer" },
      });
      assert.equal(assigned.status, 201, assigned.text);
    }

    const editorCard = await as(editorCookie, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      body: { ratings, evidence },
    });
    assert.equal(editorCard.status, 201, editorCard.text);
    const ownerCard = await as(ownerCookie, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      body: { ratings, evidence },
    });
    assert.equal(ownerCard.status, 201, ownerCard.text);

    const gate = await as(editorCookie, `/api/admin/careers/runs/${runId}/gates`, {
      method: "POST",
      body: gateBody,
    });
    assert.equal(gate.status, 201, gate.text);
    const gateId = gate.data.gate.id;
    const confirmGate = await as(editorCookie, `/api/admin/careers/gates/${gateId}`, {
      method: "POST",
      body: { status: "confirmed", resolutionNote: "Confirmed with the reviewer." },
    });
    assert.equal(confirmGate.status, 200, confirmGate.text);

    // Editor still cannot record a decision.
    const editorDecision = await as(editorCookie, `/api/admin/careers/applications/${applicationId}/decisions`, {
      method: "POST",
      body: {
        recommendation: "hold",
        rationale: "Reviewers need one more check before a recommendation is recorded.",
      },
    });
    assert.equal(editorDecision.status, 403);

    // Expired invite token is refused.
    const expiredToken = await invite(tempRow.id);
    instance.raw
      .prepare("UPDATE rec_staff_token SET expires_at = ? WHERE staff_id = ?")
      .run(Date.now() - 1000, tempRow.id);
    const expiredExchange = await exchange(expiredToken, "203.0.113.54");
    assert.equal(expiredExchange.status, 401);
    assert.equal(expiredExchange.data.error, "invalid_token");

    // Revocation kills outstanding invite tokens; reactivation does not revive them.
    const revokedToken = await invite(tempRow.id);
    const revoke = await as(ownerCookie, `/api/admin/careers/staff/${tempRow.id}/revoke`, {
      method: "POST",
      body: {},
    });
    assert.equal(revoke.status, 200, revoke.text);
    const afterRevoke = await exchange(revokedToken, "203.0.113.55");
    assert.equal(afterRevoke.status, 401);
    const reactivated = await addStaff("temp@example.test", "viewer");
    const oldTokenAfterReactivation = await exchange(revokedToken, "203.0.113.56");
    assert.equal(oldTokenAfterReactivation.status, 401);
    const freshToken = await invite(reactivated.id);
    const freshExchange = await exchange(freshToken, "203.0.113.57");
    assert.equal(freshExchange.status, 200, freshExchange.text);
    assert.equal(freshExchange.data.role, "viewer");

    // Revoking an active staff member ends their session immediately.
    const revokeEditor = await as(ownerCookie, `/api/admin/careers/staff/${editorRow.id}/revoke`, {
      method: "POST",
      body: {},
    });
    assert.equal(revokeEditor.status, 200);
    const editorAfterRevoke = await as(editorCookie, "/api/admin/careers/me");
    assert.equal(editorAfterRevoke.status, 401);

    // Invite exchange brute force: 10 failures then 429 for that client.
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const failure = await exchange("z".repeat(43), "203.0.113.99");
      assert.equal(failure.status, 401, `exchange attempt ${attempt}`);
    }
    const exchangeLimited = await exchange("z".repeat(43), "203.0.113.99");
    assert.equal(exchangeLimited.status, 429);
    assert.ok(Number(exchangeLimited.headers.get("retry-after")) > 0);

    // No invite or session token in the Worker's logs.
    const joined = logs.join("\n");
    for (const secret of [
      OPERATOR_TOKEN,
      TOTP_SECRET,
      editorToken,
      viewerToken,
      expiredToken,
      revokedToken,
      freshToken,
      cookieToken(ownerCookie),
      editorSessionToken,
      cookieToken(viewerCookie),
    ]) {
      assert.equal(joined.includes(secret), false, "secret appeared in logs");
    }
  });

  it("admin pages are data-free sign-in shells and client assets leak no secrets", async (t) => {
    const instance = await startInstance();
    t.after(() => instance.close());
    const B = instance.base;

    const pages = [
      ["/admin", ADMIN_PAGE_HTML, ADMIN_PAGE_CSP],
      ["/admin/recruitment", RECRUITMENT_PAGE_HTML, RECRUITMENT_PAGE_CSP],
    ];
    for (const [path, expectedHtml, expectedCsp] of pages) {
      const response = await request(B, path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("content-security-policy"), expectedCsp, path);
      assert.equal(response.headers.get("x-frame-options"), "DENY", path);
      assert.equal(response.headers.get("cache-control"), "no-store", path);
      assert.equal(response.text, expectedHtml, path);
      assert.equal(/<script(?![^>]*\bsrc=)/.test(response.text), false, `${path} inline script`);
      assert.equal(/id="app-view"[^>]*hidden/.test(response.text), true, `${path} app view hidden`);
      assert.equal(response.text.includes(OPERATOR_TOKEN), false);
      assert.equal(response.text.includes(TOTP_SECRET), false);
      assert.equal(response.text.includes("Founding Technical Lead"), false);
      assert.equal(response.text.includes("candidate@example.test"), false);
    }

    const assets = [
      ["/admin/assets/admin.js", "javascript"],
      ["/admin/assets/recruitment.js", "javascript"],
      ["/admin/assets/admin.css", "text/css"],
      ["/admin/assets/recruitment.css", "text/css"],
    ];
    for (const [path, expectedType] of assets) {
      const response = await request(B, path);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get("content-type") ?? "", new RegExp(expectedType), path);
      assert.equal(response.headers.get("cache-control"), "no-store", path);
      assert.equal(response.text.includes(OPERATOR_TOKEN), false, path);
      assert.equal(response.text.includes(TOTP_SECRET), false, path);
      if (path.endsWith(".js")) {
        assert.equal(response.text.includes("innerHTML"), false, `${path} innerHTML`);
      }
    }

    const recruitmentJs = await request(B, "/admin/assets/recruitment.js");
    assert.match(recruitmentJs.text, /appView\.hidden = true|gateView\.hidden = false/);
  });
});
