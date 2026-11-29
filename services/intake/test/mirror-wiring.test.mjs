import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDeleteSubmission,
  handleFileDownload,
  handleStatus,
  handleSubmission,
} from "../src/core.js";

const ALLOWED = ["https://ovanite.vercel.app"];
const TOKEN = "t".repeat(40);
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

function createStore() {
  const rows = new Map();
  const files = new Map();
  const dedupe = new Map();
  const counters = new Map();

  return {
    rows,
    files,
    async findByDedupe(kind, hash) {
      return dedupe.get(`${kind}:${hash}`) ?? null;
    },
    async insert(record) {
      dedupe.set(`${record.kind}:${record.dedupeHash}`, record.id);
      rows.set(record.id, record);
    },
    async insertFiles(fileRows) {
      for (const row of fileRows) files.set(row.id, row);
    },
    async insertWithFiles(record, fileRows) {
      await this.insert(record);
      await this.insertFiles(fileRows);
    },
    async listFiles(submissionId) {
      return [...files.values()].filter((row) => row.submissionId === submissionId);
    },
    async findFile(fileId) {
      return files.get(fileId) ?? null;
    },
    async takeRateToken(bucket) {
      const next = (counters.get(bucket) ?? 0) + 1;
      counters.set(bucket, next);
      return next;
    },
    async list(limit, offset = 0) {
      return [...rows.values()].slice(offset, offset + limit);
    },
    async count() {
      return rows.size;
    },
    async countFiles() {
      return files.size;
    },
    async deleteSubmission(id) {
      const existed = rows.delete(id);
      for (const [fileId, row] of files) {
        if (row.submissionId === id) files.delete(fileId);
      }
      return existed;
    },
    async ping() {
      return true;
    },
  };
}

function createBucket({ loseObjects = false } = {}) {
  const objects = new Map();
  return {
    objects,
    async put(key, bytes) {
      if (loseObjects) return;
      objects.set(key, bytes);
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

function createMirror({ failStore = false, failRemove = false, remote = new Map() } = {}) {
  const stored = [];
  const removed = [];
  return {
    stored,
    removed,
    async store(payload) {
      if (failStore) {
        throw Object.assign(new Error("supabase responded 503"), { status: 503 });
      }
      stored.push(payload);
      return { uploaded: payload.objects.length, bytes: 0, skipped: [] };
    },
    async remove(id, keys = []) {
      if (failRemove) throw new Error("supabase responded 503");
      removed.push({ id, keys });
    },
    async getObject(key) {
      return remote.has(key) ? { body: remote.get(key) } : null;
    },
    async status() {
      return {
        reachable: true,
        records: 1,
        files: 1,
        objects: 1,
        bytes: 2048,
        quotaBytes: 4096,
      };
    },
    async ping() {
      return true;
    },
  };
}

function multipart(payload, files = []) {
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  for (const file of files) form.append("files", file);
  return new Request("https://intake.example.test/api/intake", {
    method: "POST",
    headers: { origin: ALLOWED[0], "cf-connecting-ip": "203.0.113.9" },
    body: form,
  });
}

const participant = {
  kind: "participant",
  name: "Grace Hopper",
  email: "grace@example.test",
  project: "Compiler",
  message: "A working compiler with measured results.",
};

function submissionDeps(store, bucket, overrides = {}) {
  return {
    store,
    attachments: bucket,
    now: NOW,
    rateSalt: "test-salt",
    allowedOrigins: ALLOWED,
    requestId: "req-mirror",
    ...overrides,
  };
}

function operatorDeps(store, bucket, overrides = {}) {
  return {
    store,
    attachments: bucket,
    token: TOKEN,
    rateSalt: "test-salt",
    now: NOW,
    requestId: "req-operator",
    ...overrides,
  };
}

function authorized(url, init = {}) {
  return new Request(url, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) },
  });
}

async function settle(tasks) {
  for (const task of tasks) await task;
}

