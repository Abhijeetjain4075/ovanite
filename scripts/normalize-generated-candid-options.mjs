import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Candid option values must distinguish "not provided" (undefined/null) from
 * provided falsy values such as "", 0n, or false. Some generated expressions
 * use JavaScript truthiness, which incorrectly encodes those values as None.
 *
 * In addition, caffeine-bindgen 0.2.2 declares `SubmissionStatus.new_` (to
 * avoid the reserved keyword `new`) while emitting `SubmissionStatus.new` and
 * `{ new_: null }` inside the variant conversion helpers.
 *
 * Keep this postprocessor deterministic and idempotent so the output of the
 * pinned binding generator remains reproducible in CI and local builds.
 */
const OPTIONAL_CALL_PREFIX =
  /value\.([A-Za-z_$][\w$]*)\s*\?\s*candid_some\(/g;
const STRICT_NULL_OPT_CHECK =
  /\breturn value === null \? candid_none\(\) : candid_some\(/g;
const SUBMISSION_STATUS_NEW_MEMBER = /\bSubmissionStatus\.new\b/g;
const SUBMISSION_STATUS_HELPER =
  /(function to_candid_variant_[A-Za-z0-9_]*\((?:[^()]|\([^()]*\))*\bvalue\s*:\s*SubmissionStatus\b(?:[^()]|\([^()]*\))*\)\s*:\s*\{[^}]*\}(?:\s*\|\s*\{[^}]*\})*\s*\{)([\s\S]*?)(\n\})/g;

function findMatchingParen(source, openParenIndex) {
  let depth = 0;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = openParenIndex; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (ch === "\\" && index + 1 < source.length) {
        index += 1;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      index += 1;
    } else if (ch === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      inString = ch;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function normalizeOptionalCandidValues(source) {
  if (typeof source !== "string") {
    throw new TypeError("Generated binding source must be a string.");
  }

  let replacements = 0;
  let out = "";
  let cursor = 0;

  OPTIONAL_CALL_PREFIX.lastIndex = 0;
  for (let match = OPTIONAL_CALL_PREFIX.exec(source); match !== null; match = OPTIONAL_CALL_PREFIX.exec(source)) {
    const start = match.index;
    const property = match[1];
    const openParenIndex = OPTIONAL_CALL_PREFIX.lastIndex - 1;
    const closeParenIndex = findMatchingParen(source, openParenIndex);
    if (closeParenIndex < 0) continue;

    const afterParen = source.slice(closeParenIndex + 1);
    const tailMatch = /^\s*:\s*candid_none\(\)/.exec(afterParen);
    if (!tailMatch) continue;

    const inner = source.slice(openParenIndex + 1, closeParenIndex);
    const end = closeParenIndex + 1 + tailMatch[0].length;
    out += source.slice(cursor, start);
    out += `value.${property} != null ? candid_some(${inner}) : candid_none()`;
    cursor = end;
    replacements += 1;
    OPTIONAL_CALL_PREFIX.lastIndex = end;
  }

  let content = out + source.slice(cursor);

  content = content.replace(STRICT_NULL_OPT_CHECK, () => {
    replacements += 1;
    return "return value == null ? candid_none() : candid_some(";
  });

  content = content.replace(SUBMISSION_STATUS_NEW_MEMBER, () => {
    replacements += 1;
    return "SubmissionStatus.new_";
  });

  content = content.replace(SUBMISSION_STATUS_HELPER, (_match, prefix, body, suffix) => {
    const rewritten = body.replace(/(\{\s*)new_(\s*:\s*null\s*\})/g, (_m, open, close) => {
      replacements += 1;
      return `${open}new${close}`;
    });
    return `${prefix}${rewritten}${suffix}`;
  });

  return { content, replacements };
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), "..");

async function main() {
  const outputPath = resolve(REPO_ROOT, "src/frontend/src/backend.ts");
  const source = await readFile(outputPath, "utf8");
  const result = normalizeOptionalCandidValues(source);
  if (result.content !== source) {
    await writeFile(outputPath, result.content, "utf8");
  }
  console.info(
    `Normalized ${result.replacements} generated Candid binding expression(s) in ${outputPath}.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
