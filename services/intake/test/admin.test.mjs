import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  OWNER_EMAIL_DEFAULT,
  SESSION_COOKIE,
  handleAdminFile,
  handleAdminLogin,
  handleAdminLogout,
  handleAdminReviewFile,
  handleAdminReviewSubmission,
  handleAdminSession,
  handleAdminSubmissions,
  resolveAdminAuth,
} from "../src/admin.js";
import { ADMIN_PAGE_CSP, ADMIN_PAGE_HTML, ADMIN_PAGE_JS } from "../src/admin-page.js";
import { handleSubmissionStatus } from "../src/core.js";
import {
  TotpConfigError,
  decodeBase32,
  encodeBase32,
  hotp,
  resolveTotpSecret,
  totp,
  verifyTotp,
} from "../src/totp.js";
import worker from "../src/worker.js";

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const ORIGIN = "https://intake.example.test";
const ALLOWED = ["https://ovanite.vercel.app"];
const TOKEN = "t".repeat(48);
const ADMIN_SECRET_BASE32 = encodeBase32(
  new TextEncoder().encode("12345678901234567890"),
);
const SUBMISSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SUBMISSION_ID = "22222222-2222-4222-8222-222222222222";
const FILE_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_FILE_ID = "44444444-4444-4444-8444-444444444444";
const TEXT_FILE_ID = "55555555-5555-4555-8555-555555555555";

function createStore() {
  const submissions = new Map([
    [
      SUBMISSION_ID,
      {
        id: SUBMISSION_ID,
        kind: "participant",
        name: "Ada Lovelace",
        email: "ada@example.test",
        message: "A project description that is long enough.",
        project: "Analytical Engine",
        stack: "Coral",
        repository: "https://example.test/engine",
        status: "prototype",
        created_at: "2026-12-22T10:00:00.000Z",
        source_origin: ALLOWED[0],
        review_status: "pending",
        reviewed_at: null,
        ip_hash: "must-never-appear",
      },
    ],
    [
      OTHER_SUBMISSION_ID,
      {
        id: OTHER_SUBMISSION_ID,
        kind: "participant",
        name: "Grace Hopper",
        email: "grace@example.test",
        message: "Another project description.",
        project: "Compiler",
        created_at: "2026-12-22T09:00:00.000Z",
        source_origin: ALLOWED[0],
        review_status: "pending",
        reviewed_at: null,
      },
    ],
  ]);
  const files = new Map([
    [
      FILE_ID,
      {
        id: FILE_ID,
        submissionId: SUBMISSION_ID,
        objectKey: "intake/2026/12/ada.zip",
        name: "engine.zip",
        size: 4,
        contentType: "application/zip",
        digest: "a".repeat(64),
        createdAt: "2026-12-22T10:00:00.000Z",
        reviewStatus: "pending",
        reviewedAt: null,
      },
    ],
    [
      OTHER_FILE_ID,
      {
        id: OTHER_FILE_ID,
        submissionId: OTHER_SUBMISSION_ID,
        objectKey: "intake/2026/12/grace.zip",
        name: "compiler.zip",
        size: 4,
        contentType: "application/zip",
        digest: "b".repeat(64),
        createdAt: "2026-12-22T09:00:00.000Z",
        reviewStatus: "pending",
        reviewedAt: null,
      },
    ],
    [
      TEXT_FILE_ID,
      {
        id: TEXT_FILE_ID,
        submissionId: SUBMISSION_ID,
        objectKey: "intake/2026/12/notes.txt",
        name: "notes.txt",
        size: 5,
        contentType: "text/plain",
        digest: "c".repeat(64),
        createdAt: "2026-12-22T10:00:00.000Z",
        reviewStatus: "pending",
        reviewedAt: null,
      },
    ],
  ]);
  const sessions = new Map();
  const state = new Map();
  const counters = new Map();
  const audit = [];
  const objects = new Map([
    ["intake/2026/12/ada.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
    ["intake/2026/12/grace.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
    ["intake/2026/12/notes.txt", new TextEncoder().encode("hello")],
  ]);

  const store = {
    submissions,
    files,
    sessions,
    state,
    counters,
    audit,
    async readRateToken(bucket) {
      return counters.get(bucket) ?? 0;
    },
    async takeRateToken(bucket) {
      const next = (counters.get(bucket) ?? 0) + 1;
      counters.set(bucket, next);
      return next;
    },
    async list(limit, offset = 0) {
      return [...submissions.values()].slice(offset, offset + limit);
    },
    async count() {
      return submissions.size;
    },
    async listFiles(submissionId) {
      return [...files.values()]
        .filter((file) => file.submissionId === submissionId)
        .map((file) => ({ ...file }));
    },
    async findFile(fileId) {
      const file = files.get(fileId);
      return file ? { ...file } : null;
    },
    async findSubmission(id) {
      const row = submissions.get(id);
      if (!row) return null;
      return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        email: row.email,
        project: row.project ?? null,
        status: row.status ?? null,
        createdAt: row.created_at,
        reviewStatus: row.review_status,
        reviewedAt: row.reviewed_at,
      };
    },
    async updateSubmissionReview(id, status, reviewedAt) {
      const row = submissions.get(id);
      if (!row) return false;
      row.review_status = status;
      row.reviewed_at = reviewedAt;
      return true;
    },
    async updateFileReview(id, status, reviewedAt) {
      const row = files.get(id);
      if (!row) return false;
      row.reviewStatus = status;
      row.reviewedAt = reviewedAt;
      return true;
    },
    async insertReviewAudit(entry) {
      audit.push(entry);
    },
    async createAdminSession(hash, email, createdAt, expiresAt, role = "owner") {
      sessions.set(hash, { idHash: hash, email, createdAt, expiresAt, role });
    },
    async findAdminSession(hash) {
      return sessions.get(hash) ?? null;
    },
    async deleteAdminSession(hash) {
      return sessions.delete(hash);
    },
    async deleteExpiredAdminSessions(now) {
      for (const [hash, session] of sessions) {
        if (session.expiresAt <= now) sessions.delete(hash);
      }
    },
    async getAdminState(key) {
      return state.get(key) ?? null;
    },
    async setAdminState(key, value) {
      state.set(key, value);
    },
  };

  const bucket = {
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { body: bytes } : null;
    },
    async put() {},
    async delete() {},
  };

  return { store, bucket, objects };
}

