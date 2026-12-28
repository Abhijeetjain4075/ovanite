# Vercel runtime configuration

The Caffeine export's original `env.json` is a runtime contract that Caffeine normally injects when hosting the app. A Vercel static deployment does not perform that injection. The frontend build now generates `dist/env.json` from explicit build-time variables, while preserving `undefined` placeholders for settings that have not been verified.

## Public configuration variables

Set these under the Vercel project's Environment Variables only after the corresponding resources exist:

| Variable | Purpose | Required for current production? |
| --- | --- | --- |
| `OVANITE_BACKEND_HOST` | ICP API host, normally `https://icp-api.io` | No; generated as the ICP default for deployed builds |
| `OVANITE_BACKEND_CANISTER_ID` | Canonical principal of the deployed Ovanite backend canister; Vite maps this to the Caffeine SDK variable `CANISTER_ID_BACKEND` | Yes, before the app can use backend methods |
| `OVANITE_PUBLIC_FORMS_ENABLED` | Explicit release switch for public Contact/Waitlist data collection | No; defaults to closed. Set to `true` only after persistence, abuse controls, privacy handling, and end-to-end checks pass |
| `OVANITE_II_DERIVATION_ORIGIN` | Optional final Internet Identity derivation origin | Leave unset until the identity design is verified |
| `OVANITE_CAFFEINE_PROJECT_ID` | Caffeine project identifier used only by Caffeine-specific infrastructure | Do not set just because it was provided for the old hosted project |
| `OVANITE_STORAGE_GATEWAY_URL` | Storage gateway expected by the exported Caffeine object-storage adapter | Leave unset until independent storage compatibility is proven |

All values written to `env.json` are sent to browsers and must be treated as public. Never put passwords, private keys, API tokens, identity recovery material, or other secrets in these variables.

The build resolves `OVANITE_BACKEND_CANISTER_ID` and `CANISTER_ID_BACKEND` to a single value for both the generated public `env.json` and Caffeine's `useActor(createActor)` integration. If both are set manually, the build fails when they differ. Public intake has two possible backends. The default is the Ovanite intake service (`services/intake`): `intake_api_origin` in `env.json` is the endpoint the browser posts to. It defaults to the published service only when `VERCEL_ENV === "production"` (and is suppressed when `OVANITE_PUBLIC_FORMS_ENABLED="false"` acts as a kill-switch); preview and non-production builds fail closed (`"undefined"`) unless `OVANITE_INTAKE_API_ORIGIN` is explicitly set. A build without that key keeps contact, waitlist and participant intake closed. The alternative is the Caffeine canister path, which additionally requires `OVANITE_PUBLIC_FORMS_ENABLED=true`; a successful backend health check alone will not activate it. The flag defaults to false for production builds and must only be enabled after backend persistence, abuse controls, privacy handling, and end-to-end checks pass. The generator validates URL syntax, requires HTTPS for deployed builds, requires an origin-only Internet Identity derivation value, and validates the backend ID as a canonical IC principal. This is syntax validation only; it does not prove that a canister exists, has been deployed, has enough cycles, exposes the expected Candid interface, or is reachable.

## Fail-loud behaviour

A placeholder contract is no longer a silent degradation:

- `node src/frontend/scripts/verify-runtime-config.mjs` refuses the configuration
  and exits `1` unless `OVANITE_BACKEND_HOST` and `OVANITE_BACKEND_CANISTER_ID`
  resolve to a deployable value. CI proves both the refusal and the acceptance.
- `pnpm build` accepts `--require-deployable` so a release pipeline cannot write a
  non-deployable `dist/env.json` at all.
- At runtime `src/frontend/src/main.tsx` fetches `/env.json` before mounting. A
  placeholder, malformed or missing contract does not replace the public site with
  an operator checklist: the application still renders, every backend-dependent
  feature stays in its explicit closed/unavailable state, each problem is logged
  to the console, and `document.documentElement.dataset.runtimeMode` is set to
  `static` for monitoring. `runtimeConfigError` is reserved for a page that could
  not mount and is absent from a healthy (even unconfigured) deployment. Only a bootstrap that cannot mount at all shows a
  failure surface, and that surface is a neutral reload prompt carrying no
  environment, canister or configuration vocabulary. The build-time gates above
  remain the release control: a degraded production deployment is still a defect
  and the deploy must not happen.
- `node scripts/preflight-production.mjs` refuses a production deployment while the
  owner principal, canister id, backend host, or any required portal secret is
  missing. `--self-test` is what CI runs, and it must fail on this repository.

## Current release blockers

- No independently deployed mainnet backend canister ID has been verified/configured for this Vercel deployment.
- Vercel does not yet have a verified backend canister ID, so the actor intentionally remains unavailable and public forms remain hidden.
- Owner principal remains intentionally `null`; do not claim ownership from an email address or Caffeine project ID.
- The exported object-storage package still expects Caffeine-specific storage integration. Never guess its gateway URL.
- Contact/Waitlist forms stay closed until `OVANITE_PUBLIC_FORMS_ENABLED=true` is deliberately set after auth, storage, data persistence, abuse controls, privacy handling, and end-to-end checks pass.
- The Vercel flag controls only the UI. The Motoko canister separately uses `src/backend/lib/submission-policy.mo`, defaulting `publicSubmissionWritesEnabled` to `false`; direct canister calls are rejected until a reviewed backend release changes that policy after server-side abuse/rate controls and privacy protections pass.
- Participant intake stays closed until its separate identity, persistence, permissions, migrations, lifecycle, and security gates pass.

For the independent Motoko build and disposable local deployment test, see [PR #11: independent ICP backend build and deployment audit](https://github.com/Abhijeetjain4075/ovanite/pull/11).
