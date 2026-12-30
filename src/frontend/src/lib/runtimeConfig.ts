import { Principal } from "@icp-sdk/core/principal";

/**
 * Runtime configuration contract for the exported frontend.
 *
 * `env.json` is fetched by the browser after the bundle has already loaded, so
 * a bad deployment cannot be caught by the type system or the build alone.
 * Every value that reaches this module is public routing data; secrets must
 * never be placed here.
 *
 * The build side owns the authoritative writer (`scripts/generate-runtime-config.mjs`).
 * This module is the browser-side guard that turns a placeholder or malformed
 * runtime contract into a visible, actionable failure instead of a silently
 * backend-less application.
 */
export const RUNTIME_CONFIG_PATH = "/env.json";
export const RUNTIME_CONFIG_PLACEHOLDER = "undefined";

/**
 * Without these two values the application cannot reach the backend at all.
 * Everything else is optional and degrades explicitly.
 */
export const REQUIRED_DEPLOYED_KEYS = [
  "backend_host",
  "backend_canister_id",
] as const;

export const KNOWN_RUNTIME_CONFIG_KEYS = [
  "backend_host",
  "backend_canister_id",
  "project_id",
  "ii_derivation_origin",
  "storage_gateway_url",
  "intake_api_origin",
] as const;

export type RuntimeConfig = Record<string, string>;

function isPlaceholder(value: string): boolean {
  return value.trim().toLowerCase() === RUNTIME_CONFIG_PLACEHOLDER;
}

/**
 * Reads one optional string value. Returns `null` for an absent, blank or
 * placeholder entry, so callers never have to compare against "undefined".
 */
export function readRuntimeConfigValue(
  config: Record<string, unknown>,
  key: string,
): string | null {
  if (!Object.hasOwn(config, key)) return null;
  const value = config[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !isPlaceholder(trimmed) ? trimmed : null;
}

const readString = readRuntimeConfigValue;

/**
 * True when `value` is a canonical textual Internet Computer principal.
 * Shared by the startup guard and the backend-capability gate so both judge the
 * contract the same way.
 */
export function isCanonicalPrincipal(value: string): boolean {
  if (value === "aaaaa-aa" || value === "2vxsx-fae") return false;
  try {
    return Principal.fromText(value).toText() === value;
  } catch {
    return false;
  }
}

export function isHttpsOriginOnly(value: string): boolean {
  return describeHttpsUrl(value, "origin", { originOnly: true }) === null;
}

function describeHttpsUrl(
  value: string,
  key: string,
  options: { originOnly: boolean },
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return `${key} must be a valid absolute URL.`;
  }
  if (parsed.protocol !== "https:") {
    return `${key} must use HTTPS.`;
  }
  if (parsed.username || parsed.password) {
    return `${key} must not contain URL credentials.`;
  }
  const host = parsed.hostname.toLowerCase();
  if (host.includes("localhost") && host !== "localhost") {
    return `${key} must not use a hostname containing "localhost".`;
  }
  if (
    options.originOnly &&
    (parsed.origin !== value ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash)
  ) {
    return `${key} must be an origin only, such as https://icp-api.io.`;
  }
  return null;
}

/**
 * Returns human-readable problems, never throws. An empty array means the
 * served configuration is usable by a deployed build.
 */
export function findRuntimeConfigProblems(config: unknown): string[] {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return [`${RUNTIME_CONFIG_PATH} must contain a JSON object.`];
  }

  const record = config as Record<string, unknown>;
  const problems: string[] = [];

  for (const key of KNOWN_RUNTIME_CONFIG_KEYS) {
    if (Object.hasOwn(record, key) && typeof record[key] !== "string") {
      problems.push(`${key} must be a string.`);
    }
  }

  for (const key of REQUIRED_DEPLOYED_KEYS) {
    if (Object.hasOwn(record, key) && typeof record[key] !== "string") {
      continue;
    }
    if (readString(record, key) === null) {
      problems.push(
        `${key} is unset or still the build placeholder "${RUNTIME_CONFIG_PLACEHOLDER}"; the deployed bundle cannot reach the backend.`,
      );
    }
  }

  const backendHost = readString(record, "backend_host");
  if (backendHost) {
    const problem = describeHttpsUrl(backendHost, "backend_host", {
      originOnly: true,
    });
    if (problem) problems.push(problem);
  }

  const canisterId = readString(record, "backend_canister_id");
  if (canisterId && !isCanonicalPrincipal(canisterId)) {
    problems.push(
      "backend_canister_id must be a valid Internet Computer principal in its canonical lowercase textual form.",
    );
  }

  const derivationOrigin = readString(record, "ii_derivation_origin");
  if (derivationOrigin) {
    const problem = describeHttpsUrl(derivationOrigin, "ii_derivation_origin", {
      originOnly: true,
    });
    if (problem) problems.push(problem);
  }

  const storageGateway = readString(record, "storage_gateway_url");
  if (storageGateway) {
    const problem = describeHttpsUrl(storageGateway, "storage_gateway_url", {
      originOnly: false,
    });
    if (problem) problems.push(problem);
  }

  // Optional: when present it decides whether public intake is open, so a
  // malformed value must be reported rather than silently ignored.
  const intakeOrigin = readString(record, "intake_api_origin");
  if (intakeOrigin) {
    const problem = describeHttpsUrl(intakeOrigin, "intake_api_origin", {
      originOnly: true,
    });
    if (problem) problems.push(problem);
  }

  return problems;
}

/**
 * Fetches the runtime contract. Any transport or parsing failure is surfaced as
 * a thrown error so the caller can decide between a loud production failure and
 * a tolerated local-development warning.
 */
export async function loadRuntimeConfig(
  fetcher: typeof fetch = fetch,
): Promise<RuntimeConfig> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  let response: Response;
  try {
    response = await fetcher(RUNTIME_CONFIG_PATH, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new Error(
      `${RUNTIME_CONFIG_PATH} returned HTTP ${response.status} ${response.statusText}.`.trim(),
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error(`${RUNTIME_CONFIG_PATH} did not contain valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${RUNTIME_CONFIG_PATH} must contain a JSON object.`);
  }

  const record = parsed as Record<string, unknown>;
  for (const key of KNOWN_RUNTIME_CONFIG_KEYS) {
    if (Object.hasOwn(record, key) && typeof record[key] !== "string") {
      throw new Error(
        `${RUNTIME_CONFIG_PATH} field "${key}" must be a string.`,
      );
    }
  }

  const config: RuntimeConfig = Object.create(null) as RuntimeConfig;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string") config[key] = value;
  }
  return config;
}

/**
 * Local development deliberately runs without a deployed backend, so the
 * placeholder contract is only a warning there. Any other origin is a real
 * deployment and must be correct.
 */
export function isLocalRuntimeHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized.endsWith(".localhost")
  );
}
