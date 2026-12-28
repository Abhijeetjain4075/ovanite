import assert from "node:assert/strict";
import test from "node:test";

import { normalizeOptionalCandidValues } from "./normalize-generated-candid-options.mjs";

test("optional string fields preserve an explicitly provided empty string", () => {
  const source = "message: value.message ? candid_some(value.message) : candid_none()";
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 1);
  assert.equal(
    result.content,
    "message: value.message != null ? candid_some(value.message) : candid_none()",
  );
});

test("optional numeric fields preserve the valid zero value", () => {
  const source = "sortOrder: value.sortOrder ? candid_some(value.sortOrder) : candid_none()";
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 1);
  assert.match(result.content, /value\.sortOrder != null/);
});

test("wrapped optional encoders normalize truthiness checks to != null", () => {
  const source = [
    "status: value.status ? candid_some(to_candid_SubmissionStatus_n60(_uploadFile, _downloadFile, value.status)) : candid_none(),",
    "imageKey: value.imageKey ? candid_some(await to_candid_ExternalBlob_n22(_uploadFile, _downloadFile, value.imageKey)) : candid_none(),",
  ].join("\n");
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 2);
  assert.equal(
    result.content,
    [
      "status: value.status != null ? candid_some(to_candid_SubmissionStatus_n60(_uploadFile, _downloadFile, value.status)) : candid_none(),",
      "imageKey: value.imageKey != null ? candid_some(await to_candid_ExternalBlob_n22(_uploadFile, _downloadFile, value.imageKey)) : candid_none(),",
    ].join("\n"),
  );
});

test("normalizes SubmissionStatus.new and scoped { new_: null } deterministically", () => {
  const source = [
    'return "new" in value ? SubmissionStatus.new : "read" in value ? SubmissionStatus.read : value;',
    "function to_candid_variant_n61(_u: unknown, _d: unknown, value: SubmissionStatus): {",
    "    new: null;",
    "} | {",
    "    read: null;",
    "} {",
    "    return value == SubmissionStatus.new ? {",
    "        new_: null",
    "    } : value == SubmissionStatus.new_ ? {",
    "        new: null",
    "    } : value;",
    "}",
    "const unrelated = { new_: null };",
    "return value === null ? candid_none() : candid_some(value);",
  ].join("\n");
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 4);
  assert.ok(!result.content.includes("SubmissionStatus.new "));
  assert.ok(result.content.includes("const unrelated = { new_: null };"));
  assert.match(result.content, /SubmissionStatus\.new_/);
  assert.match(result.content, /return value == null \? candid_none\(\) : candid_some\(value\);/);
  assert.equal((result.content.match(/new_: null/g) ?? []).length, 1);
});

test("normalizes multiple optional fields but leaves unrelated code intact", () => {
  const source = [
    "name: value.name ? candid_some(value.name) : candid_none(),",
    "sortOrder: value.sortOrder ? candid_some(value.sortOrder) : candid_none(),",
    "required: value.required,",
    "return value === undefined ? candid_none() : candid_some(value);",
  ].join("\n");
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 2);
  assert.match(result.content, /value\.name != null/);
  assert.match(result.content, /value\.sortOrder != null/);
  assert.match(result.content, /required: value\.required/);
  assert.match(result.content, /value === undefined \? candid_none\(\)/);
});

test("normalization is idempotent", () => {
  const input = [
    "link: value.link ? candid_some(value.link) : candid_none(),",
    "kind: value.kind ? candid_some(to_candid_SubmissionKind_n62(value.kind)) : candid_none(),",
    "imageUrl: value.imageUrl != null ? candid_some(value.imageUrl) : candid_none(),",
    "function to_candid_variant_n61(_u: unknown, _d: unknown, value: SubmissionStatus): { new: null } {",
    "    return value == SubmissionStatus.new ? { new_: null } : value;",
    "}",
  ].join("\n");
  const once = normalizeOptionalCandidValues(input);
  const twice = normalizeOptionalCandidValues(once.content);

  assert.equal(once.replacements, 4);
  assert.equal(twice.replacements, 0);
  assert.equal(twice.content, once.content);
});

test("matches real bindgen signatures containing nested callback parentheses", () => {
  const source = [
    "function to_candid_variant_n61(_uploadFile: (file: ExternalBlob) => Promise<Uint8Array>, _downloadFile: (file: Uint8Array) => Promise<ExternalBlob>, value: SubmissionStatus): {",
    "    new: null;",
    "} | {",
    "    handled: null;",
    "} | {",
    "    read: null;",
    "} {",
    "    return value == SubmissionStatus.new_ ? {",
    "        new_: null",
    "    } : value == SubmissionStatus.handled ? {",
    "        handled: null",
    "    } : value == SubmissionStatus.read ? {",
    "        read: null",
    "    } : value;",
    "}",
  ].join("\n");
  const result = normalizeOptionalCandidValues(source);

  assert.equal(result.replacements, 1);
  assert.match(result.content, /\{\s*new: null\s*\}/);
  assert.ok(!result.content.includes("new_: null"));
});