describe("Supabase mirror wiring", () => {
  it("mirrors a stored submission in the background, with its bytes", async () => {
    const store = createStore();
    const bucket = createBucket();
    const mirror = createMirror();
    const tasks = [];

    const response = await handleSubmission(
      multipart(participant, [new File([ZIP], "release.zip")]),
      submissionDeps(store, bucket, {
        mirror,
        waitUntil: (task) => tasks.push(task),
      }),
    );

    // The visitor is answered from D1 alone; the copy is handed to the runtime
    // to finish after the response instead of blocking it.
    assert.equal(response.status, 201);
    assert.equal(tasks.length, 1);

    await settle(tasks);
    assert.equal(mirror.stored.length, 1);
    const [{ record, files, objects }] = mirror.stored;
    assert.equal(record.email, "grace@example.test");
    assert.equal(files.length, 1);
    assert.equal(objects.length, 1);
    assert.equal(objects[0].key, files[0].objectKey);
    assert.deepEqual(objects[0].bytes, ZIP);
    assert.equal(objects[0].contentType, "application/zip");
  });

  it("still returns 201 when the mirror is paused", async () => {
    const store = createStore();
    const bucket = createBucket();
    const mirror = createMirror({ failStore: true });
    const errors = [];
    const originalError = console.error;
    console.error = (line) => errors.push(String(line));
    try {
      const response = await handleSubmission(
        multipart(participant),
        submissionDeps(store, bucket, { mirror }),
      );
      assert.equal(response.status, 201);
    } finally {
      console.error = originalError;
    }
    assert.equal(store.rows.size, 1);
    assert.equal(errors.some((line) => line.includes("intake_mirror_failed")), true);
  });

  it("erases the off-host copy before the local record", async () => {
    const store = createStore();
    const bucket = createBucket();
    const mirror = createMirror();
    await handleSubmission(
      multipart(participant, [new File([ZIP], "release.zip")]),
      submissionDeps(store, bucket),
    );
    const reference = [...store.rows.keys()][0];
    const [fileRow] = await store.listFiles(reference);

    const response = await handleDeleteSubmission(
      authorized(`https://intake.example.test/api/intake/${reference}`, {
        method: "DELETE",
      }),
      operatorDeps(store, bucket, { mirror }),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(mirror.removed, [{ id: reference, keys: [fileRow.objectKey] }]);
    assert.equal(store.rows.size, 0);
    assert.equal(bucket.objects.size, 0);
  });

  it("refuses to report a completed erasure when the off-host copy failed", async () => {
    const store = createStore();
    const bucket = createBucket();
    const mirror = createMirror({ failRemove: true });
    await handleSubmission(
      multipart(participant, [new File([ZIP], "release.zip")]),
      submissionDeps(store, bucket),
    );
    const reference = [...store.rows.keys()][0];

    const response = await handleDeleteSubmission(
      authorized(`https://intake.example.test/api/intake/${reference}`, {
        method: "DELETE",
      }),
      operatorDeps(store, bucket, { mirror }),
    );

    assert.equal(response.status, 500);
    assert.equal(store.rows.size, 1);
    assert.equal(bucket.objects.size, 1);
  });

  it("serves bytes from the off-host copy when the local object is gone", async () => {
    const store = createStore();
    const bucket = createBucket({ loseObjects: true });
    await handleSubmission(
      multipart(participant, [new File([ZIP], "release.zip")]),
      submissionDeps(store, bucket),
    );
    const reference = [...store.rows.keys()][0];
    const [fileRow] = await store.listFiles(reference);
    const remote = new Map([[fileRow.objectKey, ZIP]]);

    const response = await handleFileDownload(
      authorized(`https://intake.example.test/api/files/${fileRow.id}`),
      operatorDeps(store, bucket, { mirror: createMirror({ remote }) }),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), ZIP);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  it("reports 404 only when neither copy has the object", async () => {
    const store = createStore();
    const bucket = createBucket({ loseObjects: true });
    await handleSubmission(
      multipart(participant, [new File([ZIP], "release.zip")]),
      submissionDeps(store, bucket),
    );
    const reference = [...store.rows.keys()][0];
    const [fileRow] = await store.listFiles(reference);

    const response = await handleFileDownload(
      authorized(`https://intake.example.test/api/files/${fileRow.id}`),
      operatorDeps(store, bucket, { mirror: createMirror() }),
    );

    assert.equal(response.status, 404);
  });

  it("reports counts and the mirror backlog without personal data", async () => {
    const store = createStore();
    const bucket = createBucket();
    for (let index = 0; index < 3; index += 1) {
      await handleSubmission(
        multipart({ ...participant, email: `person${index}@example.test` }),
        submissionDeps(store, bucket),
      );
    }

    const response = await handleStatus(
      authorized("https://intake.example.test/api/status"),
      operatorDeps(store, bucket, { mirror: createMirror() }),
    );

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.store, "d1");
    assert.equal(body.submissions, 3);
    assert.equal(body.attachments, 0);
    assert.equal(body.mirror.reachable, true);
    assert.equal(body.mirror.pending, 2);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes("person0@example.test"), false);
    assert.equal(serialized.includes("Grace Hopper"), false);
  });

  it("requires the operator token for status", async () => {
    const store = createStore();
    const bucket = createBucket();
    const response = await handleStatus(
      new Request("https://intake.example.test/api/status"),
      { ...operatorDeps(store, bucket), store },
    );
    assert.equal(response.status, 401);
  });

  it("reports an unreachable mirror without failing the status call", async () => {
    const store = createStore();
    const mirror = {
      async status() {
        throw new Error("paused");
      },
      async ping() {
        return true;
      },
    };
    const response = await handleStatus(
      authorized("https://intake.example.test/api/status"),
      operatorDeps(store, createBucket(), { mirror }),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.mirror.configured, true);
    assert.equal(body.mirror.reachable, false);
    assert.equal(body.mirror.pending, null);
  });
});
