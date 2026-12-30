#!/usr/bin/env node
/**
 * Production preflight.
 *
 * Refuses a production deployment unless the release-critical values that only
 * the owner can supply are actually present. It reads the repository's real
 * sources (the Motoko owner constant and the frontend runtime contract), so a
 * green local build cannot quietly stand in for a configured deployment.
 *
 * Usage:
 *   node scripts/preflight-production.mjs            # gate for a real deploy
 *   node scripts/preflight-production.mjs --self-test
 *   node scripts/preflight-production.mjs --strict   # warnings become failures
 *   node scripts/preflight-production.mjs --no-portal
 *
 * `--self-test` is what CI runs: it proves the gate is armed by requiring the
 * current unconfigured repository to be refused. It exits non-zero if the
 * preflight would allow a deployment.
 */
import { readFile } from "node:fs/promises";
import net from "node:net";
import { Principal } from "@icp-sdk/core/principal";
import { isDisallowedIp } from "./load-test.mjs";
import {
  buildRuntimeConfig,
  describeDeployabilityWarnings,
  findDeployabilityProblems,
} from "../src/frontend/scripts/generate-runtime-config.mjs";

const ALLOWED_FLAGS = new Set(["--strict", "--self-test", "--no-portal", "--help", "-h"]);
const rawArgs = process.argv.slice(2);
for (const flag of rawArgs) {
  if (!ALLOWED_FLAGS.has(flag)) {
    console.error(`Unknown argument: ${flag}\nUsage: node scripts/preflight-production.mjs [--strict] [--self-test] [--no-portal]`);
    process.exit(1);
  }
}
const args = new Set(rawArgs);
if (args.has("--help") || args.has("-h")) {
  console.info("Usage: node scripts/preflight-production.mjs [--strict] [--self-test] [--no-portal]");
  process.exit(0);
}
const strict = args.has("--strict");
const selfTest = args.has("--self-test");
const includePortal = !args.has("--no-portal");

const OWNER_SOURCE = "src/backend/lib/admin.mo";
const CONTENT_SEED_SOURCE = "src/backend/main.mo";

/** @type {{id: string, level: "pass"|"warn"|"fail", detail: string}[]} */
const results = [];

function record(id, level, detail) {
  results.push({ id, level, detail });
}

function pass(id, detail = "ok") {
  record(id, "pass", detail);
}

function warn(id, detail) {
  record(id, "warn", detail);
}

function fail(id, detail) {
  record(id, "fail", detail);
}

function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Strips Motoko line (`//`) and nested/non-nested block (`slash-star ... star-slash`)
 * comments while preserving double-quoted string literals so commented-out
 * constants cannot fool static source checks.
 */
