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

  // Check Candid variant labels against `to_candid_variant_*` object keys so
  // reserved-keyword mangling (e.g. `{ new_: null }` instead of `{ new: null }`) fails fast.
  const candidVariants = new Set();
  for (const match of cleanedCandid.matchAll(/variant\s*\{([^}]*)\}/g)) {
    for (const field of match[1].matchAll(/(?:^|;)\s*'?([A-Za-z_][A-Za-z0-9_]*)'?\s*(?::|;|$)/g)) {
      candidVariants.add(field[1]);
    }
  }
  const mangledKeys = [];
  for (const fnMatch of cleanedWrapper.matchAll(/function to_candid_variant_[A-Za-z0-9_]*\([^)]*\)[^{]*\{([^}]*)\}/g)) {
    for (const keyMatch of fnMatch[1].matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*null\s*\}/g)) {
      const emitted = keyMatch[1];
      if (emitted.endsWith("_")) {
        const unmangled = emitted.slice(0, -1);
        if (candidVariants.has(unmangled) && !candidVariants.has(emitted)) {
          mangledKeys.push(`{ ${emitted}: null } (Candid expects '${unmangled}')`);
        }
      }
    }
  }
  if (mangledKeys.length > 0) {
    throw new Error(
      `Generated wrapper emits invalid Candid variant key(s): ${[...new Set(mangledKeys)].join(", ")}`,
    );
  }
  if (candidVariants.has("new") && /\{\s*new_\s*:\s*null\s*\}/.test(cleanedWrapper)) {
    throw new Error("Generated wrapper emits `{ new_: null }`, but Candid variant is `'new'`.");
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
