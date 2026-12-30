import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { syncMirror } from "../scripts/export-submissions.mjs";

const BASE = "https://intake.example.test";
const TOKEN = "t".repeat(40);
const FILE_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
const FILE_DIGEST = createHash("sha256").update(FILE_BYTES).digest("hex");
const ID_0 = "10000000-0000-4000-8000-000000000000";
const ID_1 = "10000000-0000-4000-8000-000000000001";
const ID_2 = "10000000-0000-4000-8000-000000000002";
const FILE_ID_1 = "20000000-0000-4000-8000-000000000001";

const rows = [
  {
    id: ID_0,
    kind: "participant",
    name: "Ada Lovelace",
    email: "ada@example.test",
    project: "Analytical Engine",
    message: "A project description that is long enough.",
    created_at: "2026-11-29T12:00:00.000Z",
    source_origin: "https://ovanite.vercel.app",
  },
  {
    id: ID_1,
    kind: "contact",
    name: "Grace Hopper",
    email: "grace@example.test",
    message: "A message that is long enough.",
    created_at: "2026-11-29T11:00:00.000Z",
    source_origin: null,
  },
  {
    id: ID_2,
    kind: "waitlist",
    name: "Katherine Johnson",
    email: "katherine@example.test",
    created_at: "2026-11-29T10:00:00.000Z",
    source_origin: null,
  },
];

function createOperatorServer() {
  const calls = [];
  async function fetcher(input, init = {}) {
    const url = new URL(String(input));
    calls.push({ url, headers: init.headers ?? {} });
    if (url.pathname === "/api/intake") {
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({
        ok: true,
        count: rows.length,
        offset,
        rows: rows.slice(offset, offset + limit),
      });
    }
    if (url.pathname === "/api/files") {
      const submission = url.searchParams.get("submission");
      return Response.json({
        ok: true,
        count: submission === ID_0 ? 1 : 0,
        files:
          submission === ID_0
            ? [
                {
                  id: FILE_ID_1,
                  name: "release.zip",
                  size: FILE_BYTES.length,
                  contentType: "application/zip",
                  createdAt: "2026-11-29T12:00:00.000Z",
                  objectKey: "intake/2026/11/key.zip",
                  digest: FILE_DIGEST,
                },
              ]
            : [],
      });
    }
    if (url.pathname === `/api/files/${FILE_ID_1}`) {
      return new Response(FILE_BYTES, { status: 200 });
    }
    return new Response("unexpected", { status: 404 });
  }
  return { calls, fetcher };
}

function createMirror() {
  const stored = [];
  return {
    stored,
    async store(payload) {
      stored.push(payload);
      const bytes = payload.objects.reduce((total, object) => total + object.bytes.length, 0);
      return { uploaded: payload.objects.length, bytes, skipped: [] };
    },
  };
}

describe("syncMirror", () => {
  it("walks every page and copies records, rows and bytes idempotently", async () => {
    const server = createOperatorServer();
    const mirror = createMirror();
    const lines = [];

    const result = await syncMirror({
      origin: BASE,
      token: TOKEN,
      mirror,
      fetcher: server.fetcher,
      pageSize: 2,
      log: (line) => lines.push(line),
    });

    assert.deepEqual(
      server.calls.map((call) => call.url.searchParams.get("offset")).filter(Boolean),
      ["0", "2"],
    );
    assert.equal(result.records, 3);
    assert.equal(result.files, 1);
    assert.equal(result.objects, 1);
    assert.equal(result.bytes, FILE_BYTES.length);
    assert.deepEqual(result.skipped, []);

    assert.equal(mirror.stored.length, 3);
    const withFile = mirror.stored.find((payload) => payload.record.id === ID_0);
    assert.equal(withFile.objects.length, 1);
    assert.equal(withFile.objects[0].key, "intake/2026/11/key.zip");
    assert.deepEqual(withFile.objects[0].bytes, FILE_BYTES);
    assert.equal(withFile.files[0].digest, FILE_DIGEST);
    assert.equal(withFile.files[0].objectKey, "intake/2026/11/key.zip");

    // The address digest and request id are not part of the operator projection,
    // so the copy never invents them.
    assert.equal(withFile.record.dedupeHash, null);
    assert.equal("ipHash" in withFile.record, false);

    const recordCall = server.calls.find((call) => call.url.pathname === "/api/intake");
    assert.equal(recordCall.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(lines.length, 3);
  });

  it("refuses to run without a mirror or a usable token", async () => {
    await assert.rejects(
      () => syncMirror({ origin: BASE, token: TOKEN, fetcher: createOperatorServer().fetcher }),
      /mirror/i,
    );
    await assert.rejects(
      () => syncMirror({ origin: BASE, token: "short", mirror: createMirror() }),
      /at least 32/,
    );
  });

  it("stops the whole sync when a record cannot be read, instead of reporting success", async () => {
    const fetcher = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/intake") {
        return Response.json({ ok: true, rows: [rows[0]] });
      }
      return new Response("denied", { status: 401 });
    };
    await assert.rejects(
      () =>
        syncMirror({
          origin: BASE,
          token: TOKEN,
          mirror: createMirror(),
          fetcher,
          pageSize: 10,
        }),
      /401/,
    );
  });
});
