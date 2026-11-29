import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";

import { createZip, extractZip } from "../scripts/archive.mjs";
import {
  assertSafeOutputDir,
  exportSubmissions,
  listSubmissions,
  listSubmissionsWithCounts,
  safeFileName,
} from "../scripts/export-submissions.mjs";

const TOKEN = "t".repeat(40);
const ROWS = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    kind: "participant",
    name: "Ada",
    email: "ada@example.test",
    created_at: "2026-11-25T12:00:00.000Z",
  },
];

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

function byteResponse(bytes) {
  return {
    status: 200,
    ok: true,
    json: async () => ({}),
    arrayBuffer: async () => Uint8Array.from(bytes).buffer,
  };
}

function routedFetcher(calls) {
  return async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/api/intake?limit=")) {
      return jsonResponse(200, { ok: true, count: ROWS.length, rows: ROWS });
    }
    if (url.includes("/api/files?submission=")) {
      return jsonResponse(200, {
        ok: true,
        count: 1,
        files: [
          {
            id: "file-1",
            name: "../../demo.zip",
            size: 4,
            contentType: "application/zip",
          },
        ],
      });
    }
    if (url.endsWith("/api/files/file-1")) {
      return byteResponse([0x50, 0x4b, 0x03, 0x04]);
    }
    throw new Error(`unexpected request ${url}`);
  };
}

describe("exportSubmissions", () => {
  it("writes the records and downloads each attachment", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    const calls = [];
    const result = await exportSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      outDir,
      fetcher: routedFetcher(calls),
    });

    assert.equal(result.count, 1);
    assert.equal(result.submissions[0].attachments.length, 1);

    const stored = JSON.parse(
      await readFile(join(outDir, "submissions.json"), "utf8"),
    );
    assert.equal(stored[0].id, ROWS[0].id);

    // A stored name never escapes the export folder.
    const saved = await readFile(
      join(outDir, "attachments", ROWS[0].id, "demo.zip"),
    );
    assert.deepEqual([...saved], [0x50, 0x4b, 0x03, 0x04]);

    const mode = (await stat(join(outDir, "submissions.json"))).mode & 0o777;
    assert.equal(mode, 0o600);

    for (const call of calls) {
      assert.equal(call.init.headers.authorization, `Bearer ${TOKEN}`);
    }
  });

  it("refuses a short or missing token before any request", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    await assert.rejects(
      () => exportSubmissions({ token: "short", outDir, fetcher: async () => {
        throw new Error("should not be called");
      } }),
      /at least 32 characters/,
    );
  });

  it("explains a rejected token instead of writing an empty export", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    await assert.rejects(
      () =>
        exportSubmissions({
          token: TOKEN,
          outDir,
          fetcher: async () => jsonResponse(401, { ok: false }),
        }),
      /rejected the operator token/,
    );
  });
});

function zipFetcher(calls, attachmentBytes, name = "demo.zip") {
  return async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/api/intake?limit=")) {
      return jsonResponse(200, { ok: true, count: ROWS.length, rows: ROWS });
    }
    if (url.includes("/api/files?submission=")) {
      return jsonResponse(200, {
        ok: true,
        count: 1,
        files: [
          {
            id: "file-1",
            name,
            size: attachmentBytes.length,
            contentType: "application/zip",
          },
        ],
      });
    }
    if (url.endsWith("/api/files/file-1")) {
      return {
        status: 200,
        ok: true,
        json: async () => ({}),
        arrayBuffer: async () =>
          attachmentBytes.buffer.slice(
            attachmentBytes.byteOffset,
            attachmentBytes.byteOffset + attachmentBytes.byteLength,
          ),
      };
    }
    throw new Error(`unexpected request ${url}`);
  };
}

describe("listSubmissions", () => {
  it("prints the stored records and never fetches attachments", async () => {
    const calls = [];
    const rows = await listSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      fetcher: routedFetcher(calls),
    });
    assert.equal(rows.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  });
});

