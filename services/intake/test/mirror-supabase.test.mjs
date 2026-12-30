import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_QUOTA_BYTES,
  SupabaseError,
  createSupabaseClient,
  createSupabaseMirror,
  mirrorFromEnv,
  toFileRow,
  toRecordRow,
} from "../src/mirror-supabase.js";

const PROJECT_URL = "https://exampleproject.supabase.co";
const KEY = "service-role-key-that-is-long-enough";
const NOW = "2026-11-29T12:00:00.000Z";

const record = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "participant",
  name: "Ada Lovelace",
  email: "ada@example.test",
  message: "A project description that is long enough.",
  project: "Analytical Engine",
  dedupeHash: "abc",
  createdAt: NOW,
  sourceOrigin: "https://ovanite.vercel.app",
  ipHash: "should-not-be-mirrored",
  requestId: "req-1",
};

const fileRow = {
  id: "22222222-2222-4222-8222-222222222222",
  submissionId: record.id,
  objectKey: "intake/2026/11/key.zip",
  name: "project.zip",
  size: 8,
  contentType: "application/zip",
  digest: "def",
  createdAt: NOW,
};

function createFakeSupabase({ usageBytes = 0, records = 0, files = 0 } = {}) {
  const calls = [];
  const rows = [];
  const fileRows = [];
  const objects = new Map();
  const state = { failStatus: null, usageBytes, records, files };

  async function fetcher(input, init = {}) {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    calls.push({ url, method, headers: init.headers ?? {}, body: init.body });

    if (state.failStatus) {
      return new Response("provider detail that must never surface", {
        status: state.failStatus,
      });
    }

    if (url.pathname === "/rest/v1/rpc/intake_usage") {
      return Response.json({ objects: objects.size, bytes: state.usageBytes });
    }
    if (url.pathname === "/rest/v1/intake" && method === "POST") {
      rows.push(...JSON.parse(init.body));
      return new Response(null, { status: 201 });
    }
    if (url.pathname === "/rest/v1/intake_file" && method === "POST") {
      fileRows.push(...JSON.parse(init.body));
      return new Response(null, { status: 201 });
    }
    if (url.pathname === "/rest/v1/intake" && method === "HEAD") {
      return new Response(null, {
        status: 206,
        headers: { "content-range": `0-0/${state.records}` },
      });
    }
    if (url.pathname === "/rest/v1/intake_file" && method === "HEAD") {
      return new Response(null, {
        status: 206,
        headers: { "content-range": `0-0/${state.files}` },
      });
    }
    if (url.pathname === "/rest/v1/intake" && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/rest/v1/intake" && method === "GET") {
      return Response.json(rows.slice(0, 1));
    }

    if (url.pathname.startsWith("/storage/v1/object/")) {
      const key = url.pathname
        .replace("/storage/v1/object/intake-attachments/", "")
        .split("/")
        .map(decodeURIComponent)
        .join("/");
      if (method === "POST") {
        objects.set(key, {
          bytes: init.body,
          contentType: init.headers?.["content-type"],
        });
        return new Response(null, { status: 200 });
      }
      if (method === "GET") {
        return objects.has(key)
          ? new Response(objects.get(key).bytes, { status: 200 })
          : new Response("missing", { status: 404 });
      }
      if (method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
    }

    return new Response("unexpected", { status: 400 });
  }

  return { calls, rows, fileRows, objects, state, fetcher };
}

describe("toRecordRow", () => {
  it("maps the record to snake_case and never copies the address digest", () => {
    const row = toRecordRow(record);
    assert.equal(row.dedupe_hash, "abc");
    assert.equal(row.source_origin, "https://ovanite.vercel.app");
    assert.equal(row.created_at, NOW);
    assert.equal("ip_hash" in row, false);
    assert.equal("ipHash" in row, false);
    assert.equal(JSON.stringify(row).includes("should-not-be-mirrored"), false);
  });

  it("maps an attachment row", () => {
    const row = toFileRow(fileRow);
    assert.equal(row.submission_id, record.id);
    assert.equal(row.object_key, "intake/2026/11/key.zip");
    assert.equal(row.content_type, "application/zip");
  });
});

describe("createSupabaseClient", () => {
  it("refuses a non-https or malformed URL and a short key", () => {
    assert.throws(() => createSupabaseClient({ url: "http://x.test", serviceKey: KEY }), SupabaseError);
    assert.throws(() => createSupabaseClient({ url: "not a url", serviceKey: KEY }), SupabaseError);
    assert.throws(() => createSupabaseClient({ url: PROJECT_URL, serviceKey: "short" }), SupabaseError);
  });

  it("authenticates with apikey and a bearer token, never a query parameter", async () => {
    const fake = createFakeSupabase();
    const client = createSupabaseClient({
      url: `${PROJECT_URL}/`,
      serviceKey: KEY,
      fetcher: fake.fetcher,
    });
    await client.upsertRecords([toRecordRow(record)]);
    const call = fake.calls.at(-1);
    assert.equal(call.url.origin, PROJECT_URL);
    assert.equal(call.url.pathname, "/rest/v1/intake");
    assert.equal(call.url.searchParams.get("on_conflict"), "id");
    assert.equal(call.url.searchParams.has("apikey"), false);
    assert.equal(call.headers.apikey, KEY);
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers.prefer, "resolution=merge-duplicates,return=minimal");
    assert.equal(fake.rows.length, 1);
    assert.equal(fake.rows[0].email, "ada@example.test");
  });

  it("reports a status code without leaking the provider body", async () => {
    const fake = createFakeSupabase();
    fake.state.failStatus = 500;
    const client = createSupabaseClient({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    await assert.rejects(
      () => client.upsertRecords([toRecordRow(record)]),
      (error) => {
        assert.ok(error instanceof SupabaseError);
        assert.equal(error.status, 500);
        assert.equal(error.message.includes("provider detail"), false);
        return true;
      },
    );
  });

  it("uploads objects to the bucket with upsert and a private cache header", async () => {
    const fake = createFakeSupabase();
    const client = createSupabaseClient({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    await client.uploadObject("intake/2026/11/a_b.zip", bytes, "application/zip");
    const call = fake.calls.at(-1);
    assert.equal(call.method, "POST");
    assert.equal(
      call.url.pathname,
      "/storage/v1/object/intake-attachments/intake/2026/11/a_b.zip",
    );
    assert.equal(call.headers["x-upsert"], "true");
    assert.equal(call.headers["cache-control"], "max-age=0, no-store");
    assert.deepEqual(fake.objects.get("intake/2026/11/a_b.zip").bytes, bytes);
    await assert.rejects(() => client.uploadObject("intake/2026/11/a b.zip", bytes, "application/zip"), /Invalid mirror object key/);
    await assert.rejects(() => client.uploadObject("intake/../secret.zip", bytes, "application/zip"), /Invalid mirror object key/);
  });

  it("treats a missing object as absent and deletes idempotently", async () => {
    const fake = createFakeSupabase();
    const client = createSupabaseClient({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    assert.equal(await client.downloadObject("intake/2026/11/none.zip"), null);
    await client.uploadObject("intake/2026/11/x.zip", new Uint8Array([1]), "application/zip");
    await client.deleteObject("intake/2026/11/x.zip");
    await client.deleteObject("intake/2026/11/x.zip");
    assert.equal(fake.objects.size, 0);
  });

  it("reads exact counts from the content-range header", async () => {
    const fake = createFakeSupabase({ records: 42, files: 7 });
    const client = createSupabaseClient({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    assert.equal(await client.countRecords(), 42);
    assert.equal(await client.countFiles(), 7);
  });
});

describe("createSupabaseMirror", () => {
  it("stores the record before uploading objects and recording uploaded file rows", async () => {
    const fake = createFakeSupabase();
    const mirror = createSupabaseMirror({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

    const result = await mirror.store({
      record,
      files: [fileRow],
      objects: [{ key: fileRow.objectKey, bytes, contentType: "application/zip" }],
    });

    assert.deepEqual(result.skipped, []);
    assert.equal(result.uploaded, 1);
    const paths = fake.calls.map((call) => call.url.pathname);
    assert.ok(paths.indexOf("/rest/v1/intake") < paths.indexOf(`/storage/v1/object/intake-attachments/${fileRow.objectKey}`));
    assert.ok(paths.indexOf(`/storage/v1/object/intake-attachments/${fileRow.objectKey}`) < paths.indexOf("/rest/v1/intake_file"));
    assert.equal(fake.rows[0].id, record.id);
    assert.equal(fake.fileRows[0].submission_id, record.id);
  });

  it("skips an object that would cross the free-plan quota but still mirrors the record", async () => {
    const fake = createFakeSupabase({ usageBytes: DEFAULT_QUOTA_BYTES - 10 });
    const mirror = createSupabaseMirror({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    const result = await mirror.store({
      record,
      files: [fileRow],
      objects: [
        { key: fileRow.objectKey, bytes: new Uint8Array(100), contentType: "application/zip" },
      ],
    });
    assert.deepEqual(result.skipped, [fileRow.objectKey]);
    assert.equal(result.uploaded, 0);
    assert.equal(fake.objects.size, 0);
    assert.equal(fake.rows.length, 1);
  });

  it("removes objects before the record so an erasure retry is safe", async () => {
    const fake = createFakeSupabase();
    const mirror = createSupabaseMirror({ url: PROJECT_URL, serviceKey: KEY, fetcher: fake.fetcher });
    await mirror.remove(record.id, [fileRow.objectKey]);
    const objectDelete = fake.calls.findIndex(
      (call) => call.method === "DELETE" && call.url.pathname.startsWith("/storage/"),
    );
    const rowDelete = fake.calls.findIndex(
      (call) => call.method === "DELETE" && call.url.pathname === "/rest/v1/intake",
    );
    assert.ok(objectDelete >= 0);
    assert.ok(objectDelete < rowDelete);
    assert.equal(fake.calls[rowDelete].url.searchParams.get("id"), `eq.${record.id}`);
  });

  it("reports counts, usage and the configured quota", async () => {
    const fake = createFakeSupabase({ records: 3, files: 2, usageBytes: 1024 });
    const mirror = createSupabaseMirror({
      url: PROJECT_URL,
      serviceKey: KEY,
      fetcher: fake.fetcher,
      quotaBytes: 4096,
    });
    const status = await mirror.status();
    assert.deepEqual(status, {
      reachable: true,
      records: 3,
      files: 2,
      objects: 0,
      bytes: 1024,
      quotaBytes: 4096,
    });
  });
});

describe("mirrorFromEnv", () => {
  it("is absent when Supabase is not configured", () => {
    assert.equal(mirrorFromEnv({}), null);
  });

  it("can be switched off explicitly", () => {
    assert.equal(
      mirrorFromEnv({ SUPABASE_URL: PROJECT_URL, SUPABASE_SERVICE_ROLE_KEY: KEY, SUPABASE_MIRROR: "off" }),
      null,
    );
  });

  it("reports a half-configured pair instead of silently degrading", () => {
    const events = [];
    const mirror = mirrorFromEnv(
      { SUPABASE_URL: PROJECT_URL },
      { log: (entry) => events.push(entry) },
    );
    assert.equal(mirror, null);
    assert.equal(events[0].event, "intake_mirror_config_incomplete");
    assert.equal(events[0].missing, "SUPABASE_SERVICE_ROLE_KEY");
  });

  it("builds a mirror with the configured bucket and quota", () => {
    const mirror = mirrorFromEnv({
      SUPABASE_URL: PROJECT_URL,
      SUPABASE_SERVICE_ROLE_KEY: KEY,
      SUPABASE_BUCKET: "custom-bucket",
      SUPABASE_MIRROR_QUOTA_BYTES: "1048576",
    });
    assert.equal(mirror.bucket, "custom-bucket");
    assert.equal(mirror.quotaBytes, 1048576);
  });
});