function depsWith(store, bucket, overrides = {}) {
  return {
    store,
    attachments: bucket,
    adminAuth: {
      ownerEmail: OWNER_EMAIL_DEFAULT,
      totpSecret: decodeBase32(ADMIN_SECRET_BASE32),
    },
    token: TOKEN,
    rateSalt: "test-salt",
    now: NOW,
    requestId: "req-admin",
    ...overrides,
  };
}

function adminHeaders(extra = {}) {
  return {
    origin: ORIGIN,
    "x-ovanite-admin": "1",
    "content-type": "application/json",
    "cf-connecting-ip": "203.0.113.7",
    ...extra,
  };
}

function loginRequest(code, { email = OWNER_EMAIL_DEFAULT, headers = {} } = {}) {
  return new Request(`${ORIGIN}/api/admin/login`, {
    method: "POST",
    headers: adminHeaders(headers),
    body: JSON.stringify({ email, code }),
  });
}

async function signIn(store, bucket, now = NOW) {
  const deps = depsWith(store, bucket, { now });
  const code = await totp(decodeBase32(ADMIN_SECRET_BASE32), now);
  const response = await handleAdminLogin(loginRequest(code), deps);
  assert.equal(response.status, 200);
  const setCookie = response.headers.get("set-cookie") ?? "";
  const token = setCookie.split(";")[0].slice(`${SESSION_COOKIE}=`.length);
  return { token, cookie: `${SESSION_COOKIE}=${token}`, deps };
}

function withCookie(cookie, headers = {}) {
  return { cookie, ...headers };
}

