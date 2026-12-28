import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBoundedFormData } from "../scripts/../src/body.js";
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
});
