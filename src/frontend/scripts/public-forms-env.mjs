/**
 * Public submissions require an explicit release switch independent of backend
 * reachability. A healthy backend alone is not enough evidence that persistence,
 * abuse controls, privacy handling, and support operations are production-ready.
 */
export function configurePublicFormsActivation(env = process.env) {
  const enabled =
    typeof env.OVANITE_PUBLIC_FORMS_ENABLED === "string" &&
    env.OVANITE_PUBLIC_FORMS_ENABLED.trim().toLowerCase() === "true";

  // Vite exposes VITE_* values to the browser bundle. This helper defaults
  // VITE_PUBLIC_FORMS_ENABLED to "false" unless explicitly set to "true";
  // generate-runtime-config.mjs separately defaults intake_api_origin on
  // VERCEL_ENV=production unless OVANITE_PUBLIC_FORMS_ENABLED is "false".
  env.VITE_PUBLIC_FORMS_ENABLED = enabled ? "true" : "false";
  return enabled;
}
