import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  DEFAULT_BANDS,
  DEFAULT_CRITERIA,
  SEED_VACANCIES,
} from "../src/recruitment-data.js";
import { RECRUITMENT_PAGE_CSP, RECRUITMENT_PAGE_HTML, RECRUITMENT_PAGE_JS } from "../src/recruitment-page.js";
import { createRecruitmentStore } from "../src/recruitment-store.js";
import {
  bandFor,
  summarizeRun,
  validateCriticalGate,
  validateRubric,
  validateScorecardInput,
  weightedScore,
} from "../src/scoring.js";
import { SESSION_COOKIE } from "../src/admin.js";
import { decodeBase32, encodeBase32, totp } from "../src/totp.js";
import worker from "../src/worker.js";

const BASE = "https://intake.example.test";
const PUBLIC_ORIGIN = "https://ovanite.vercel.app";
const TOKEN = "t".repeat(48);
const TOTP_SECRET = encodeBase32(new TextEncoder().encode("12345678901234567890"));
const OWNER_EMAIL = "therealabhijeetjain@gmail.com";

function normalize(value) {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function createD1() {
  const db = new DatabaseSync(":memory:");
  function build(sql, params = []) {
    return {
      bind(...args) {
        return build(sql, args.map(normalize));
      },
      async run() {
        const stmt = db.prepare(sql);
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) }, success: true };
      },
      async first() {
        const stmt = db.prepare(sql);
        const row = stmt.get(...params);
        return row ? { ...row } : null;
      },
      async all() {
        const stmt = db.prepare(sql);
        const rows = stmt.all(...params);
        return { results: rows.map((row) => ({ ...row })) };
      },
      runSync() {
        const stmt = db.prepare(sql);
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    raw: db,
    prepare(sql) {
      return build(sql);
    },
    async batch(statements) {
      // D1 runs a batch inside one transaction; mirror that so rollback
      // behavior on failure is exercised by the tests.
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.runSync());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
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

function createEnv() {
  const DB = createD1();
  const FILES = createBucket();
  const env = {
    DB,
    FILES,
    INTAKE_ADMIN_TOKEN: TOKEN,
    RATE_SALT: "test-salt",
    ADMIN_TOTP_SECRET: TOTP_SECRET,
  };
  return { env, DB, FILES };
}

let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `203.0.113.${ipCounter % 250}`;
}

function makeRequest(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  const ip = options.ip ?? nextIp();
  if (ip) headers["cf-connecting-ip"] = ip;
  const init = { method: options.method ?? "GET", headers };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.admin) {
    headers.origin = BASE;
    headers["x-ovanite-admin"] = "1";
    if (options.method && options.method !== "GET") headers["content-type"] = "application/json";
  }
  if (options.public && options.method && options.method !== "GET") {
    headers.origin = PUBLIC_ORIGIN;
    if (!(options.body instanceof FormData)) headers["content-type"] = "application/json";
  }
  if (options.body !== undefined) {
    init.body = options.body instanceof FormData ? options.body : JSON.stringify(options.body);
  }
  return new Request(`${BASE}${path}`, init);
}

async function call(env, path, options = {}) {
  const response = await worker.fetch(makeRequest(path, options), env);
  let data = null;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  } else {
    try {
      data = await response.text();
    } catch {
      data = null;
    }
  }
  return { response, data };
}

async function ownerLogin(env) {
  const code = await totp(decodeBase32(TOTP_SECRET), Date.now());
  const { response, data } = await call(env, "/api/admin/login", {
    method: "POST",
    admin: true,
    body: { email: OWNER_EMAIL, code },
  });
  assert.equal(response.status, 200, JSON.stringify(data));
  const setCookie = response.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0];
}

function validApplication(overrides = {}) {
  return {
    vacancySlug: "founding-full-stack-product-engineer",
    fullName: "Ada Lovelace",
    email: "ada@example.test",
    projectDescription: "A complete task tracker with authentication, teams, tasks and tests that runs end to end.",
    contribution: "I designed and built the whole application.",
    technicalExplanation: "TypeScript frontend, Node API, SQL schema with constraints and integration tests.",
    assessmentRoute: "existing_product",
    consent: true,
    ...overrides,
  };
}

async function publishVacancy(env, ownerCookie, slug = "founding-full-stack-product-engineer") {
  const list = await call(env, "/api/admin/careers/vacancies", { cookie: ownerCookie });
  const vacancy = list.data.vacancies.find((row) => row.slug === slug);
  assert.ok(vacancy, `vacancy ${slug} seeded`);
  let current = vacancy;
  if (current.status === "draft") {
    const submitted = await call(env, `/api/admin/careers/vacancies/${current.id}/transition`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { action: "submit" },
    });
    assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
    current = submitted.data.vacancy;
  }
  if (current.status === "pending_approval") {
    const approved = await call(env, `/api/admin/careers/vacancies/${current.id}/transition`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { action: "approve" },
    });
    assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
    current = approved.data.vacancy;
  }
  return current;
}

