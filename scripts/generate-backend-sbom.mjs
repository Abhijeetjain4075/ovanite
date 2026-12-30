#!/usr/bin/env node
/**
 * CycloneDX SBOM for the Motoko backend.
 *
 * Trivy, Grype and similar scanners have no Motoko or Mops ecosystem support, so
 * the backend would otherwise ship without any software bill of materials. This
 * reads the locked dependency graph and emits a deterministic CycloneDX 1.5
 * document, which makes dependency review and diffing possible for the one tree
 * the generic scanners cannot see.
 *
 * Usage:
 *   node scripts/generate-backend-sbom.mjs                 # stdout
 *   node scripts/generate-backend-sbom.mjs --output sbom.json
 *   node scripts/generate-backend-sbom.mjs --check         # validate the lockfile only
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_PATH = resolve(REPO_ROOT, "mops.lock");
const APP_REF = "pkg:generic/ovanite-backend";

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function parseArgs(argv) {
  const args = { output: null, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--check") args.check = true;
    else if (value === "--output") {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("--output requires a file path.");
      }
      args.output = next;
      index += 1;
    } else if (value.startsWith("--output=")) {
      const target = value.slice("--output=".length);
      if (!target) {
        throw new Error("--output= requires a non-empty file path.");
      }
      args.output = target;
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }
  return args;
}

function parseComponentKey(key) {
  const at = key.lastIndexOf("@");
  if (at <= 0) return null;
  const name = key.slice(0, at).trim();
  const version = key.slice(at + 1).trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return null;
  if (!/^[0-9][0-9A-Za-z.+-]*$/.test(version)) return null;
  return { name, version };
}

function normalizedDedupKey(parsed) {
  return `${parsed.name.toLowerCase()}@${parsed.version}`;
}

function computePackageDigest(fileHashes, packageKey) {
  if (fileHashes === undefined) return null;
  if (typeof fileHashes !== "object" || fileHashes === null || Array.isArray(fileHashes)) {
    throw new Error(`mops.lock hashes entry for ${packageKey} must be an object.`);
  }
  const entries = Object.keys(fileHashes)
    .sort(compareCodeUnits)
    .map((filePath) => {
      const digest = fileHashes[filePath];
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/i.test(digest)) {
        throw new Error(`mops.lock has a malformed SHA-256 hash for ${packageKey}:${filePath}.`);
      }
      return `${filePath}:${digest.toLowerCase()}`;
    });
  if (entries.length === 0) return null;
  return createHash("sha256").update(entries.join("\n")).digest("hex");
}

/** Deterministic UUID derived from the component set and hashes, so unchanged locks match. */
function serialNumber(seed) {
  const hash = createHash("sha256").update(seed).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function buildBackendSbom(lockText, { timestamp = new Date().toISOString() } = {}) {
  let lock;
  try {
    lock = JSON.parse(lockText);
  } catch (error) {
    throw new Error(`mops.lock is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  const graph = lock?.graph;
  if (typeof graph !== "object" || graph === null || Array.isArray(graph)) {
    throw new Error("mops.lock has no dependency graph; run `mops install` before generating an SBOM.");
  }

  if (lock?.hashes !== undefined && (typeof lock.hashes !== "object" || lock.hashes === null || Array.isArray(lock.hashes))) {
    throw new Error("mops.lock hashes field must be a JSON object when present.");
  }
  const lockHashes = lock?.hashes ?? {};
  if (lock?.deps !== undefined && (typeof lock.deps !== "object" || lock.deps === null || Array.isArray(lock.deps))) {
    throw new Error("mops.lock deps field must be a JSON object when present.");
  }
  const lockDeps = lock?.deps ?? {};

  const components = [];
  const seen = new Set();
  const refByNormalizedKey = new Map();
  const rawDepsByRef = new Map();

  for (const key of Object.keys(graph).sort(compareCodeUnits)) {
    const parsed = parseComponentKey(key);
    if (!parsed) {
      throw new Error(`Unparseable dependency key in mops.lock: ${key}`);
    }
    const dedupKey = normalizedDedupKey(parsed);
    if (seen.has(dedupKey)) {
      throw new Error(`Duplicate normalized dependency key in mops.lock: ${key}`);
    }
    seen.add(dedupKey);

    const bomRef = `pkg:mops/${encodeURIComponent(parsed.name.toLowerCase())}@${encodeURIComponent(parsed.version)}`;
    refByNormalizedKey.set(dedupKey, bomRef);

    const component = {
      type: "library",
      name: parsed.name,
      version: parsed.version,
      purl: bomRef,
      "bom-ref": bomRef,
    };
    const digest = computePackageDigest(lockHashes[key], key);
    if (digest) {
      component.hashes = [{ alg: "SHA-256", content: digest }];
    }
    components.push(component);

    const childMap = graph[key];
    if (typeof childMap !== "object" || childMap === null || Array.isArray(childMap)) {
      throw new Error(`mops.lock graph entry for ${key} must be a JSON object.`);
    }
    const children = Object.entries(childMap).map(([name, version]) => {
      if (typeof version !== "string" || !version.trim()) {
        throw new Error(`mops.lock graph entry for ${key} has an invalid version for ${name}.`);
      }
      return `${name.trim().toLowerCase()}@${version.trim()}`;
    });
    rawDepsByRef.set(bomRef, children);
  }

  components.sort(
    (left, right) =>
      compareCodeUnits(left.name, right.name) || compareCodeUnits(left.version, right.version),
  );

  if (components.length === 0) {
    throw new Error("Refusing to emit an empty backend SBOM; the lockfile graph is empty.");
  }

  const rootDependsOn = Object.entries(lockDeps)
    .map(([name, version]) => {
      if (typeof version !== "string" || !version.trim()) {
        throw new Error(`mops.lock deps entry for ${name} has an invalid version.`);
      }
      const targetKey = `${name.trim().toLowerCase()}@${version.trim()}`;
      const resolved = refByNormalizedKey.get(targetKey);
      if (!resolved) {
        throw new Error(`Unresolved root dependency edge in mops.lock: ${targetKey}`);
      }
      return resolved;
    })
    .sort(compareCodeUnits);

  const dependencies = [
    {
      ref: APP_REF,
      dependsOn: [...new Set(rootDependsOn)],
    },
    ...components.map((component) => {
      const ref = component["bom-ref"];
      const resolvedChildren = (rawDepsByRef.get(ref) ?? [])
        .map((childKey) => {
          const resolved = refByNormalizedKey.get(childKey);
          if (!resolved) {
            throw new Error(`Unresolved transitive dependency edge in mops.lock: ${ref} -> ${childKey}`);
          }
          return resolved;
        })
        .sort(compareCodeUnits);
      return {
        ref,
        dependsOn: [...new Set(resolvedChildren)],
      };
    }),
  ];

  const seed = [
    ...components.map((component) => {
      const hash = component.hashes?.[0]?.content ?? "";
      return `${component["bom-ref"]}:${hash}`;
    }),
    ...dependencies.map((edge) => `${edge.ref}->${edge.dependsOn.join(",")}`),
  ].join("\n");

  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serialNumber(seed),
    version: 1,
    metadata: {
      timestamp,
      tools: [
        {
          vendor: "Ovanite",
          name: "generate-backend-sbom",
          version: "1.1.0",
        },
      ],
      component: {
        type: "application",
        name: "ovanite-backend",
        "bom-ref": APP_REF,
      },
    },
    components,
    dependencies,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lockText = await readFile(LOCK_PATH, "utf8");
  const sbom = buildBackendSbom(lockText, args.check ? { timestamp: "1970-01-01T00:00:00.000Z" } : {});
  const serialized = `${JSON.stringify(sbom, null, 2)}\n`;

  if (args.check) {
    console.info(
      `Backend SBOM is valid: ${sbom.components.length} Mops components, ${sbom.dependencies.length} dependency nodes, serial ${sbom.serialNumber}.`,
    );
    return;
  }
  if (args.output) {
    await writeFile(args.output, serialized, "utf8");
    console.info(
      `Wrote ${sbom.components.length} Mops components to ${args.output}.`,
    );
    return;
  }
  process.stdout.write(serialized);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
