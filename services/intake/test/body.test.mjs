import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseBoundedFormData,
  readBoundedBytes,
  readBoundedJson,
} from "../src/body.js";
import { handleSubmission } from "../src/core.js";
import { MAX_TOTAL_BYTES, MULTIPART_OVERHEAD_BYTES } from "../src/files.js";

const encoder = new TextEncoder();

function streamRequest(chunks, headers = {}) {
  let index = 0;
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      pulls += 1;
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[index]);
      index += 1;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    headers: new Headers(headers),
    body,
    stats: () => ({ pulls, cancelled }),
  };
}

describe("bounded request bodies", () => {
  it("stops reading once the cap is crossed without a content-length header", async () => {
    const request = streamRequest([
      new Uint8Array(60),
      new Uint8Array(60),
      new Uint8Array(60),
    ]);
    const result = await readBoundedBytes(request, 100);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "too_large");
    const { pulls, cancelled } = request.stats();
    assert.equal(cancelled, true);
    assert.ok(pulls <= 2, `read ${pulls} chunks past the cap`);
  });

  it("does not trust an understated content-length", async () => {
    const request = streamRequest([new Uint8Array(200)], {
      "content-length": "10",
    });
    const result = await readBoundedBytes(request, 100);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "too_large");
  });

  it("rejects an overstated content-length without reading the body", async () => {
    const request = streamRequest([new Uint8Array(10)], {
      "content-length": "5000",
    });
    const result = await readBoundedBytes(request, 100);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "too_large");
    assert.equal(request.stats().cancelled, false);
  });

  it("parses JSON within the cap and reports malformed or oversized JSON", async () => {
    const valid = await readBoundedJson(
      streamRequest([encoder.encode('{"ok":true}')]),
      100,
    );
    assert.deepEqual(valid, { ok: true, value: { ok: true } });

    const malformed = await readBoundedJson(streamRequest([encoder.encode("{")]), 100);
    assert.equal(malformed.ok, false);
    assert.equal(malformed.reason, "invalid_json");

    const oversized = await readBoundedJson(
      streamRequest([new Uint8Array(101)]),
      100,
    );
    assert.equal(oversized.ok, false);
    assert.equal(oversized.reason, "too_large");
  });

  it("parses a bounded multipart payload", async () => {
    const boundary = "----ovanite-test";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{"hello":"world"}\r\n--${boundary}--\r\n`;
    const form = await parseBoundedFormData(
      encoder.encode(body),
      `multipart/form-data; boundary=${boundary}`,
    );
    assert.ok(form);
    assert.equal(form.get("payload"), '{"hello":"world"}');
    assert.equal(
      await parseBoundedFormData(encoder.encode("not multipart"), "multipart/form-data; boundary=x"),
      null,
    );
  });

  it("refuses an oversized streamed multipart submission with 413", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const chunks = Array.from({ length: 30 }, () => chunk);
    const request = streamRequest(chunks, {
      "content-type": "multipart/form-data; boundary=xx",
      origin: "https://ovanite.vercel.app",
    });
    request.method = "POST";
    request.url = "https://intake.example.test/api/intake";
    const response = await handleSubmission(request, {
      store: {},
      allowedOrigins: ["https://ovanite.vercel.app"],
      now: Date.UTC(2026, 11, 22, 12, 0, 0),
      rateSalt: "test-salt",
      requestId: "req-body-cap",
    });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error, "payload_too_large");
    assert.ok(
      chunks.length * chunk.byteLength > MAX_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES,
    );
  });
});