describe("scoring engine", () => {
  it("validates the baseline rubric and rejects malformed rubrics", () => {
    assert.equal(validateRubric(DEFAULT_CRITERIA, DEFAULT_BANDS).ok, true);
    assert.equal(
      validateRubric(DEFAULT_CRITERIA.map((c) => ({ ...c, weight: 10 }))).ok,
      false,
    );
    assert.equal(
      validateRubric([...DEFAULT_CRITERIA, { key: "product_completeness", label: "Dup", weight: 0 }]).ok,
      false,
    );
  });

  it("computes hand-verified weighted scores", () => {
    const all5 = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, 5]));
    assert.equal(weightedScore(all5, DEFAULT_CRITERIA).total, 100);
    const all3 = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, 3]));
    assert.equal(weightedScore(all3, DEFAULT_CRITERIA).total, 60);
    const oneZero = { ...all5, product_completeness: 0 };
    assert.equal(weightedScore(oneZero, DEFAULT_CRITERIA).total, 85);
    const mixed = {
      product_completeness: 5,
      architecture_engineering: 4,
      security_privacy: 3,
      code_quality_maintainability: 2,
      testing_reliability: 1,
      deployment_operations: 0,
      product_thinking_ux: 5,
      ownership_communication: 4,
    };
    assert.equal(weightedScore(mixed, DEFAULT_CRITERIA).total, 62);
    assert.equal(weightedScore({ ...all5, security_privacy: 6 }, DEFAULT_CRITERIA).ok, false);
    assert.equal(weightedScore({ ...all5, security_privacy: 2.5 }, DEFAULT_CRITERIA).ok, false);
  });

  it("maps advisory decision bands at exact boundaries", () => {
    assert.equal(bandFor(100).label, "strong_evidence");
    assert.equal(bandFor(85).label, "strong_evidence");
    assert.equal(bandFor(84.99).label, "potential");
    assert.equal(bandFor(70).label, "potential");
    assert.equal(bandFor(69.99).label, "evidence_gaps");
    assert.equal(bandFor(55).label, "evidence_gaps");
    assert.equal(bandFor(54.99).label, "below_threshold");
    assert.equal(bandFor(85).advisoryOnly, true);
  });

  it("requires a rating and evidence for every criterion", () => {
    const ratings = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, 4]));
    const evidence = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, "Verified in the repository."]));
    assert.equal(validateScorecardInput({ ratings, evidence, criteria: DEFAULT_CRITERIA }).ok, true);
    const missing = { ...evidence, security_privacy: "" };
    const checked = validateScorecardInput({ ratings, evidence: missing, criteria: DEFAULT_CRITERIA });
    assert.equal(checked.ok, false);
    assert.ok(checked.errors.includes("evidence_required:security_privacy"));
    const extra = validateScorecardInput({
      ratings: { ...ratings, unknown: 3 },
      evidence,
      criteria: DEFAULT_CRITERIA,
    });
    assert.equal(extra.ok, false);
  });

  it("detects reviewer disagreement, conflicting gates and confirmed critical gates", () => {
    const ratingsFor = (value) => Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, value]));
    const evidence = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, "Evidence noted."]));
    const a = { id: "a", reviewerEmail: "r1@example.test", total: 90, ratings: ratingsFor(5), evidence };
    const b = { id: "b", reviewerEmail: "r2@example.test", total: 70, ratings: ratingsFor(3), evidence };
    const single = summarizeRun({ scorecards: [a], gates: [], rubric: null });
    assert.ok(single.flags.some((flag) => flag.code === "incomplete_reviews"));
    const pair = summarizeRun({ scorecards: [a, b], gates: [], rubric: null });
    assert.ok(pair.flags.some((flag) => flag.code === "total_disagreement"));
    assert.ok(pair.flags.some((flag) => flag.code === "criterion_disagreement"));
    assert.equal(pair.average, 80);
    assert.equal(pair.band.label, "potential");
    assert.equal(pair.advisoryOnly, true);

    const conflicting = summarizeRun({
      scorecards: [a, b],
      gates: [
        { id: "g1", code: "secret_exposure", status: "confirmed", reviewerEmail: "r1@example.test", severity: "critical" },
        { id: "g2", code: "secret_exposure", status: "cleared", reviewerEmail: "r2@example.test", severity: "critical" },
      ],
      rubric: null,
    });
    assert.ok(conflicting.flags.some((flag) => flag.code === "gate_conflict"));
    assert.equal(conflicting.gates.blocksWithoutResolution, true);
    assert.equal(conflicting.requiresAdjudication, true);

    const missingEvidence = { ...evidence, security_privacy: "" };
    const cardWithGap = { ...a, evidence: missingEvidence };
    const gap = summarizeRun({ scorecards: [cardWithGap, b], gates: [], rubric: null });
    assert.ok(gap.flags.some((flag) => flag.code === "missing_evidence"));
  });

  it("validates critical gate records", () => {
    assert.equal(validateCriticalGate({ code: "secret_exposure", finding: "A live API key is committed to the repository.", evidence: "File config.js line 4.", severity: "critical" }).ok, true);
    assert.equal(validateCriticalGate({ code: "made_up", finding: "Something long enough here.", evidence: "Evidence.", severity: "high" }).ok, false);
    assert.equal(validateCriticalGate({ code: "secret_exposure", finding: "short", evidence: "x", severity: "huge" }).ok, false);
  });
});

describe("recruitment schema, seed and public vacancies", () => {
  it("seeds six drafts, one published rubric and two templates without exposing drafts", async () => {
    const { env } = createEnv();
    const publicList = await call(env, "/api/careers/vacancies", { public: true });
    assert.equal(publicList.response.status, 200);
    assert.equal(publicList.data.count, 0);

    const ownerCookie = await ownerLogin(env);
    const adminList = await call(env, "/api/admin/careers/vacancies", { cookie: ownerCookie });
    assert.equal(adminList.response.status, 200);
    assert.equal(adminList.data.vacancies.length, 6);
    const seeded = adminList.data.vacancies.filter((v) => v.createdBy === "system:seed");
    assert.equal(seeded.length, 6);
    for (const vacancy of seeded) {
      assert.equal(vacancy.status, "draft");
      assert.equal(vacancy.compensationConfirmed, false);
      assert.ok(vacancy.responsibilities.length > 0);
      assert.equal(vacancy.employmentType, null);
    }
    const priorityTitles = seeded.slice(0, 2).map((v) => v.title);
    assert.match(priorityTitles[0], /Founding Technical Lead/);
    assert.match(priorityTitles[1], /Founding Full-Stack Product Engineer/);

    const detail = await call(env, "/api/careers/vacancies/founding-full-stack-product-engineer");
    assert.equal(detail.response.status, 404);

    const rubrics = await call(env, "/api/admin/careers/rubrics", { cookie: ownerCookie });
    assert.equal(rubrics.data.rubrics.filter((r) => r.status === "published").length, 1);
    const templates = await call(env, "/api/admin/careers/templates", { cookie: ownerCookie });
    assert.equal(templates.data.templates.length, 2);
    assert.ok(templates.data.templates.some((t) => t.route === "existing_product" && t.status === "published"));
    assert.ok(templates.data.templates.some((t) => t.route === "controlled_build" && t.status === "published"));
  });

  it("publishes only after submit and owner approval, and hides unconfirmed compensation", async () => {
    const { env } = createEnv();
    const ownerCookie = await ownerLogin(env);
    const vacancy = await publishVacancy(env, ownerCookie);
    assert.equal(vacancy.status, "published");

    const publicList = await call(env, "/api/careers/vacancies", { public: true });
    assert.equal(publicList.data.count, 1);
    assert.equal(publicList.data.vacancies[0].slug, "founding-full-stack-product-engineer");
    assert.equal(publicList.data.vacancies[0].compensation, null);
    const publicDetail = await call(env, "/api/careers/vacancies/founding-full-stack-product-engineer");
    assert.equal(publicDetail.response.status, 200);
    assert.equal(publicDetail.data.vacancy.compensation, null);

    // Invalid transition is refused.
    const invalidTransition = await call(env, `/api/admin/careers/vacancies/${vacancy.id}/transition`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { action: "submit" },
    });
    assert.equal(invalidTransition.response.status, 409);
    assert.equal(invalidTransition.data.error, "invalid_transition");

    // Confirming compensation requires an owner edit with the current version.
    const updated = await call(env, `/api/admin/careers/vacancies/${vacancy.id}`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ...vacancy, compensationConfirmed: true, version: vacancy.version },
    });
    assert.equal(updated.response.status, 200, JSON.stringify(updated.data));
    const confirmed = await call(env, "/api/careers/vacancies/founding-full-stack-product-engineer");
    assert.deepEqual(confirmed.data.vacancy.compensation, { amount: 50000, currency: "INR" });

    // Stale version is refused.
    const stale = await call(env, `/api/admin/careers/vacancies/${vacancy.id}`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ...vacancy, version: vacancy.version },
    });
    assert.equal(stale.response.status, 409);
    assert.equal(stale.data.error, "version_conflict");
  });
});