function stripMotokoComments(source) {
  let out = "";
  let inString = false;
  let blockDepth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (blockDepth > 0) {
      if (ch === "/" && next === "*") {
        blockDepth += 1;
        i += 1;
      } else if (ch === "*" && next === "/") {
        blockDepth -= 1;
        i += 1;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      if (i < source.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      blockDepth = 1;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }
  return out;
}

function isPlaceholderHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (["localhost", "host", "db"].includes(host)) return true;
  if (net.isIP(host) && isDisallowedIp(host, { allowLoopback: false })) return true;
  if (/\.(invalid|test|example|local|localhost)$/.test(host)) return true;
  if (["example.com", "example.org", "example.net"].includes(host)) return true;
  return false;
}

function hasSufficientSecretEntropy(secret) {
  if (secret.length < 32) return false;
  const unique = new Set(secret).size;
  if (unique < 12) return false;
  if (/^(.{1,8})\1+$/.test(secret)) return false;
  return true;
}

function hasTlsDatabaseParam(databaseUrl) {
  const params = databaseUrl.searchParams;
  const sslAcceptValues = params.getAll("sslaccept").map(v => v.trim().toLowerCase());
  const sslModeValues = [...params.getAll("ssl-mode"), ...params.getAll("sslmode")].map(v => v.trim().toLowerCase());
  const sslValues = params.getAll("ssl").map(v => v.trim());

  if (sslAcceptValues.length > 1 || sslModeValues.length > 1 || sslValues.length > 1) {
    return false;
  }

  const sslAccept = sslAcceptValues[0] ?? "";
  if (sslAccept && sslAccept !== "strict") return false;

  const sslMode = sslModeValues[0] ?? "";
  const validSslMode = sslMode === "required" || sslMode === "require" || sslMode === "verify_identity" || sslMode === "verify-full";
  if (sslMode && !validSslMode) return false;

  let validSsl = false;
  if (sslValues.length === 1) {
    const ssl = sslValues[0];
    const sslLower = ssl.toLowerCase();
    if (sslLower === "false" || sslLower === "0" || sslLower === "disabled" || sslLower === "") {
      return false;
    }
    if (ssl.startsWith("{")) {
      try {
        const parsed = JSON.parse(ssl);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        for (const [key, val] of Object.entries(parsed)) {
          if (key.toLowerCase() === "rejectunauthorized" && val !== true) return false;
        }
        validSsl = true;
      } catch {
        return false;
      }
    } else if (sslLower === "true" || sslLower === "1" || sslLower === "required") {
      validSsl = true;
    } else {
      return false;
    }
  }

  return validSsl || validSslMode || sslAccept === "strict";
}

function isCanonicalPrincipal(value) {
  if (value === "2vxsx-fae" || value === "aaaaa-aa") {
    return false;
  }
  try {
    return Principal.fromText(value).toText() === value;
  } catch {
    return false;
  }
}

function checkFrontendRuntimeConfig() {
  const id = "frontend.runtime-config";
  let config;
  try {
    config = buildRuntimeConfig(process.env);
  } catch (error) {
    fail(id, describe(error));
    return;
  }
  const problems = [...findDeployabilityProblems(config)];
  for (const field of ["backend_host", "ii_derivation_origin", "storage_gateway_url", "intake_api_origin"]) {
    const raw = config[field];
    if (typeof raw !== "string" || !raw || raw === "undefined") continue;
    try {
      const parsed = new URL(raw);
      if (isPlaceholderHost(parsed.hostname)) {
        problems.push(`${field} must not target localhost, a private IP, or a placeholder host`);
      }
    } catch {
      // Handled by findDeployabilityProblems.
    }
  }
  if (problems.length > 0) {
    fail(id, problems.join(" | "));
  } else {
    pass(id, `deployable; canister ${config.backend_canister_id}`);
  }
  for (const warning of describeDeployabilityWarnings(config)) {
    warn(`${id}.optional`, warning);
  }
}

async function readSource(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${describe(error)}`);
  }
}

async function checkOwnerPrincipal() {
  const id = "backend.owner-principal";
  let source;
  try {
    source = stripMotokoComments(await readSource(OWNER_SOURCE));
  } catch (error) {
    fail(id, describe(error));
    return;
  }

  const match = source.match(
    /public let ownerPrincipalText\s*:\s*\?Text\s*=\s*([^;]+);/,
  );
  if (!match) {
    fail(
      id,
      `${OWNER_SOURCE} no longer declares ownerPrincipalText; update this preflight to match the source.`,
    );
    return;
  }

  const declared = match[1].trim();
  const envPrincipal = (process.env.OVANITE_OWNER_PRINCIPAL ?? "").trim();
  if (declared === "null") {
    fail(
      id,
      `ownerPrincipalText is null in ${OWNER_SOURCE}: no owner can ever claim the backend. Set it to the owner's verified Internet Identity principal before deploying.`,
    );
    return;
  }

  const literal = declared.match(/^\?"([^"]*)"$/);
  if (!literal) {
    fail(id, `ownerPrincipalText must be a string literal or null, found: ${declared}`);
    return;
  }
  const principal = literal[1];
  if (!principal) {
    fail(id, "ownerPrincipalText is the empty string, which disables owner bootstrap.");
    return;
  }
  if (!isCanonicalPrincipal(principal)) {
    fail(id, `ownerPrincipalText is not a canonical IC principal: ${principal}`);
    return;
  }
  if (principal === "aaaaa-aa" || principal === "2vxsx-fae") {
    fail(id, `ownerPrincipalText must not be the reserved IC pseudo-principal ${principal}.`);
    return;
  }
  if (envPrincipal && envPrincipal !== principal) {
    fail(
      id,
      "OVANITE_OWNER_PRINCIPAL does not match ownerPrincipalText in the Motoko source.",
    );
    return;
  }
  pass(id, "owner bootstrap is configured");
}