describe("TOTP", () => {
  it("matches RFC 6238 SHA-1 test vectors", async () => {
    const secret = new TextEncoder().encode("12345678901234567890");
    assert.equal(await hotp(secret, Math.floor(59 / 30), 8), "94287082");
    assert.equal(await hotp(secret, Math.floor(1111111109 / 30), 8), "07081804");
    assert.equal(await hotp(secret, Math.floor(1234567890 / 30), 8), "89005924");
  });

  it("verifies the current code and rejects wrong or malformed codes", async () => {
    const secret = decodeBase32(ADMIN_SECRET_BASE32);
    const code = await totp(secret, NOW);
    const ok = await verifyTotp(secret, code, NOW);
    assert.equal(ok.ok, true);
    assert.equal((await verifyTotp(secret, "000000", NOW)).ok, false);
    assert.equal((await verifyTotp(secret, "abcdef", NOW)).ok, false);
    assert.equal((await verifyTotp(secret, "", NOW)).ok, false);
  });

  it("rejects short base32 secrets and requires a long operator token", async () => {
    assert.throws(
      () => decodeBase32("not*base32"),
      () => true,
    );
    await assert.rejects(
      () => resolveTotpSecret({ totpSecret: encodeBase32(new Uint8Array(8)) }),
      TotpConfigError,
    );
    await assert.rejects(() => resolveTotpSecret({ token: "short" }), TotpConfigError);
  });

  it("requires explicit opt-in before deriving a TOTP secret from the operator token", async () => {
    await assert.rejects(() => resolveTotpSecret({ token: TOKEN }), TotpConfigError);
    const first = await resolveTotpSecret({ token: TOKEN, allowTokenDerived: true });
    const second = await resolveTotpSecret({ token: TOKEN, allowTokenDerived: true });
    assert.equal(first.length, 20);
    assert.deepEqual(first, second);
  });
});

describe("admin authentication", () => {
  it("is disabled when neither a TOTP secret nor an operator token is set", async () => {
    assert.equal(await resolveAdminAuth({}), null);
    const { store, bucket } = createStore();
    const response = await handleAdminSession(
      new Request(`${ORIGIN}/api/admin/session`),
      depsWith(store, bucket, { adminAuth: null }),
    );
    assert.equal(response.status, 404);
  });

  it("refuses a malformed configured owner email", async () => {
    await assert.rejects(
      () =>
        resolveAdminAuth({
          ADMIN_EMAIL: "not-an-email",
          ADMIN_TOTP_SECRET: ADMIN_SECRET_BASE32,
        }),
      TotpConfigError,
    );
  });

  it("signs in the owner with a valid code and sets a hardened session cookie", async () => {
    const { store, bucket } = createStore();
    const { token, deps } = await signIn(store, bucket);
    const setCookie = [...store.sessions.keys()];
    assert.equal(setCookie.length, 1);
    assert.notEqual(setCookie[0], token, "only the digest is stored");

    const session = await handleAdminSession(
      new Request(`${ORIGIN}/api/admin/session`, {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      }),
      deps,
    );
    assert.equal(session.status, 200);
    assert.equal((await session.json()).email, OWNER_EMAIL_DEFAULT);
  });

  it("writes an HttpOnly, Secure, SameSite=Strict, host-only cookie", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    const code = await totp(decodeBase32(ADMIN_SECRET_BASE32), NOW);
    const response = await handleAdminLogin(loginRequest(code), deps);
    const cookie = response.headers.get("set-cookie") ?? "";
    assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{40,};`));
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Max-Age=28800/);
    assert.equal(cookie.includes("Domain="), false);
  });

  it("rejects every non-owner email even with a valid code", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    const code = await totp(decodeBase32(ADMIN_SECRET_BASE32), NOW);
    const response = await handleAdminLogin(
      loginRequest(code, { email: "someone.else@example.test" }),
      deps,
    );
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "invalid_credentials");
    assert.equal(store.sessions.size, 0);
  });

  it("rejects a wrong code and counts the failure", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    const response = await handleAdminLogin(loginRequest("000000"), deps);
    assert.equal(response.status, 401);
    assert.equal([...store.counters.values()][0], 1);
  });

  it("refuses a replayed code", async () => {
    const { store, bucket } = createStore();
    const code = await totp(decodeBase32(ADMIN_SECRET_BASE32), NOW);
    const first = await handleAdminLogin(loginRequest(code), depsWith(store, bucket));
    assert.equal(first.status, 200);
    const replay = await handleAdminLogin(loginRequest(code), depsWith(store, bucket));
    assert.equal(replay.status, 401);
    assert.equal(store.sessions.size, 1);
  });

  it("rate limits repeated failures", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    for (let i = 0; i < 10; i += 1) {
      const response = await handleAdminLogin(loginRequest("000000"), deps);
      assert.equal(response.status, 401);
    }
    const locked = await handleAdminLogin(loginRequest("000000"), deps);
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) > 0);
  });

  it("requires same-origin and the custom admin header on POST", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    const code = await totp(decodeBase32(ADMIN_SECRET_BASE32), NOW);
    const noOrigin = await handleAdminLogin(
      new Request(`${ORIGIN}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ovanite-admin": "1" },
        body: JSON.stringify({ email: OWNER_EMAIL_DEFAULT, code }),
      }),
      deps,
    );
    assert.equal(noOrigin.status, 403);
    const wrongOrigin = await handleAdminLogin(
      loginRequest(code, { headers: { origin: "https://evil.example" } }),
      deps,
    );
    assert.equal(wrongOrigin.status, 403);
    const noHeader = await handleAdminLogin(
      new Request(`${ORIGIN}/api/admin/login`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: OWNER_EMAIL_DEFAULT, code }),
      }),
      deps,
    );
    assert.equal(noHeader.status, 403);
  });

  it("expires and revokes sessions", async () => {
    const { store, bucket } = createStore();
    const { token, deps } = await signIn(store, bucket);
    const cookie = `${SESSION_COOKIE}=${token}`;
    const expired = await handleAdminSession(
      new Request(`${ORIGIN}/api/admin/session`, { headers: { cookie } }),
      { ...deps, now: NOW + 9 * 60 * 60 * 1000 },
    );
    assert.equal(expired.status, 401);

    const logout = await handleAdminLogout(
      new Request(`${ORIGIN}/api/admin/logout`, {
        method: "POST",
        headers: adminHeaders({ cookie }),
        body: "{}",
      }),
      deps,
    );
    assert.equal(logout.status, 200);
    assert.equal(store.sessions.size, 0);
    const after = await handleAdminSession(
      new Request(`${ORIGIN}/api/admin/session`, { headers: { cookie } }),
      deps,
    );
    assert.equal(after.status, 401);
  });
});

