import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const files = {
  candid: "src/backend/dist/backend.did",
  declarations: "src/frontend/src/declarations/backend.did.d.ts",
  idl: "src/frontend/src/declarations/backend.did.js",
  wrapper: "src/frontend/src/backend.ts",
};

async function readRequiredFile(relativePath) {
  const fullPath = resolve(REPO_ROOT, relativePath);
  try {
    return await readFile(fullPath, "utf8");
  } catch (error) {
    throw new Error(`Required generated backend contract file is missing: ${relativePath}`, {
      cause: error,
    });
  }
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => " ".repeat(match.length))
    .replace(/\/\/[^\n]*/g, (match) => " ".repeat(match.length));
}

function collectMatches(source, pattern, label) {
  const matches = [...source.matchAll(pattern)].map((match) => ({
    name: match[1],
    index: match.index,
  }));
  if (matches.length === 0) {
    throw new Error(`Could not discover any ${label}; generated contract format may have changed.`);
  }
  const names = matches.map(({ name }) => name);
  if (new Set(names).size !== names.length) {
    throw new Error(`Duplicate ${label} were found: ${names.join(", ")}`);
  }
  return matches;
}

function compareNames(expected, actual, label) {
  const expectedNames = [...expected].sort();
  const actualNames = [...actual].sort();
  const missing = expectedNames.filter((name) => !actualNames.includes(name));
  const extra = actualNames.filter((name) => !expectedNames.includes(name));
  if (missing.length || extra.length) {
    throw new Error(
      [
        `${label} do not match.`,
        missing.length ? `Missing: ${missing.join(", ")}` : "",
        extra.length ? `Unexpected: ${extra.join(", ")}` : "",
      ].filter(Boolean).join("\n"),
    );
  }
}

function serviceRecords(source, startIndex, pattern, label, isQuery) {
  const region = source.slice(startIndex);
  const matches = collectMatches(region, pattern, label);
  return matches.map((match, index) => {
    const nextIndex = matches[index + 1]?.index ?? region.length;
    const declaration = region.slice(match.index, nextIndex);
    return {
      name: match.name,
      mode: isQuery ? (isQuery(declaration) ? "query" : "update") : undefined,
    };
  });
}

function findMatchingBrace(source, openIndex) {
  let depth = 0;
  let inString = false;
  let quote = "";
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractCandidVariantLabels(cleanedCandid) {
  const labels = new Set();
  const keywordPattern = /\bvariant\s*\{/g;
  for (let match = keywordPattern.exec(cleanedCandid); match !== null; match = keywordPattern.exec(cleanedCandid)) {
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findMatchingBrace(cleanedCandid, openIdx);
    if (closeIdx < 0) continue;
    const body = cleanedCandid.slice(openIdx + 1, closeIdx);
    let depth = 0;
    let start = 0;
    let inQuote = false;
    for (let i = 0; i <= body.length; i += 1) {
      const ch = i < body.length ? body[i] : ";";
      if (inQuote) {
        if (ch === "\\" && i + 1 < body.length) i += 1;
        else if (ch === '"') inQuote = false;
        continue;
      }
      if (ch === '"') inQuote = true;
      else if (ch === "{" || ch === "(") depth += 1;
      else if (ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === ";" && depth === 0) {
        const arm = body.slice(start, i).trim();
        start = i + 1;
        if (!arm) continue;
        const labelMatch = arm.match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))(?:\s*:|$)/);
        if (labelMatch) {
          labels.add(labelMatch[1] ?? labelMatch[2] ?? labelMatch[3]);
        }
      }
    }
  }
  return labels;
}