describe("public applications and status", () => {
  it("accepts a valid application, rejects invalid input and blocks duplicates", async () => {
    const { env } = createEnv();
    const ownerCookie = await ownerLogin(env);
    await publishVacancy(env, ownerCookie);

    const invalid = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: { vacancySlug: "founding-full-stack-product-engineer", fullName: "A", email: "bad", consent: false },
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.data.error, "invalid");
    assert.ok(invalid.data.fields.fullName);
    assert.ok(invalid.data.fields.email);
    assert.ok(invalid.data.fields.consent);

    const draftOnly = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: validApplication({ vacancySlug: "founding-technical-lead" }),
    });
    assert.equal(draftOnly.response.status, 400);
    assert.ok(draftOnly.data.fields.vacancy);

    const honeypot = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: validApplication({ website: "http://spam.example" }),
    });
    assert.equal(honeypot.response.status, 201);
    assert.equal(honeypot.data.reference, undefined);

    const created = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: validApplication(),
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.match(created.data.reference, /^OVA-\d{4}-FSE-[A-Z2-9]{8}$/);
    assert.equal(created.data.status, "received");

    const duplicate = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: validApplication(),
    });
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.data.status, "duplicate");
    assert.equal(duplicate.data.reference, created.data.reference);
  });

  it("accepts files, stores them privately, and shows status only to the matching reference and email", async () => {
    const { env, FILES } = createEnv();
    const ownerCookie = await ownerLogin(env);
    await publishVacancy(env, ownerCookie);

    const form = new FormData();
    form.set("payload", JSON.stringify(validApplication({ email: "grace@example.test", fullName: "Grace Hopper" })));
    form.set("files", new Blob([new TextEncoder().encode("hello notes")], { type: "text/plain" }), "notes.txt");
    const created = await call(env, "/api/careers/applications", {
      method: "POST",
      public: true,
      body: form,
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.attachments.length, 1);
    assert.equal(created.data.attachments[0].name, "notes.txt");
    const keys = [...FILES.objects.keys()];
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^careers\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.txt$/);

    const reference = created.data.reference;
    const status = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference, email: "grace@example.test" },
    });
    assert.equal(status.response.status, 200);
    assert.equal(status.data.status, "submitted");
    assert.equal(status.data.vacancy.slug, "founding-full-stack-product-engineer");
    assert.equal(status.data.attachments[0].name, "notes.txt");
    const serialized = JSON.stringify(status.data);
    assert.equal(serialized.includes("grace@example.test"), false);
    assert.equal(serialized.includes("objectKey"), false);
    assert.equal(serialized.includes("careers/"), false);
    assert.equal(serialized.includes("notes.txt"), true);

    const wrongEmail = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference, email: "wrong@example.test" },
    });
    const unknown = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference: "OVA-2026-FSE-ZZZZZZZZ", email: "wrong@example.test" },
    });
    assert.equal(wrongEmail.response.status, 404);
    assert.equal(unknown.response.status, 404);
    assert.deepEqual(wrongEmail.data, unknown.data);

    const noArtifactRoute = await call(env, "/api/files");
    assert.equal(noArtifactRoute.response.status, 401);
  });

  it("rate limits applications and status checks per client", async () => {
    const { env } = createEnv();
    const ownerCookie = await ownerLogin(env);
    await publishVacancy(env, ownerCookie);
    const ip = "198.51.100.55";
    let last;
    for (let i = 0; i < 6; i += 1) {
      last = await call(env, "/api/careers/applications", {
        method: "POST",
        public: true,
        ip,
        body: validApplication({ email: `user${i}@example.test`, projectDescription: `A distinct complete project description number ${i} with enough words to pass validation.` }),
      });
    }
    assert.equal(last.response.status, 429);
    assert.ok(Number(last.response.headers.get("retry-after")) > 0);

    const statusIp = "198.51.100.77";
    let lastStatus;
    for (let i = 0; i < 31; i += 1) {
      lastStatus = await call(env, "/api/careers/status", {
        method: "POST",
        public: true,
        ip: statusIp,
        body: { reference: "OVA-2026-FSE-ZZZZZZZZ", email: "nobody@example.test" },
      });
    }
    assert.equal(lastStatus.response.status, 429);
  });
});