describe("admin submissions and decisions", () => {
  it("lists every field and file state but no IP fingerprint or object key", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);
    const response = await handleAdminSubmissions(
      new Request(`${ORIGIN}/api/admin/submissions`, { headers: { cookie } }),
      deps,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.count, 2);
    assert.equal(body.total, 2);
    const ada = body.submissions.find((row) => row.id === SUBMISSION_ID);
    assert.equal(ada.email, "ada@example.test");
    assert.equal(ada.project, "Analytical Engine");
    assert.equal(ada.files.length, 2);
    assert.equal(ada.reviewStatus, "pending");
    assert.equal(ada.files[0].reviewStatus, "pending");
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("must-never-appear"), false);
    assert.equal(serialized.includes("objectKey"), false);
    assert.equal(serialized.includes("intake/2026"), false);
  });

  it("requires a session for every admin read", async () => {
    const { store, bucket } = createStore();
    const deps = depsWith(store, bucket);
    for (const path of [
      "/api/admin/submissions",
      `/api/admin/files/${FILE_ID}`,
      "/api/admin/session",
    ]) {
      const response = await handleAdminSubmissions(
        new Request(`${ORIGIN}${path}`),
        deps,
      );
      assert.equal(response.status, 401);
    }
  });

  it("approves one file without touching any other file or submission", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);
    const mirrored = [];
    const response = await handleAdminReviewFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}/review`, {
        method: "POST",
        headers: adminHeaders({ cookie }),
        body: JSON.stringify({ decision: "approved" }),
      }),
      {
        ...deps,
        mirror: {
          async updateReview(payload) {
            mirrored.push(payload);
          },
        },
      },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reviewStatus, "approved");
    assert.equal(store.files.get(FILE_ID).reviewStatus, "approved");
    assert.equal(store.files.get(OTHER_FILE_ID).reviewStatus, "pending");
    assert.equal(store.submissions.get(SUBMISSION_ID).review_status, "pending");
    assert.equal(store.audit.length, 1);
    assert.equal(store.audit[0].actorEmail, OWNER_EMAIL_DEFAULT);
    assert.equal(store.audit[0].fileId, FILE_ID);
    assert.equal(store.audit[0].submissionId, SUBMISSION_ID);
    assert.deepEqual(mirrored, [
      {
        submissionId: SUBMISSION_ID,
        fileId: FILE_ID,
        reviewStatus: "approved",
        reviewedAt: new Date(NOW).toISOString(),
      },
    ]);
  });

  it("rejects a file with a valid decision and refuses invalid decisions or unknown ids", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);
    const reject = await handleAdminReviewFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}/review`, {
        method: "POST",
        headers: adminHeaders({ cookie }),
        body: JSON.stringify({ decision: "rejected" }),
      }),
      deps,
    );
    assert.equal(reject.status, 200);
    assert.equal(store.files.get(FILE_ID).reviewStatus, "rejected");

    const invalid = await handleAdminReviewFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}/review`, {
        method: "POST",
        headers: adminHeaders({ cookie }),
        body: JSON.stringify({ decision: "maybe" }),
      }),
      deps,
    );
    assert.equal(invalid.status, 400);

    const missing = await handleAdminReviewFile(
      new Request(
        `${ORIGIN}/api/admin/files/99999999-9999-4999-8999-999999999999/review`,
        {
          method: "POST",
          headers: adminHeaders({ cookie }),
          body: JSON.stringify({ decision: "approved" }),
        },
      ),
      deps,
    );
    assert.equal(missing.status, 404);
  });

  it("approves and rejects a whole submission and audits the actor", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);
    const response = await handleAdminReviewSubmission(
      new Request(`${ORIGIN}/api/admin/submissions/${SUBMISSION_ID}/review`, {
        method: "POST",
        headers: adminHeaders({ cookie }),
        body: JSON.stringify({ decision: "approved" }),
      }),
      deps,
    );
    assert.equal(response.status, 200);
    assert.equal(store.submissions.get(SUBMISSION_ID).review_status, "approved");
    assert.equal(store.submissions.get(OTHER_SUBMISSION_ID).review_status, "pending");
    assert.equal(store.audit.at(-1).fileId, null);
    assert.equal(store.audit.at(-1).actorEmail, OWNER_EMAIL_DEFAULT);
  });

  it("rejects admin mutations that omit the origin or custom header", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);
    const response = await handleAdminReviewFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}/review`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      }),
      deps,
    );
    assert.equal(response.status, 403);
    assert.equal(store.files.get(FILE_ID).reviewStatus, "pending");
  });

  it("serves attachment bytes to the owner only and narrows inline previews", async () => {
    const { store, bucket } = createStore();
    const { cookie, deps } = await signIn(store, bucket);

    const denied = await handleAdminFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}`),
      deps,
    );
    assert.equal(denied.status, 401);

    const download = await handleAdminFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}`, {
        headers: { cookie },
      }),
      deps,
    );
    assert.equal(download.status, 200);
    assert.match(
      String(download.headers.get("content-disposition")),
      /^attachment;/,
    );
    assert.equal(download.headers.get("cache-control"), "no-store");
    assert.equal(
      download.headers.get("content-security-policy"),
      "default-src 'none'; sandbox",
    );
    assert.deepEqual(
      new Uint8Array(await download.arrayBuffer()),
      new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    );

    const notInline = await handleAdminFile(
      new Request(`${ORIGIN}/api/admin/files/${FILE_ID}?inline=1`, {
        headers: { cookie },
      }),
      deps,
    );
    assert.equal(notInline.status, 400);

    const inlineText = await handleAdminFile(
      new Request(`${ORIGIN}/api/admin/files/${TEXT_FILE_ID}?inline=1`, {
        headers: { cookie },
      }),
      deps,
    );
    assert.equal(inlineText.status, 200);
    assert.match(
      String(inlineText.headers.get("content-disposition")),
      /^inline;/,
    );
    assert.equal(await inlineText.text(), "hello");
  });
});