function extractToCandidVariantBodies(cleanedWrapper) {
  const bodies = [];
  const fnPattern = /\bfunction\s+(to_candid_variant_[A-Za-z0-9_]*)\s*\(/g;
  for (let match = fnPattern.exec(cleanedWrapper); match !== null; match = fnPattern.exec(cleanedWrapper)) {
    const fnName = match[1];
    const openParen = match.index + match[0].length - 1;
    let depth = 0;
    let closeParen = -1;
    for (let i = openParen; i < cleanedWrapper.length; i += 1) {
      if (cleanedWrapper[i] === "(") depth += 1;
      else if (cleanedWrapper[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          closeParen = i;
          break;
        }
      }
    }
    if (closeParen < 0) continue;
    // Walk past the TypeScript return type union (`: { a: null } | { b: null }`)
    // to locate the actual function body opening brace.
    let cursor = closeParen + 1;
    while (cursor < cleanedWrapper.length && /\s/.test(cleanedWrapper[cursor])) cursor += 1;
    if (cleanedWrapper[cursor] === ":") {
      cursor += 1;
      while (cursor < cleanedWrapper.length) {
        while (cursor < cleanedWrapper.length && /\s/.test(cleanedWrapper[cursor])) cursor += 1;
        if (cleanedWrapper[cursor] === "{") {
          const endBrace = findMatchingBrace(cleanedWrapper, cursor);
          if (endBrace < 0) break;
          let after = endBrace + 1;
          while (after < cleanedWrapper.length && /\s/.test(cleanedWrapper[after])) after += 1;
          if (cleanedWrapper[after] === "|") {
            cursor = after + 1;
            continue;
          }
          // If the next token is another `{`, the brace we just skipped was the
          // last arm of the return-type union and the next `{` starts the body.
          cursor = after;
          break;
        }
        if (cleanedWrapper[cursor] === "|") {
          cursor += 1;
          continue;
        }
        if (/[A-Za-z0-9_$<>[\],.?]/.test(cleanedWrapper[cursor])) {
          cursor += 1;
          continue;
        }
        break;
      }
    }
    while (cursor < cleanedWrapper.length && /\s/.test(cleanedWrapper[cursor])) cursor += 1;
    if (cleanedWrapper[cursor] === "{") {
      const bodyEnd = findMatchingBrace(cleanedWrapper, cursor);
      if (bodyEnd > cursor) {
        bodies.push({ fnName, body: cleanedWrapper.slice(cursor + 1, bodyEnd) });
      }
    }
  }
  return bodies;
}

function verifyWrapperEnumsAndVariants(candidSource, wrapperSource) {
  const cleanedCandid = stripComments(candidSource);
  const cleanedWrapper = stripComments(wrapperSource);

  const enumMap = new Map();
  const enumPattern = /export enum ([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g;
  for (const match of cleanedWrapper.matchAll(enumPattern)) {
    const enumName = match[1];
    const body = match[2];
    const members = new Set();
    for (const memberMatch of body.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) {
      members.add(memberMatch[1]);
    }
    enumMap.set(enumName, members);
  }

  const invalidMemberAccesses = [];
  for (const [enumName, members] of enumMap.entries()) {
    const accessPattern = new RegExp(`\\b${enumName}\\.([A-Za-z_][A-Za-z0-9_]*)`, "g");
    for (const match of cleanedWrapper.matchAll(accessPattern)) {
      const member = match[1];
      if (!members.has(member)) {
        invalidMemberAccesses.push(`${enumName}.${member}`);
      }
    }
  }
  if (invalidMemberAccesses.length > 0) {
    throw new Error(
      `Generated wrapper references undeclared enum member(s): ${[...new Set(invalidMemberAccesses)].join(", ")}`,
    );
  }

  // Check Candid variant labels against `to_candid_variant_*` function bodies
  // so reserved-keyword mangling (e.g. `{ new_: null }`) fails fast.
  const candidVariants = extractCandidVariantLabels(cleanedCandid);
  const variantBodies = extractToCandidVariantBodies(cleanedWrapper);
  if (variantBodies.length === 0) {
    throw new Error("Could not extract any to_candid_variant_* helper bodies from generated wrapper.");
  }
  const mangledKeys = [];
  for (const { fnName, body } of variantBodies) {
    for (const keyMatch of body.matchAll(/\{\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\s*:\s*null\s*\}/g)) {
      const emitted = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3];
      if (!candidVariants.has(emitted)) {
        mangledKeys.push(`${fnName}: { ${emitted}: null } (not declared in Candid variants)`);
      } else if (emitted.endsWith("_")) {
        const unmangled = emitted.slice(0, -1);
        if (candidVariants.has(unmangled)) {
          mangledKeys.push(`${fnName}: { ${emitted}: null } (possible mangling of '${unmangled}')`);
        }
      }
    }
  }
  if (mangledKeys.length > 0) {
    throw new Error(
      `Generated wrapper emits invalid Candid variant key(s): ${[...new Set(mangledKeys)].join(", ")}`,
    );
  }
}

const [candid, declarations, idl, wrapper] = await Promise.all(
  Object.values(files).map(readRequiredFile),
);

const candidClean = stripComments(candid);
const idlClean = stripComments(idl);

const candidServiceStart = candidClean.indexOf("service : {");
if (candidServiceStart < 0) {
  throw new Error(`${files.candid} does not contain the expected Candid service declaration.`);
}
const candidMethods = serviceRecords(
  candidClean,
  candidServiceStart,
  /^  (_?[A-Za-z][A-Za-z0-9_]*)\s*:\s*\(/gm,
  "Candid service methods",
  (declaration) => /\)\s*query\s*;/.test(declaration),
);

const serviceTypeStart = declarations.indexOf("export interface _SERVICE {");
if (serviceTypeStart < 0) {
  throw new Error(`${files.declarations} does not export the generated _SERVICE interface.`);
}
const serviceTypeEnd = declarations.indexOf("\n}", serviceTypeStart);
if (serviceTypeEnd < 0) {
  throw new Error(`Could not find the end of the _SERVICE interface in ${files.declarations}.`);
}
const typedMethods = collectMatches(
  stripComments(declarations.slice(serviceTypeStart, serviceTypeEnd)),
  /^  '(_?[A-Za-z][A-Za-z0-9_]*)'\s*:\s*ActorMethod</gm,
  "generated ActorMethod declarations",
).map(({ name }) => name);

const idlServiceStart = idlClean.indexOf("return IDL.Service({");
if (idlServiceStart < 0) {
  throw new Error(`${files.idl} does not contain the expected IDL.Service declaration.`);
}
const idlMethods = serviceRecords(
  idlClean,
  idlServiceStart,
  /^    '(_?[A-Za-z][A-Za-z0-9_]*)'\s*:\s*IDL\.Func\(/gm,
  "generated IDL service methods",
  (declaration) => /\[\s*['"]query['"]\s*\]/.test(declaration),
);

const wrapperStart = wrapper.indexOf("export class Backend implements backendInterface {");
const wrapperEnd = wrapper.indexOf("export interface CreateActorOptions", wrapperStart);
if (wrapperStart < 0 || wrapperEnd < 0) {
  throw new Error(`${files.wrapper} does not contain the expected generated Backend wrapper.`);
}
const wrapperMethods = collectMatches(
  stripComments(wrapper.slice(wrapperStart, wrapperEnd)),
  /^ {4}async (_?[A-Za-z][A-Za-z0-9_]*)\s*\(/gm,
  "public Backend wrapper methods",
).map(({ name }) => name);

const allCandidNames = candidMethods.map(({ name }) => name);
const publicCandidMethods = candidMethods.filter(({ name }) => !name.startsWith("_"));
const internalCandidMethods = candidMethods.filter(({ name }) => name.startsWith("_"));
const publicWrapperMethods = wrapperMethods.filter((name) => !name.startsWith("_"));
const internalWrapperMethods = wrapperMethods.filter((name) => name.startsWith("_"));
const idlNames = idlMethods.map(({ name }) => name);
compareNames(allCandidNames, typedMethods, "Candid and generated _SERVICE method names");
compareNames(allCandidNames, idlNames, "Candid and generated IDL method names");
compareNames(
  publicCandidMethods.map(({ name }) => name),
  publicWrapperMethods,
  "Public Candid and generated Backend wrapper method names",
);
compareNames(
  internalCandidMethods.map(({ name }) => name),
  internalWrapperMethods,
  "Internal _-prefixed Candid and generated Backend wrapper method names",
);

const idlModeByName = new Map(idlMethods.map(({ name, mode }) => [name, mode]));
const modeMismatches = candidMethods.filter(({ name, mode }) => idlModeByName.get(name) !== mode);
if (modeMismatches.length) {
  throw new Error(
    "Candid query/update modes differ from generated IDL for: " +
      modeMismatches.map(({ name, mode }) => `${name} (Candid=${mode}, IDL=${idlModeByName.get(name)})`).join(", "),
  );
}

verifyWrapperEnumsAndVariants(candid, wrapper);

console.log(
  `Backend contract parity passed: ${allCandidNames.length} Candid methods (${publicCandidMethods.length} public, ${internalCandidMethods.length} internal _-prefixed), generated _SERVICE and IDL names/modes aligned, ${wrapperMethods.length} frontend wrapper methods and enum/variant bindings verified.`,
);