describe("recruitment admin authorization and workflow", () => {
  it("enforces owner, editor and viewer permissions, CSRF and reviewer invitations", async () => {
    const { env } = createEnv();
    const ownerCookie = await ownerLogin(env);

    const unauth = await call(env, "/api/admin/careers/me");
    assert.equal(unauth.response.status, 401);

    const noCsrf = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      headers: { origin: BASE, "content-type": "application/json" },
      body: JSON.stringify({ email: "editor@example.test", role: "editor" }),
    });
    assert.equal(noCsrf.response.status, 403);

    const wrongOrigin = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      headers: { origin: "https://evil.example", "x-ovanite-admin": "1", "content-type": "application/json" },
      body: JSON.stringify({ email: "editor@example.test", role: "editor" }),
    });
    assert.equal(wrongOrigin.response.status, 403);

    const ownerMe = await call(env, "/api/admin/careers/me", { cookie: ownerCookie });
    assert.equal(ownerMe.data.actor.role, "owner");
    assert.deepEqual(ownerMe.data.permissions, ["*"]);

    // Add editor and viewer.
    const addEditor = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { email: "editor@example.test", role: "editor" },
    });
    assert.equal(addEditor.response.status, 201);
    const editor = addEditor.data.staff.find((row) => row.email === "editor@example.test");
    assert.ok(editor);
    const addViewer = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { email: "viewer@example.test", role: "viewer" },
    });
    assert.equal(addViewer.response.status, 201);
    const viewer = addViewer.data.staff.find((row) => row.email === "viewer@example.test");

    const inviteEditor = await call(env, `/api/admin/careers/staff/${editor.id}/invite`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(inviteEditor.response.status, 201);
    assert.match(inviteEditor.data.link, new RegExp(`^${BASE}/admin/recruitment#reviewer=[A-Za-z0-9_-]{40,}$`));
    const editorToken = inviteEditor.data.link.split("#reviewer=")[1];
    const exchange = await call(env, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      admin: true,
      headers: { "content-type": "application/json" },
      body: { token: editorToken },
    });
    assert.equal(exchange.response.status, 200, JSON.stringify(exchange.data));
    const editorCookie = (exchange.response.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(editorCookie, new RegExp(`^${SESSION_COOKIE}=`));
    const replay = await call(env, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      admin: true,
      headers: { "content-type": "application/json" },
      body: { token: editorToken },
    });
    assert.equal(replay.response.status, 401);

    const editorMe = await call(env, "/api/admin/careers/me", { cookie: editorCookie });
    assert.equal(editorMe.data.actor.role, "editor");

    const inviteViewer = await call(env, `/api/admin/careers/staff/${viewer.id}/invite`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    const viewerToken = inviteViewer.data.link.split("#reviewer=")[1];
    const viewerExchange = await call(env, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      admin: true,
      headers: { "content-type": "application/json" },
      body: { token: viewerToken },
    });
    const viewerCookie = (viewerExchange.response.headers.get("set-cookie") ?? "").split(";")[0];
    const viewerMe = await call(env, "/api/admin/careers/me", { cookie: viewerCookie });
    assert.equal(viewerMe.data.actor.role, "viewer");

    // Owner signs in through TOTP only; a staff cookie cannot use owner routes.
    const legacy = await call(env, "/api/admin/submissions", { cookie: editorCookie });
    assert.equal(legacy.response.status, 401);

    // Viewer cannot mutate.
    const viewerStaff = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: viewerCookie,
      admin: true,
      body: { email: "x@example.test", role: "viewer" },
    });
    assert.equal(viewerStaff.response.status, 403);

    // Editor can create drafts but cannot publish or manage staff.
    const editorCreate = await call(env, "/api/admin/careers/vacancies", {
      method: "POST",
      cookie: editorCookie,
      admin: true,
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
    assert.equal(editorCreate.response.status, 201, JSON.stringify(editorCreate.data));
    const editorDraft = editorCreate.data.vacancy;
    const editorSubmit = await call(env, `/api/admin/careers/vacancies/${editorDraft.id}/transition`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { action: "submit" },
    });
    assert.equal(editorSubmit.response.status, 200);
    const editorApprove = await call(env, `/api/admin/careers/vacancies/${editorDraft.id}/transition`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { action: "approve" },
    });
    assert.equal(editorApprove.response.status, 403);
    const editorStaff = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { email: "another@example.test", role: "viewer" },
    });
    assert.equal(editorStaff.response.status, 403);

    // Revoking the editor ends their session immediately.
    const revoke = await call(env, `/api/admin/careers/staff/${editor.id}/revoke`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(revoke.response.status, 200);
    const afterRevoke = await call(env, "/api/admin/careers/me", { cookie: editorCookie });
    assert.equal(afterRevoke.response.status, 401);
  });

  it("runs the full pipeline: assessment, independent scorecards, amendments, gates, adjudication, offer, audit and erasure", async () => {
    const { env, FILES } = createEnv();
    const ownerCookie = await ownerLogin(env);
    await publishVacancy(env, ownerCookie);

    // Add an editor and an invite link we activate after assigning them.
    const addEditor = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { email: "reviewer@example.test", role: "editor" },
    });
    const editor = addEditor.data.staff.find((row) => row.email === "reviewer@example.test");
    const invite = await call(env, `/api/admin/careers/staff/${editor.id}/invite`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    const editorToken = invite.data.link.split("#reviewer=")[1];
    const exchange = await call(env, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      admin: true,
      headers: { "content-type": "application/json" },
      body: { token: editorToken },
    });
    const editorCookie = (exchange.response.headers.get("set-cookie") ?? "").split(";")[0];

    const form = new FormData();
    form.set("payload", JSON.stringify(validApplication({ email: "candidate@example.test", fullName: "Candidate One" })));
    form.set("files", new Blob([new TextEncoder().encode("# README\nSetup instructions")], { type: "text/markdown" }), "README.md");
    const created = await call(env, "/api/careers/applications", { method: "POST", public: true, body: form });
    assert.equal(created.response.status, 201);
    const reference = created.data.reference;

    const listed = await call(env, "/api/admin/careers/applications?q=Candidate", { cookie: ownerCookie });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.total, 1);
    const applicationId = listed.data.applications[0].id;
    assert.equal(listed.data.applications[0].artifactCount, 1);
    const serializedList = JSON.stringify(listed.data);
    assert.equal(serializedList.includes("ip_hash"), false);
    assert.equal(serializedList.includes("objectKey"), false);

    // No session can read a file; the owner gets bytes with sandbox headers.
    const noAuthFile = await call(env, `/api/admin/careers/files/${(await call(env, `/api/admin/careers/applications/${applicationId}`, { cookie: ownerCookie })).data.artifacts[0].id}`);
    assert.equal(noAuthFile.response.status, 401);

    const detail0 = await call(env, `/api/admin/careers/applications/${applicationId}`, { cookie: ownerCookie });
    const artifactId = detail0.data.artifacts[0].id;
    const inline = await call(env, `/api/admin/careers/files/${artifactId}?inline=1`, { cookie: ownerCookie });
    assert.equal(inline.response.status, 200);
    assert.match(String(inline.response.headers.get("content-disposition")), /^inline;/);
    assert.equal(inline.response.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.equal(inline.data, "# README\nSetup instructions");

    const download = await call(env, `/api/admin/careers/files/${artifactId}`, { cookie: ownerCookie });
    assert.match(String(download.response.headers.get("content-disposition")), /^attachment;/);

    // Viewer cannot read the applications (no staff viewer exists here) and
    // editor cannot publish or record decisions.
    const editorPublish = await call(env, `/api/admin/careers/vacancies/${(await call(env, "/api/admin/careers/vacancies", { cookie: ownerCookie })).data.vacancies.find((v) => v.status === "published").id}/transition`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { action: "pause" },
    });
    assert.equal(editorPublish.response.status, 403);

    // Pipeline: initial review -> evidence review -> assessment invitation.
    for (const status of ["under_initial_review", "evidence_review"]) {
      const moved = await call(env, `/api/admin/careers/applications/${applicationId}/transition`, {
        method: "POST",
        cookie: editorCookie,
        admin: true,
        body: { status, note: `Moved to ${status}`, internalNote: "Internal only note" },
      });
      assert.equal(moved.response.status, 200, JSON.stringify(moved.data));
    }
    const invited = await call(env, `/api/admin/careers/applications/${applicationId}/assessment`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { route: "existing_product", dueAt: new Date(Date.now() + 7 * 86400000).toISOString() },
    });
    assert.equal(invited.response.status, 201, JSON.stringify(invited.data));
    const runId = invited.data.run.run.id;
    assert.equal(invited.data.run.run.status, "invited");
    assert.equal(invited.data.run.rubric.version, 1);

    // Candidate sees the assessment instructions and no internal notes.
    const status = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference, email: "candidate@example.test" },
    });
    assert.equal(status.response.status, 200);
    assert.equal(status.data.status, "assessment_invited");
    assert.equal(status.data.assessment.route, "existing_product");
    assert.ok(status.data.assessment.scope.length > 20);
    assert.equal(JSON.stringify(status.data).includes("Internal only note"), false);
    assert.equal(JSON.stringify(status.data).includes("reviewer@example.test"), false);

    // Run lifecycle.
    for (const [statusValue, summary] of [
      ["in_progress", undefined],
      ["submitted", "Candidate submitted repo and README; demo link is live."],
    ]) {
      const moved = await call(env, `/api/admin/careers/runs/${runId}/status`, {
        method: "POST",
        cookie: editorCookie,
        admin: true,
        body: { status: statusValue, submissionSummary: summary },
      });
      assert.equal(moved.response.status, 200, JSON.stringify(moved.data));
    }
    const appAfterRun = await call(env, `/api/admin/careers/applications/${applicationId}`, { cookie: ownerCookie });
    assert.equal(appAfterRun.data.application.status, "assessment_submitted");
    const toReview = await call(env, `/api/admin/careers/applications/${applicationId}/transition`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { status: "technical_review" },
    });
    assert.equal(toReview.response.status, 200);

    // Owner is not assigned yet: scorecard is refused.
    const ratings = (value) => Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, value]));
    const evidence = Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.key, `Verified evidence for ${c.key}.`]));
    const unassigned = await call(env, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ratings: ratings(4), evidence },
    });
    assert.equal(unassigned.response.status, 403);
    assert.equal(unassigned.data.error, "not_assigned");

    // Assign both reviewers. Only the owner may assign reviewers or adjudicators.
    const editorAssign = await call(env, `/api/admin/careers/runs/${runId}/assignments`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { reviewerEmail: OWNER_EMAIL, assignmentRole: "reviewer" },
    });
    assert.equal(editorAssign.response.status, 403, JSON.stringify(editorAssign.data));
    for (const reviewerEmail of ["reviewer@example.test", OWNER_EMAIL]) {
      const assigned = await call(env, `/api/admin/careers/runs/${runId}/assignments`, {
        method: "POST",
        cookie: ownerCookie,
        admin: true,
        body: { reviewerEmail, assignmentRole: "reviewer" },
      });
      assert.equal(assigned.response.status, 201, JSON.stringify(assigned.data));
    }
    // A third reviewer is added as staff and assigned as adjudicator.
    const addThird = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { email: "third.reviewer@example.test", role: "editor" },
    });
    assert.equal(addThird.response.status, 201, JSON.stringify(addThird.data));
    const adjudicatorAssign = await call(env, `/api/admin/careers/runs/${runId}/assignments`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { reviewerEmail: "third.reviewer@example.test", assignmentRole: "adjudicator" },
    });
    assert.equal(adjudicatorAssign.response.status, 201, JSON.stringify(adjudicatorAssign.data));
    const duplicateAssign = await call(env, `/api/admin/careers/runs/${runId}/assignments`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { reviewerEmail: OWNER_EMAIL, assignmentRole: "reviewer" },
    });
    assert.equal(duplicateAssign.response.status, 409);
    const nonStaffAssign = await call(env, `/api/admin/careers/runs/${runId}/assignments`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { reviewerEmail: "stranger@example.test", assignmentRole: "reviewer" },
    });
    assert.equal(nonStaffAssign.response.status, 400);

    // Editor submits a 5/5 scorecard (total 100).
    const editorCard = await call(env, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { ratings: ratings(5), evidence },
    });
    assert.equal(editorCard.response.status, 201, JSON.stringify(editorCard.data));
    const editorCardId = editorCard.data.scorecards.find((c) => c.reviewerEmail === "reviewer@example.test").id;
    assert.equal(editorCard.data.summary.scorecardCount, 1);
    assert.ok(editorCard.data.summary.flags.some((flag) => flag.code === "incomplete_reviews"));

    // Owner submits a lower scorecard: a 20-point total disagreement is detected.
    const ownerCard = await call(env, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ratings: ratings(4), evidence, notes: "Lower ratings with evidence." },
    });
    assert.equal(ownerCard.response.status, 201, JSON.stringify(ownerCard.data));
    assert.equal(ownerCard.data.summary.scorecardCount, 2);
    assert.equal(ownerCard.data.summary.average, 90);
    assert.ok(ownerCard.data.summary.flags.some((flag) => flag.code === "total_disagreement"));
    assert.equal(ownerCard.data.summary.flags.some((flag) => flag.code === "criterion_disagreement"), false);
    assert.equal(ownerCard.data.summary.requiresAdjudication, true);

    // Re-submitting without amendsId is refused; amending keeps history.
    const noAmend = await call(env, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { ratings: ratings(5), evidence },
    });
    assert.equal(noAmend.response.status, 409);
    assert.equal(noAmend.data.error, "amendment_required");
    const amended = await call(env, `/api/admin/careers/runs/${runId}/scorecards`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { ratings: ratings(4), evidence, notes: "Amended after checking tests.", amendsId: editorCardId },
    });
    assert.equal(amended.response.status, 201, JSON.stringify(amended.data));
    const editorActive = amended.data.scorecards.filter((c) => c.reviewerEmail === "reviewer@example.test");
    assert.equal(editorActive.length, 1);
    assert.equal(editorActive[0].revision, 2);
    assert.equal(editorActive[0].total, 80);
    const editorHistory = amended.data.scorecardHistory.filter((c) => c.reviewerEmail === "reviewer@example.test");
    assert.equal(editorHistory.length, 2);
    assert.ok(editorHistory.some((c) => c.status === "amended" && c.total === 100));
    assert.equal(amended.data.summary.flags.some((flag) => flag.code === "total_disagreement"), false);

    // A confirmed critical gate blocks a hire recommendation until adjudicated.
    const gate = await call(env, `/api/admin/careers/runs/${runId}/gates`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: {
        code: "fabricated_evidence",
        severity: "critical",
        finding: "The submitted test report appears to be fabricated.",
        evidence: "The reported test count does not match the repository.",
        verification: "Ran the suite locally: 0 tests.",
      },
    });
    assert.equal(gate.response.status, 201, JSON.stringify(gate.data));
    const gateId = gate.data.gate.id;
    const confirmGate = await call(env, `/api/admin/careers/gates/${gateId}`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { status: "confirmed", resolutionNote: "Confirmed with the reviewer." },
    });
    assert.equal(confirmGate.response.status, 200);

    const rationale = "Reviewers considered the complete evidence and recorded the recommendation.";
    const blocked = await call(env, `/api/admin/careers/applications/${applicationId}/decisions`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { recommendation: "hire", rationale },
    });
    assert.equal(blocked.response.status, 409);
    assert.equal(blocked.data.error, "critical_gate_confirmed");

    const editorDecision = await call(env, `/api/admin/careers/applications/${applicationId}/decisions`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { recommendation: "hire", rationale },
    });
    assert.equal(editorDecision.response.status, 403);

    const adjudicationBody = {
      adjudicatorEmail: "third.reviewer@example.test",
      outcome: "progress_with_conditions",
      rationale: "Third reviewer verified the discrepancy and documented the resolution.",
    };
    const unassignedAdjudicator = await call(env, `/api/admin/careers/runs/${runId}/adjudicate`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ...adjudicationBody, adjudicatorEmail: "stranger@example.test" },
    });
    assert.equal(unassignedAdjudicator.response.status, 400, JSON.stringify(unassignedAdjudicator.data));
    assert.equal(unassignedAdjudicator.data.error, "adjudicator_not_assigned");
    const reviewerAdjudicator = await call(env, `/api/admin/careers/runs/${runId}/adjudicate`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { ...adjudicationBody, adjudicatorEmail: "reviewer@example.test" },
    });
    assert.equal(reviewerAdjudicator.response.status, 400, JSON.stringify(reviewerAdjudicator.data));
    assert.equal(reviewerAdjudicator.data.error, "adjudicator_not_assigned");
    const adjudication = await call(env, `/api/admin/careers/runs/${runId}/adjudicate`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: adjudicationBody,
    });
    assert.equal(adjudication.response.status, 201, JSON.stringify(adjudication.data));
    assert.equal(adjudication.data.adjudication.finalScore, 80);

    const decision = await call(env, `/api/admin/careers/applications/${applicationId}/decisions`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { recommendation: "hire", rationale },
    });
    assert.equal(decision.response.status, 201, JSON.stringify(decision.data));
    assert.equal(decision.data.decision.recommendation, "hire");

    // A gate confirmed after an adjudication invalidates it: offers stay
    // blocked until a new adjudication covers the new evidence.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const lateGate = await call(env, `/api/admin/careers/runs/${runId}/gates`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: {
        code: "secret_exposure",
        severity: "critical",
        finding: "A committed file appears to contain a live credential.",
        evidence: "The repository history includes the credential in two commits.",
        verification: "Checked the commit history and the file body.",
      },
    });
    assert.equal(lateGate.response.status, 201, JSON.stringify(lateGate.data));
    const confirmedLate = await call(env, `/api/admin/careers/gates/${lateGate.data.gate.id}`, {
      method: "POST",
      cookie: editorCookie,
      admin: true,
      body: { status: "confirmed", resolutionNote: "Confirmed from the repository history." },
    });
    assert.equal(confirmedLate.response.status, 200, JSON.stringify(confirmedLate.data));
    const blockedOffer = await call(env, `/api/admin/careers/applications/${applicationId}/offers`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { compensationAmount: 50000, compensationCurrency: "INR", engagementType: "full_time" },
    });
    assert.equal(blockedOffer.response.status, 409, JSON.stringify(blockedOffer.data));
    assert.equal(blockedOffer.data.error, "critical_gate_confirmed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const readjudication = await call(env, `/api/admin/careers/runs/${runId}/adjudicate`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {
        adjudicatorEmail: "third.reviewer@example.test",
        outcome: "progress_with_conditions",
        rationale: "Third reviewer confirmed the new gate is remediated and documented the evidence.",
      },
    });
    assert.equal(readjudication.response.status, 201, JSON.stringify(readjudication.data));

    // Offer draft, issue, accept.
    const offerDraft = await call(env, `/api/admin/careers/applications/${applicationId}/offers`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { compensationAmount: 50000, compensationCurrency: "INR", engagementType: "full_time" },
    });
    assert.equal(offerDraft.response.status, 201, JSON.stringify(offerDraft.data));
    const offerId = offerDraft.data.offer.id;
    assert.equal(offerDraft.data.offer.status, "draft");
    const issued = await call(env, `/api/admin/careers/offers/${offerId}/issue`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(issued.response.status, 200, JSON.stringify(issued.data));
    const responded = await call(env, `/api/admin/careers/offers/${offerId}/respond`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { response: "accepted" },
    });
    assert.equal(responded.response.status, 200, JSON.stringify(responded.data));
    assert.equal(responded.data.applicationStatus, "offer_accepted");
    const secondRespond = await call(env, `/api/admin/careers/offers/${offerId}/respond`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { response: "declined" },
    });
    assert.equal(secondRespond.response.status, 409);

    // Candidate sees the complete stage history and messages, still no internals.
    const finalStatus = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference, email: "candidate@example.test" },
    });
    assert.equal(finalStatus.data.status, "offer_accepted");
    assert.ok(finalStatus.data.messages.length >= 3);
    assert.equal(JSON.stringify(finalStatus.data).includes("Internal only note"), false);

    // Audit chain: every row links to the previous hash and recomputes.
    const rec = createRecruitmentStore(env.DB);
    const auditEvents = (await rec.listAudit(500, 0)).reverse();
    let prev = "genesis";
    for (const event of auditEvents) {
      assert.equal(event.prevHash, prev);
      prev = event.hash;
    }
    assert.ok(auditEvents.some((e) => e.action === "application_transition"));
    assert.ok(auditEvents.some((e) => e.action === "scorecard_submitted"));
    assert.ok(auditEvents.some((e) => e.action === "artifact_accessed"));

    // Export is audited.
    const exported = await call(env, "/api/admin/careers/export", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(exported.response.status, 200, JSON.stringify(exported.data));
    assert.equal(exported.data.applications.length, 1);
    const auditAfter = await rec.listAudit(20, 0);
    assert.equal(auditAfter[0].action, "sensitive_export");

    // Erasure removes the application, artifacts and stored object, keeps audit
    // and keeps the privacy request as compliance evidence, detached.
    const privacyBeforeErase = await call(env, "/api/admin/careers/privacy", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {
        applicationId,
        requesterEmail: "candidate@example.test",
        requestType: "deletion",
        note: "Requested erasure after the hiring outcome.",
      },
    });
    assert.equal(privacyBeforeErase.response.status, 201, JSON.stringify(privacyBeforeErase.data));
    const privacyId = privacyBeforeErase.data.request.id;
    const objectsBefore = FILES.objects.size;
    assert.equal(objectsBefore, 1);
    const erased = await call(env, `/api/admin/careers/applications/${applicationId}/erase`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(erased.response.status, 200, JSON.stringify(erased.data));
    assert.equal(erased.data.status, "erased");
    assert.equal(FILES.objects.size, 0);
    assert.equal(await rec.findApplicationById(applicationId), null);
    assert.equal((await rec.listApplicationArtifacts(applicationId)).length, 0);
    const auditFinal = await rec.listAudit(50, 0);
    assert.equal(auditFinal[0].action, "application_erased");
    assert.equal(JSON.stringify(auditFinal[0].payload).includes("candidate@example.test"), false);
    const integrity = await rec.verifyAudit();
    assert.equal(integrity.valid, true, JSON.stringify(integrity));
    assert.equal(integrity.legacyCount, 0);
    const privacyAfterErase = await rec.findPrivacyRequestById(privacyId);
    assert.ok(privacyAfterErase);
    assert.equal(privacyAfterErase.applicationId, null);
    const erasedStatus = await call(env, "/api/careers/status", {
      method: "POST",
      public: true,
      body: { reference, email: "candidate@example.test" },
    });
    assert.equal(erasedStatus.response.status, 404);
  });

  it("enforces staff-only and privacy-only endpoints for non-owners", async () => {
    const { env } = createEnv();
    const ownerCookie = await ownerLogin(env);
    const addEditor = await call(env, "/api/admin/careers/staff", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { email: "staff@example.test", role: "editor" },
    });
    const member = addEditor.data.staff.find((row) => row.email === "staff@example.test");
    const invite = await call(env, `/api/admin/careers/staff/${member.id}/invite`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    const token = invite.data.link.split("#reviewer=")[1];
    const exchange = await call(env, "/api/admin/careers/reviewer/exchange", {
      method: "POST",
      admin: true,
      headers: { "content-type": "application/json" },
      body: { token },
    });
    const editorCookie = (exchange.response.headers.get("set-cookie") ?? "").split(";")[0];

    for (const [method, path, body] of [
      ["GET", "/api/admin/careers/audit", undefined],
      ["POST", "/api/admin/careers/export", {}],
      ["GET", "/api/admin/careers/privacy", undefined],
      ["POST", "/api/admin/careers/privacy", { requesterEmail: "a@example.test", requestType: "access" }],
      ["GET", "/api/admin/careers/staff", undefined],
    ]) {
      const result = await call(env, path, {
        method,
        cookie: editorCookie,
        admin: method !== "GET",
        body,
      });
      assert.equal(result.response.status, 403, `${method} ${path}`);
    }

    // Owner can record and resolve a privacy request.
    const created = await call(env, "/api/admin/careers/privacy", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { requesterEmail: "candidate@example.test", requestType: "deletion", note: "Asked by email." },
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const updated = await call(env, `/api/admin/careers/privacy/${created.data.request.id}`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: { status: "completed", resolutionNote: "Erased after identity check." },
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.request.status, "completed");

    // Overview returns real counts.
    const overview = await call(env, "/api/admin/careers/overview", { cookie: ownerCookie });
    assert.equal(overview.response.status, 200);
    assert.equal(overview.data.vacancies.active, 0);
    assert.equal(overview.data.vacancies.draft, 6);
    assert.equal(overview.data.applications.total, 0);
  });

  it("serves the recruitment dashboard shell with strict CSP and no inline data", async () => {
    const response = await worker.fetch(makeRequest("/admin/recruitment"), {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-security-policy"), RECRUITMENT_PAGE_CSP);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    const html = await response.text();
    assert.equal(html, RECRUITMENT_PAGE_HTML);
    assert.equal(/<script(?![^>]*src=)/.test(html), false);
    assert.equal(RECRUITMENT_PAGE_CSP.includes("unsafe-inline"), false);
    assert.equal(RECRUITMENT_PAGE_JS.includes("innerHTML"), false);
    const js = await worker.fetch(makeRequest("/admin/assets/recruitment.js"), {});
    assert.equal(js.status, 200);
    const css = await worker.fetch(makeRequest("/admin/assets/recruitment.css"), {});
    assert.equal(css.status, 200);
  });

  it("serializes concurrent audit appends and detects tampering", async () => {
    const { env, DB } = createEnv();
    // Force the schema first so the audit table exists on a clean database.
    const ownerCookie = await ownerLogin(env);
    assert.ok(ownerCookie);
    const rec = createRecruitmentStore(DB);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        rec.appendAudit({
          actorEmail: "owner@example.test",
          actorRole: "owner",
          action: "concurrent_event",
          entityType: "test",
          entityId: String(index),
          payload: { index },
          createdAt: new Date().toISOString(),
        }),
      ),
    );
    assert.equal(new Set(results.map((row) => row.seq)).size, 12);
    const integrity = await rec.verifyAudit();
    assert.equal(integrity.valid, true, JSON.stringify(integrity));
    assert.equal(integrity.count, results.length);
    assert.equal(integrity.legacyCount, 0);

    // Changing one stored payload breaks verification at that row.
    await DB.prepare("UPDATE rec_audit_event SET payload = ? WHERE seq = 5")
      .bind(JSON.stringify({ index: 999 }))
      .run();
    const tampered = await rec.verifyAudit();
    assert.equal(tampered.valid, false);
    assert.equal(tampered.reason, "hash_mismatch");
    assert.equal(tampered.brokenAtSeq, 5);
  });

  it("keeps an application intact and retryable when the database erase step fails", async () => {
    const { env, DB, FILES } = createEnv();
    const ownerCookie = await ownerLogin(env);
    await publishVacancy(env, ownerCookie);
    const form = new FormData();
    form.set("payload", JSON.stringify(validApplication({ email: "erase@example.test", fullName: "Erase Candidate" })));
    form.set("files", new Blob([new TextEncoder().encode("# Notes\nErase me")], { type: "text/markdown" }), "NOTES.md");
    const created = await call(env, "/api/careers/applications", { method: "POST", public: true, body: form });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const listed = await call(env, "/api/admin/careers/applications?q=Erase", { cookie: ownerCookie });
    assert.equal(listed.response.status, 200, JSON.stringify(listed.data));
    const applicationId = listed.data.applications[0].id;
    const rec = createRecruitmentStore(DB);
    const privacy = await call(env, "/api/admin/careers/privacy", {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {
        applicationId,
        requesterEmail: "erase@example.test",
        requestType: "deletion",
        note: "Erase request.",
      },
    });
    assert.equal(privacy.response.status, 201, JSON.stringify(privacy.data));

    DB.raw
      .prepare("CREATE TRIGGER fail_erase BEFORE DELETE ON rec_application BEGIN SELECT RAISE(ABORT, 'erase blocked'); END")
      .run();
    const failed = await call(env, `/api/admin/careers/applications/${applicationId}/erase`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(failed.response.status, 503, JSON.stringify(failed.data));
    assert.equal(failed.data.error, "erasure_incomplete");
    assert.equal(failed.data.stage, "database");
    assert.ok(await rec.findApplicationById(applicationId));
    assert.equal((await rec.listApplicationArtifacts(applicationId)).length, 1);
    assert.equal((await rec.findPrivacyRequestById(privacy.data.request.id)).applicationId, applicationId);

    DB.raw.prepare("DROP TRIGGER fail_erase").run();
    const retried = await call(env, `/api/admin/careers/applications/${applicationId}/erase`, {
      method: "POST",
      cookie: ownerCookie,
      admin: true,
      body: {},
    });
    assert.equal(retried.response.status, 200, JSON.stringify(retried.data));
    assert.equal(FILES.objects.size, 0);
    assert.equal(await rec.findApplicationById(applicationId), null);
    const privacyAfter = await rec.findPrivacyRequestById(privacy.data.request.id);
    assert.ok(privacyAfter);
    assert.equal(privacyAfter.applicationId, null);
    const integrity = await rec.verifyAudit();
    assert.equal(integrity.valid, true, JSON.stringify(integrity));
  });
});

describe("seed data integrity", () => {
  it("contains all six roles with substantive content and no invented facts", () => {
    assert.equal(SEED_VACANCIES.length, 6);
    const slugs = new Set(SEED_VACANCIES.map((v) => v.slug));
    assert.equal(slugs.size, 6);
    for (const vacancy of SEED_VACANCIES) {
      assert.equal(vacancy.status, "draft");
      assert.equal(vacancy.employment_type, null);
      assert.equal(vacancy.location, null);
      assert.equal(vacancy.work_model, null);
      assert.equal(vacancy.compensation_confirmed, 0);
      assert.equal(vacancy.compensation_amount, 50000);
      assert.ok(vacancy.responsibilities.length >= 7);
      assert.ok(vacancy.required_skills.length >= 4);
      assert.ok(vacancy.evidence_expectations.length >= 4);
      assert.ok(vacancy.qualification_criteria.length >= 3);
      assert.ok(vacancy.assessment_expectations.length > 40);
    }
  });
});