async function checkLegalCopy() {
  const id = "content.legal-copy";
  let source;
  try {
    source = stripMotokoComments(await readSource(CONTENT_SEED_SOURCE));
  } catch (error) {
    fail(id, describe(error));
    return;
  }
  const nullSeeds = [
    ["privacyBody", /privacyBody\s*=\s*null/],
    ["termsBody", /termsBody\s*=\s*null/],
  ].filter(([, pattern]) => pattern.test(source));
  if (nullSeeds.length > 0) {
    warn(
      id,
      `${nullSeeds.map(([name]) => name).join(" and ")} are seeded as null: publish reviewed legal copy through the admin surface before a public launch.`,
    );
    return;
  }
  pass(id, "legal copy is seeded");
}

function checkPortalRuntimeConfig() {
  const id = "portal.runtime-config";
  const env = process.env;
  const clean = (value) => (typeof value === "string" ? value.trim() : "");
  const missing = [];
  if (!clean(env.MANUS_PROJECT_ID)) missing.push("MANUS_PROJECT_ID");
  if (!clean(env.OWNER_OPEN_ID)) missing.push("OWNER_OPEN_ID");

  const jwtSecret = clean(env.MANUS_JWT_SECRET);
  if (jwtSecret.length < 32) {
    missing.push("MANUS_JWT_SECRET (at least 32 characters)");
  } else if (!hasSufficientSecretEntropy(jwtSecret)) {
    missing.push("MANUS_JWT_SECRET (low entropy or repeated pattern)");
  }

  try {
    const oauth = new URL(clean(env.MANUS_OAUTH_API_URL));
    if (
      oauth.protocol !== "https:" ||
      oauth.username ||
      oauth.password ||
      isPlaceholderHost(oauth.hostname)
    ) {
      missing.push("MANUS_OAUTH_API_URL (non-local HTTPS URL without credentials)");
    }
  } catch {
    missing.push("MANUS_OAUTH_API_URL (absolute HTTPS URL)");
  }

  try {
    const database = new URL(clean(env.DATABASE_URL));
    if (
      !["mysql:", "mysql2:"].includes(database.protocol) ||
      !database.hostname ||
      !database.pathname.replace(/^\//, "")
    ) {
      missing.push("DATABASE_URL (mysql:// URL with host and database name)");
    } else if (isPlaceholderHost(database.hostname)) {
      missing.push("DATABASE_URL (must not point to localhost or a placeholder host)");
    } else if (!hasTlsDatabaseParam(database)) {
      missing.push("DATABASE_URL (must enforce TLS, e.g. ?ssl-mode=REQUIRED or ?ssl=true)");
    }
  } catch {
    missing.push("DATABASE_URL (mysql:// URL)");
  }

  if (missing.length > 0) {
    fail(id, `portal is not deployable; missing/invalid: ${missing.join(", ")}`);
  } else {
    pass(id, "portal runtime configuration is complete");
  }

  // Optional/feature-gated portal vars: warn when unset, validate basic safety when set.
  const metricsToken = clean(env.METRICS_TOKEN);
  if (!metricsToken) {
    warn(`${id}.metrics`, "METRICS_TOKEN is unset; /api/metrics stays disabled (404).");
  } else if (!hasSufficientSecretEntropy(metricsToken)) {
    fail(`${id}.metrics`, "METRICS_TOKEN is short or low-entropy; generate at least 32 random characters.");
  }

  const assessmentVars = [
    "OVANITE_GITHUB_ACTIONS_TOKEN",
    "OVANITE_ASSESSMENT_CALLBACK_SECRET",
    "OVANITE_ASSESSMENT_PORTAL_BASE_URL",
    "OVANITE_ASSESSMENT_PORTAL_ALLOWED_HOST",
  ];
  const presentAssessment = assessmentVars.filter((name) => Boolean(clean(env[name])));
  if (presentAssessment.length === 0) {
    warn(`${id}.assessment`, "static-assessment integration variables are unset; automated dispatch stays disabled.");
  } else if (presentAssessment.length < assessmentVars.length) {
    const missingAssessment = assessmentVars.filter((name) => !clean(env[name]));
    fail(`${id}.assessment`, `partial static-assessment configuration; missing: ${missingAssessment.join(", ")}`);
  } else if (!hasSufficientSecretEntropy(clean(env.OVANITE_ASSESSMENT_CALLBACK_SECRET))) {
    fail(`${id}.assessment`, "OVANITE_ASSESSMENT_CALLBACK_SECRET is short or low-entropy.");
  } else {
    try {
      const base = new URL(clean(env.OVANITE_ASSESSMENT_PORTAL_BASE_URL));
      const allowedHost = clean(env.OVANITE_ASSESSMENT_PORTAL_ALLOWED_HOST).toLowerCase().replace(/\.$/, "");
      if (
        base.protocol !== "https:" ||
        base.username ||
        base.password ||
        (base.pathname !== "/" && base.pathname !== "") ||
        base.search ||
        base.hash ||
        base.hostname.toLowerCase().replace(/\.$/, "") !== allowedHost ||
        isPlaceholderHost(base.hostname)
      ) {
        fail(`${id}.assessment`, "OVANITE_ASSESSMENT_PORTAL_BASE_URL must be a non-local HTTPS origin (no path, query, fragment, or credentials) matching OVANITE_ASSESSMENT_PORTAL_ALLOWED_HOST.");
      }
    } catch {
      fail(`${id}.assessment`, "OVANITE_ASSESSMENT_PORTAL_BASE_URL must be an absolute HTTPS URL.");
    }
  }

  if (!clean(env.RELEASE) && !clean(env.GIT_SHA)) {
    warn(`${id}.observability`, "RELEASE / GIT_SHA is unset; logs and metrics report release=unknown.");
  }
}

async function run() {
  checkFrontendRuntimeConfig();
  await checkOwnerPrincipal();
  await checkLegalCopy();
  if (includePortal) checkPortalRuntimeConfig();
}

function report() {
  const width = Math.max(...results.map(({ id }) => id.length));
  for (const { id, level, detail } of results) {
    const label = level.toUpperCase();
    console.info(`${label.padEnd(4)}  ${id.padEnd(width)}  ${detail}`);
  }
}

const blocking = () =>
  results.filter(({ level }) => level === "fail" || (strict && level === "warn"));

await run();
report();

const failures = blocking();
const warnings = results.filter(({ level }) => level === "warn");

if (selfTest) {
  const required = [
    "backend.owner-principal",
    "frontend.runtime-config",
    includePortal ? "portal.runtime-config" : null,
  ].filter(Boolean);
  const failedIds = new Set(failures.map(({ id }) => id));
  const missingGates = required.filter((id) => !failedIds.has(id));

  if (failures.length === 0) {
    console.error(
      "PREFLIGHT SELF-TEST FAILED: this repository currently looks deployable, so the self-test cannot prove the gate is armed. Run the preflight normally for a real deployment.",
    );
    process.exit(1);
  }
  if (missingGates.length > 0) {
    console.error(
      `PREFLIGHT SELF-TEST FAILED: expected these gates to refuse the unconfigured repository: ${missingGates.join(", ")}`,
    );
    process.exit(1);
  }
  console.info(
    `Preflight self-test passed: ${failures.length} gate(s) refuse this unconfigured repository as intended.`,
  );
  process.exit(0);
}

if (failures.length > 0) {
  console.error(
    `\nPreflight failed: ${failures.length} blocking gate(s), ${warnings.length} warning(s). Do not deploy.`,
  );
  process.exit(1);
}

console.info(
  `\nPreflight passed with ${warnings.length} warning(s). Configuration is present; deployment, migration and post-deploy checks still follow the runbook.`,
);
