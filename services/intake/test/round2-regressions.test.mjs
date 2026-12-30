import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { syncMirror } from "../scripts/export-submissions.mjs";
import { parseBoundedFormData } from "../scripts/../src/body.js";
import { handleSubmission } from "../src/core.js";
import { handleRecruitmentAdmin } from "../src/recruitment-admin.js";
import { ADJUDICATION_OUTCOMES, ADJUDICATION_PERMITTING_OUTCOMES, GATE_TRANSITIONS } from "../src/recruitment-data.js";
import { summarizeRun } from "../src/scoring.js";

describe("Round-2 intake security regressions", () => {
  it("emits open_critical_gate flag when a critical gate stays open", () => {
    const summary = summarizeRun({
      scorecards: [],
      gates: [{ id: "g1", code: "secret_exposure", status: "open" }],
      rubric: null,
    });
    assert.equal(summary.requiresAdjudication, true);
    assert.ok(summary.flags.some((f) => f.code === "open_critical_gate" && f.gate === "secret_exposure"));
  });

  it("defines strict GATE_TRANSITIONS and canonical permitting adjudication outcomes", () => {
    assert.ok(!GATE_TRANSITIONS.confirmed.includes("open"));
    assert.deepEqual([...ADJUDICATION_OUTCOMES], [
      "reviewed",
      "progress",
      "progress_with_conditions",
      "hold",
      "decline",
    ]);
    assert.equal(ADJUDICATION_PERMITTING_OUTCOMES.has("decline"), false);
    assert.equal(ADJUDICATION_PERMITTING_OUTCOMES.has("hold"), false);
    assert.equal(ADJUDICATION_PERMITTING_OUTCOMES.has("reviewed"), false);
    assert.equal(ADJUDICATION_PERMITTING_OUTCOMES.has("progress"), true);
    assert.equal(ADJUDICATION_PERMITTING_OUTCOMES.has("progress_with_conditions"), true);
  });

  it("rejects excessive multipart boundary occurrences before calling formData()", async () => {
    const boundary = "----ovanite-boundary";
    const part = `--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\nx\r\n`;
    const body = `${part.repeat(25)}--${boundary}--\r\n`;
    const bytes = new TextEncoder().encode(body);
    const parsed = await parseBoundedFormData(bytes, `multipart/form-data; boundary=${boundary}`);
    assert.equal(parsed, null);
  });

  it("omits existing reference on concurrent DUPLICATE race in handleSubmission", async () => {
    const existingId = "99999999-0000-4000-8000-000000000001";
    const store = {
      async findByDedupe() {
        // First lookup sees nothing; post-race lookup sees the winner.
        store.lookups = (store.lookups ?? 0) + 1;
        return store.lookups === 1 ? null : existingId;
      },
      async insert() {
        const error = new Error("duplicate");
        error.code = "DUPLICATE";
        throw error;
      },
      async takeRateToken() {
        return 1;
      },
    };
    const response = await handleSubmission(
      new Request("https://intake.example.test/api/intake", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://ovanite.vercel.app",
          "cf-connecting-ip": "203.0.113.10",
        },
        body: JSON.stringify({
          kind: "contact",
          name: "Race Tester",
          email: "race@example.test",
          message: "Testing concurrent duplicate submission race.",
        }),
      }),
      {
        store,
        allowedOrigins: ["https://ovanite.vercel.app"],
        rateSalt: "test-salt",
        now: Date.parse("2026-12-30T10:00:00.000Z"),
        requestId: "req-race-1",
      },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "duplicate");
    assert.equal("reference" in body, false);
  });

  it("rejects mismatched SHA-256 digest when syncing mirror attachments", async () => {
    const id = "10000000-0000-4000-8000-000000000099";
    const fileId = "20000000-0000-4000-8000-000000000099";
    const badBytes = new Uint8Array([1, 2, 3, 4]);
    const expectedDigest = createHash("sha256").update(new Uint8Array([5, 6, 7, 8])).digest("hex");
    const fetcher = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/intake") {
        return Response.json({
          ok: true,
          rows: [{ id, kind: "contact", name: "Test", email: "t@example.test", message: "hello world test" }],
        });
      }
      if (url.pathname === "/api/files") {
        return Response.json({
          ok: true,
          files: [{
            id: fileId,
            name: "doc.pdf",
            size: badBytes.length,
            contentType: "application/pdf",
            objectKey: "intake/2026/12/key.pdf",
            digest: expectedDigest,
          }],
        });
      }
      return new Response(badBytes, { status: 200 });
    };
    await assert.rejects(
      () => syncMirror({
        origin: "https://intake.example.test",
        token: "t".repeat(40),
        mirror: { async store() { return { uploaded: 0, bytes: 0, skipped: [] }; } },
        fetcher,
        pageSize: 10,
      }),
      /failed SHA-256 verification/i,
    );
  });

  it("revokes session and fails closed if reviewer is suspended mid-exchange", async () => {
    const deleted = [];
    let staffReads = 0;
    const rawToken = "invite-token-value-with-enough-length-123456";
    const store = {
      async takeRateToken() { return 1; },
      async createAdminSession(hash) { store.created = hash; },
      async deleteAdminSession(hash) { deleted.push(hash); },
    };
    const rec = {
      async findStaffTokenByHash() { return { id: "tok-1", staffId: "staff-1", usedAt: null, expiresAt: Date.now() + 60_000 }; },
      async findStaffById() {
        staffReads += 1;
        // Read 1 (pre-claim): active. Read 2 (post-claim): active. Read 3 (post-session): suspended.
        return {
          id: "staff-1",
          email: "rev@example.test",
          role: "editor",
          status: staffReads >= 3 ? "suspended" : "active",
        };
      },
      async markStaffTokenUsed() { return true; },
      async appendAudit() {},
    };
    const req = new Request("https://intake.example.test/api/admin/careers/reviewer/exchange", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://intake.example.test",
        "x-ovanite-admin": "1",
      },
      body: JSON.stringify({ token: rawToken }),
    });
    const res = await handleRecruitmentAdmin(
      req,
      { store, rec, adminAuth: { ownerEmail: "owner@example.test" }, now: Date.now() },
      new URL(req.url),
    );
    assert.equal(res.status, 401);
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0], store.created);
  });

  it("returns 409 when updating a gate on a cancelled assessment run", async () => {
    const runId = "30000000-0000-4000-8000-000000000001";
    const gateId = "40000000-0000-4000-8000-000000000001";
    const sessionToken = "s".repeat(32);
    const store = {
      async findAdminSession() {
        return { email: "owner@example.test", role: "owner", expiresAt: Date.now() + 60_000 };
      },
    };
    const rec = {
      async findGateById() { return { id: gateId, runId, status: "open", code: "secret_exposure" }; },
      async findRunById() { return { id: runId, status: "cancelled" }; },
      async updateGate() { throw new Error("must not update gate on cancelled run"); },
    };
    const req = new Request(`https://intake.example.test/api/admin/careers/gates/${gateId}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://intake.example.test",
        "x-ovanite-admin": "1",
        cookie: `__Host-ovanite_admin=${sessionToken}`,
      },
      body: JSON.stringify({ status: "waived", note: "test" }),
    });
    const res = await handleRecruitmentAdmin(
      req,
      { store, rec, adminAuth: { ownerEmail: "owner@example.test" }, now: Date.now() },
      new URL(req.url),
    );
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "run_cancelled");
  });

  it("returns 409 when vacancy status update hits an expectedStatus conflict", async () => {
    const vacancyId = "50000000-0000-4000-8000-000000000001";
    const sessionToken = "s".repeat(32);
    let passedExpected = null;
    const store = {
      async findAdminSession() {
        return { email: "owner@example.test", role: "owner", expiresAt: Date.now() + 60_000 };
      },
    };
    const rec = {
      async findVacancyById() { return { id: vacancyId, status: "pending_approval", slug: "eng", title: "Engineer", department: "Core" }; },
      async updateVacancyStatus(_id, _status, _publishedAt, _actorEmail, _now, options) {
        passedExpected = options?.expectedStatus;
        return false;
      },
    };
    const req = new Request(`https://intake.example.test/api/admin/careers/vacancies/${vacancyId}/transition`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://intake.example.test",
        "x-ovanite-admin": "1",
        cookie: `__Host-ovanite_admin=${sessionToken}`,
      },
      body: JSON.stringify({ action: "approve" }),
    });
    const res = await handleRecruitmentAdmin(
      req,
      { store, rec, adminAuth: { ownerEmail: "owner@example.test" }, now: Date.now() },
      new URL(req.url),
    );
    assert.equal(passedExpected, "pending_approval");
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "conflict");
  });

  it("returns 409 run_status_conflict when insertScorecard returns false or updateRun returns null", async () => {
    const runId = "60000000-0000-4000-8000-000000000001";
    const rubricId = "70000000-0000-4000-8000-000000000001";
    const sessionToken = "s".repeat(32);
    const store = {
      async findAdminSession() {
        return { email: "owner@example.test", role: "owner", expiresAt: Date.now() + 60_000 };
      },
    };
    const baseRec = {
      async findAssignment() { return { assignmentRole: "reviewer" }; },
      async findRubricById() {
        return {
          id: rubricId,
          criteria: [{ key: "clarity", label: "Clarity", weight: 100 }],
        };
      },
      async listScorecards() { return []; },
      async appendAudit() {},
    };
    const makeReq = () =>
      new Request(`https://intake.example.test/api/admin/careers/runs/${runId}/scorecards`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://intake.example.test",
          "x-ovanite-admin": "1",
          cookie: `__Host-ovanite_admin=${sessionToken}`,
        },
        body: JSON.stringify({
          ratings: { clarity: 4 },
          evidence: { clarity: "Clear design and tests." },
        }),
      });

    // Case 1: run cancelled before insertScorecard executes (SQL guard returns false).
    const req1 = makeReq();
    const res1 = await handleRecruitmentAdmin(
      req1,
      {
        store,
        rec: {
          ...baseRec,
          async findRunById() { return { id: runId, rubricVersionId: rubricId, status: "submitted" }; },
          async insertScorecard() { return false; },
          async updateRun() { throw new Error("must not call updateRun when insertScorecard returns false"); },
        },
        adminAuth: { ownerEmail: "owner@example.test" },
        now: Date.now(),
      },
      new URL(req1.url),
    );
    assert.equal(res1.status, 409);
    assert.equal((await res1.json()).error, "run_status_conflict");

    // Case 2: updateRun returns null (D1 contract on 0 changed rows) and run is now cancelled.
    let runReads = 0;
    const req2 = makeReq();
    const res2 = await handleRecruitmentAdmin(
      req2,
      {
        store,
        rec: {
          ...baseRec,
          async findRunById() {
            runReads += 1;
            return {
              id: runId,
              rubricVersionId: rubricId,
              status: runReads === 1 ? "submitted" : "cancelled",
            };
          },
          async insertScorecard() { return true; },
          async updateRun() { return null; },
        },
        adminAuth: { ownerEmail: "owner@example.test" },
        now: Date.now(),
      },
      new URL(req2.url),
    );
    assert.equal(res2.status, 409);
    assert.equal((await res2.json()).error, "run_status_conflict");
  });
});
