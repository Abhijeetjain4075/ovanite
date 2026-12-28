import {
  RUNTIME_CONFIG_PLACEHOLDER,
  type RuntimeConfig,
  findRuntimeConfigProblems,
  isCanonicalPrincipal,
  isHttpsOriginOnly,
  readRuntimeConfigValue,
} from "./runtimeConfig";

/**
 * The runtime contract is fetched once by `main.tsx` before the application
 * mounts. Optional values (the intake endpoint) have to be readable from
 * ordinary components, and they never change during a page's lifetime, so a
 * small module-level store is the whole requirement: no context, no re-render.
 */
let current: RuntimeConfig = {};

export function setRuntimeConfig(config: RuntimeConfig): void {
  current = config;
}

export function getRuntimeConfig(): RuntimeConfig {
  return current;
}

/**
 * Absolute origin of the intake service, or `null` when this build has no
 * intake backend (development, preview, or a deployment that has not been
 * configured). Callers must treat `null` as "intake closed".
 */
export function intakeApiOrigin(): string | null {
  const value = readRuntimeConfigValue(current, "intake_api_origin");
  if (!value) return null;
  if (!isHttpsOriginOnly(value)) return null;
  return value;
}

export const INTAKE_UNCONFIGURED = RUNTIME_CONFIG_PLACEHOLDER;

/**
 * True only when this deployment names both a canonical canister principal and
 * a valid origin-only HTTPS backend host, with no fatal backend config errors.
 */
export function isBackendConfigured(): boolean {
  const canisterId = readRuntimeConfigValue(current, "backend_canister_id");
  const backendHost = readRuntimeConfigValue(current, "backend_host");
  if (!canisterId || !backendHost) return false;
  if (!isCanonicalPrincipal(canisterId) || !isHttpsOriginOnly(backendHost)) {
    return false;
  }
  const problems = findRuntimeConfigProblems(current);
  return !problems.some(
    (problem) =>
      problem.startsWith("backend_host") ||
      problem.startsWith("backend_canister_id"),
  );
}