describe("listSubmissionsWithCounts", () => {
  it("counts the attachments of every record, in listing order", async () => {
    const calls = [];
    const rows = await listSubmissionsWithCounts({
      origin: "https://intake.example.test",
      token: TOKEN,
      fetcher: routedFetcher(calls),
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, ROWS[0].id);
    assert.equal(rows[0].attachments, 1);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.init.headers.authorization, `Bearer ${TOKEN}`);
    }
  });

  it("uses a count the service already returned instead of asking again", async () => {
    const calls = [];
    const rows = await listSubmissionsWithCounts({
      origin: "https://intake.example.test",
      token: TOKEN,
      fetcher: routedFetcher(calls),
      rows: [{ ...ROWS[0], attachments: 3 }],
    });
    assert.equal(rows[0].attachments, 3);
    assert.equal(calls.length, 0);
  });

  it("reports an unreadable count as unknown rather than zero", async () => {
    const rows = await listSubmissionsWithCounts({
      origin: "https://intake.example.test",
      token: TOKEN,
      rows: [ROWS[0]],
      fetcher: async () => jsonResponse(503, { ok: false, error: "unavailable" }),
    });
    assert.equal(rows[0].attachments, null);
  });

  it("keeps a rejected token loud", async () => {
    await assert.rejects(
      () =>
        listSubmissionsWithCounts({
          origin: "https://intake.example.test",
          token: TOKEN,
          rows: [ROWS[0]],
          fetcher: async () => jsonResponse(401, { ok: false }),
        }),
      /rejected the operator token/,
    );
  });
});

/** A gzip tar whose only entry is a fifo: understood, and never a file. */
function fifoTarGz() {
  const header = Buffer.alloc(512);
  header.write("fifo", 0, "ascii");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write("00000000000\0", 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write("6", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (let index = 0; index < 512; index += 1) sum += header[index];
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return gzipSync(Buffer.concat([header, Buffer.alloc(1024)]));
}

describe("extraction and sharing", () => {
  it("extracts an attached archive into its own folder", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    const attachment = createZip([
      { path: "src/app.ts", data: Buffer.from("export const a = 1;\n") },
    ]);
    const result = await exportSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      outDir,
      extract: true,
      fetcher: zipFetcher([], attachment),
    });

    const saved = result.submissions[0].attachments[0];
    assert.equal(saved.extracted.format, "zip");
    assert.equal(saved.extracted.files, 1);
    assert.equal(
      await readFile(join(outDir, saved.extracted.path, "src/app.ts"), "utf8"),
      "export const a = 1;\n",
    );
    // The original attachment is kept alongside the extraction.
    assert.ok((await stat(join(outDir, saved.path))).size > 0);
  });

  it("builds a share bundle containing the record and its files", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    const attachment = createZip([
      { path: "a.txt", data: Buffer.from("hello") },
    ]);
    const result = await exportSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      outDir,
      bundle: true,
      fetcher: zipFetcher([], attachment),
    });

    const bundlePath = join(outDir, result.submissions[0].bundle);
    const entries = extractZip(await readFile(bundlePath));
    assert.deepEqual(
      entries.map((entry) => entry.path),
      ["submission.json", "attachments/demo.zip"],
    );
    const record = JSON.parse(entries[0].data.toString());
    assert.equal(record.id, ROWS[0].id);
    // The operator token is never part of what is handed to a reviewer.
    assert.equal(JSON.stringify(record).includes(TOKEN), false);
  });

  it("reports a tar entry it cannot represent, next to the files it did write", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    const result = await exportSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      outDir,
      extract: true,
      fetcher: zipFetcher([], fifoTarGz(), "bundle.tar.gz"),
    });
    const saved = result.submissions[0].attachments[0];
    assert.equal(saved.extracted.format, "tar.gz");
    assert.equal(saved.extracted.files, 0);
    assert.equal(saved.extracted.notices.length, 1);
    assert.equal(saved.extracted.notices[0].path, "fifo");
    assert.match(saved.extracted.notices[0].reason, /fifo/);
  });

  it("reports an unreadable archive without losing the original", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "intake-export-"));
    const result = await exportSubmissions({
      origin: "https://intake.example.test",
      token: TOKEN,
      outDir,
      extract: true,
      fetcher: zipFetcher([], Buffer.from("PK\u0003\u0004broken")),
    });
    const saved = result.submissions[0].attachments[0];
    assert.ok(saved.extractionError);
    assert.ok((await stat(join(outDir, saved.path))).size > 0);
  });
});

describe("assertSafeOutputDir", () => {
  it("refuses folders whose contents are published or generated", () => {
    for (const path of [
      "src/frontend/public/submissions",
      "src/frontend/dist/intake-export",
      ".git/leak",
      "node_modules/x",
    ]) {
      assert.throws(() => assertSafeOutputDir(path), /Refusing to write/);
    }
  });

  it("allows an ordinary export folder", () => {
    assert.doesNotThrow(() => assertSafeOutputDir("./intake-export"));
    assert.doesNotThrow(() => assertSafeOutputDir("/tmp/intake-export"));
  });
});

describe("safeFileName", () => {
  it("keeps one path segment", () => {
    assert.equal(safeFileName("../../etc/passwd"), "passwd");
    assert.equal(safeFileName("C:\\Users\\ada\\demo.zip"), "demo.zip");
    assert.equal(safeFileName(".."), "attachment");
    assert.equal(safeFileName(""), "attachment");
  });
});
