import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildBackendSbom, parseArgs } from "./generate-backend-sbom.mjs";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const fixture = JSON.stringify({
  version: 3,
  deps: { core: "2.6.2", json: "1.4.0" },
  graph: {
    "core@2.6.2": {},
    "json@1.4.0": { core: "2.6.2" },
    "base@0.11.1": {},
  },
  hashes: {
    "core@2.6.2": { "core@2.6.2/src/Text.mo": HASH_A },
    "json@1.4.0": { "json@1.4.0/src/lib.mo": HASH_B },
  },
});

test("emits one CycloneDX component per locked dependency with hashes and edges", () => {
  const sbom = buildBackendSbom(fixture, { timestamp: "2026-01-01T00:00:00.000Z" });
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  assert.equal(sbom.components.length, 3);
  assert.deepEqual(
    sbom.components.map((component) => component.purl),
    ["pkg:mops/base@0.11.1", "pkg:mops/core@2.6.2", "pkg:mops/json@1.4.0"],
  );
  const core = sbom.components.find((c) => c.name === "core");
  assert.equal(core.hashes?.length, 1);
  assert.equal(core.hashes[0].alg, "SHA-256");
  assert.match(core.hashes[0].content, /^[0-9a-f]{64}$/);
  assert.deepEqual(sbom.dependencies, [
    { ref: "pkg:generic/ovanite-backend", dependsOn: ["pkg:mops/core@2.6.2", "pkg:mops/json@1.4.0"] },
    { ref: "pkg:mops/base@0.11.1", dependsOn: [] },
    { ref: "pkg:mops/core@2.6.2", dependsOn: [] },
    { ref: "pkg:mops/json@1.4.0", dependsOn: ["pkg:mops/core@2.6.2"] },
  ]);
  assert.match(sbom.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
});

test("is deterministic for an unchanged lockfile and changes when a hash changes", () => {
  const first = buildBackendSbom(fixture, { timestamp: "2026-01-01T00:00:00.000Z" });
  const second = buildBackendSbom(fixture, { timestamp: "2026-01-01T00:00:00.000Z" });
  assert.equal(first.serialNumber, second.serialNumber);
  assert.deepEqual(first.components, second.components);

  const altered = fixture.replace(HASH_A, "c".repeat(64));
  const third = buildBackendSbom(altered, { timestamp: "2026-01-01T00:00:00.000Z" });
  assert.notEqual(first.serialNumber, third.serialNumber);
});

test("rejects duplicate normalized package keys, malformed hashes, and unresolved edges", () => {
  const duplicateFixture = JSON.stringify({
    deps: {},
    graph: {
      "Core@2.6.2": {},
      " core@2.6.2 ": {},
    },
  });
  assert.throws(
    () => buildBackendSbom(duplicateFixture, { timestamp: "2026-01-01T00:00:00.000Z" }),
    /Duplicate normalized dependency key/,
  );

  const badHashFixture = JSON.stringify({
    deps: {},
    graph: { "core@2.6.2": {} },
    hashes: { "core@2.6.2": { "src/a.mo": "not-a-sha256" } },
  });
  assert.throws(() => buildBackendSbom(badHashFixture), /malformed SHA-256 hash/);

  const badEdgeFixture = JSON.stringify({
    deps: { missing: "1.0.0" },
    graph: { "core@2.6.2": {} },
  });
  assert.throws(() => buildBackendSbom(badEdgeFixture), /Unresolved root dependency edge/);
});

test("validates --output arguments cleanly", () => {
  assert.throws(() => parseArgs(["--output"]), /requires a file path/);
  assert.throws(() => parseArgs(["--output", "--check"]), /requires a file path/);
  assert.throws(() => parseArgs(["--output="]), /requires a non-empty file path/);
  assert.deepEqual(parseArgs(["--output", "sbom.json"]), { output: "sbom.json", check: false });
  assert.deepEqual(parseArgs(["--output=sbom.json", "--check"]), { output: "sbom.json", check: true });
});

test("refuses an empty, malformed, or unparseable lockfile", () => {
  assert.throws(() => buildBackendSbom("not json"), /not valid JSON/);
  assert.throws(() => buildBackendSbom("{}"), /no dependency graph/);
  assert.throws(
    () => buildBackendSbom(JSON.stringify({ graph: { "no-version": {} } })),
    /Unparseable dependency key/,
  );
  assert.throws(
    () => buildBackendSbom(JSON.stringify({ graph: {} })),
    /empty backend SBOM/,
  );
});

test("the repository lockfile produces a non-trivial SBOM with hashes and edges", async () => {
  const lockText = await readFile("mops.lock", "utf8");
  const sbom = buildBackendSbom(lockText, { timestamp: "2026-01-01T00:00:00.000Z" });
  assert.ok(sbom.components.length >= 10, `expected a real dependency tree, got ${sbom.components.length}`);
  for (const component of sbom.components) {
    assert.ok(component.purl.startsWith("pkg:mops/"));
    assert.ok(component.version.length > 0);
  }
  assert.ok(sbom.components.some((c) => c.hashes?.[0]?.alg === "SHA-256"));
  assert.equal(sbom.dependencies.length, sbom.components.length + 1);
});