describe("submitter status", () => {
  function statusRequest(body, headers = {}) {
    return new Request(`${ORIGIN}/api/intake/status`, {
      method: "POST",
      headers: {
        origin: ALLOWED[0],
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.9",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  function statusDeps(store, overrides = {}) {
    return {
      store,
      rateSalt: "test-salt",
      now: NOW,
      allowedOrigins: ALLOWED,
      requestId: "req-status",
      ...overrides,
    };
  }

  it("returns only the matching submission and its review states", async () => {
    const { store } = createStore();
    store.files.get(FILE_ID).reviewStatus = "approved";
    store.files.get(FILE_ID).reviewedAt = "2026-12-22T11:00:00.000Z";
    store.submissions.get(SUBMISSION_ID).review_status = "approved";

    const response = await handleSubmissionStatus(
      statusRequest({ reference: SUBMISSION_ID, email: "ada@example.test" }),
      statusDeps(store),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reference, SUBMISSION_ID);
    assert.equal(body.reviewStatus, "approved");
    assert.equal(body.files.length, 2);
    const zip = body.files.find((file) => file.name === "engine.zip");
    assert.equal(zip.reviewStatus, "approved");
    assert.equal(zip.reviewedAt, "2026-12-22T11:00:00.000Z");
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("33333333"), false, "no file ids");
    assert.equal(serialized.includes("objectKey"), false);
    assert.equal(serialized.includes("intake/2026"), false);
  });

  it("hides the record from a wrong email exactly like an unknown reference", async () => {
    const { store } = createStore();
    const wrongEmail = await handleSubmissionStatus(
      statusRequest({ reference: SUBMISSION_ID, email: "evil@example.test" }),
      statusDeps(store),
    );
    const unknown = await handleSubmissionStatus(
      statusRequest({
        reference: "99999999-9999-4999-8999-999999999999",
        email: "evil@example.test",
      }),
      statusDeps(store),
    );
    assert.equal(wrongEmail.status, 404);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await wrongEmail.json(), await unknown.json());
  });

  it("rejects malformed input and foreign origins", async () => {
    const { store } = createStore();
    const malformed = await handleSubmissionStatus(
      statusRequest({ reference: "not-a-uuid", email: "ada@example.test" }),
      statusDeps(store),
    );
    assert.equal(malformed.status, 400);
    const foreign = await handleSubmissionStatus(
      statusRequest(
        { reference: SUBMISSION_ID, email: "ada@example.test" },
        { origin: "https://evil.example" },
      ),
      statusDeps(store),
    );
    assert.equal(foreign.status, 403);
  });

  it("rate limits bulk lookups", async () => {
    const { store } = createStore();
    store.takeRateToken = async () => 31;
    const response = await handleSubmissionStatus(
      statusRequest({ reference: SUBMISSION_ID, email: "ada@example.test" }),
      statusDeps(store),
    );
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get("retry-after")) > 0);
  });
});

describe("admin page shell", () => {
  it("serves the shell with a strict CSP and no inline script or data", async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/admin`),
      {},
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(response.headers.get("content-security-policy"), ADMIN_PAGE_CSP);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    const html = await response.text();
    assert.equal(html, ADMIN_PAGE_HTML);
    assert.match(html, /\/admin\/assets\/admin\.js/);
    assert.equal(/<script(?![^>]*src=)/.test(html), false);
    assert.equal(ADMIN_PAGE_CSP.includes("unsafe-inline"), false);
    assert.equal(ADMIN_PAGE_JS.includes("innerHTML"), false);
  });

  it("does not expose the admin API without a configured store", async () => {
    const response = await worker.fetch(
      new Request(`${ORIGIN}/api/admin/submissions`),
      {},
    );
    assert.equal(response.status, 503);
    const login = await worker.fetch(
      new Request(`${ORIGIN}/api/admin/login`, { method: "POST" }),
      {},
    );
    assert.equal(login.status, 503);
  });
});
