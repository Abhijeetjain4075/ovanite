# Production readiness

This document is the release gate, not a marketing page. It records what the
repository can prove today, what it cannot, and who has to supply the difference.

Status is deliberately blunt: a green CI run proves the code and its gates, never
that a service is deployed, financed, monitored or lawful.

## Evidence table

| Area | Status | Evidence |
| --- | --- | --- |
| Backend type checking, lint, stable-state compatibility | Ready (IR checks enabled) | `mops check backend` (no `-no-check-ir`), `mops build backend`, and PocketIC 15.0.0 (`test/pocketic/backend.test.ts`); note upstream `caffeineai-object-storage@0.1.2` findings in `docs/backend-deployment-audit.md` |
| Backend contract parity (DID ↔ generated IDL ↔ actor wrapper, names and query/update modes) | Ready | `scripts/verify-backend-contract-parity.mjs` (48 Candid methods, enum/variant parity verified) |
| Backend authorization behaviour (owner, editor, viewer, OQL leakage, link sanitization) | Ready | Live PocketIC 15.0.0 negative/positive suite (`11/11` tests) plus disposable local ICP network lane |
| Backend deployment to a real network | **Not done** | No funded canister; `ownerPrincipalText` is still `null` |
| Frontend typecheck, lint, unit tests, production build | Ready | `src/frontend` `typecheck`, `biome check src`, `vitest` (217 tests), `node --test` (22 tests), and `vite build` pass; `vercel.json` valid JSON with security headers |
| Frontend runtime configuration fails loudly | Ready | `src/frontend/src/lib/runtimeConfig*.ts`, console error + visible panel on a deployed origin; `intake_api_origin` defaults only on `VERCEL_ENV=production` |
| Frontend deployability gate | Ready | `node src/frontend/scripts/verify-runtime-config.mjs` (release gates workflow verifies both refusal and acceptance) |
| Frontend SEO, GEO, AEO metadata | Ready (technical); rankings are owner/measured | Per-route canonical/robots/Open Graph/Twitter metadata, first-party 1200×630 share image, `Organization`/`WebSite`/`FAQPage`/`BreadcrumbList` JSON-LD, canonical sitemap, robots, and `llms.txt` materialized from `PUBLIC_ORIGIN` — `PageMeta`, `Breadcrumbs`, `prepare-public-assets.mjs` and tests. Ranking #1 on any platform cannot be guaranteed from code; it depends on indexing, content, links, and measurement |
| Production preflight (owner principal, canister id, backend host, portal secrets) | Ready and armed | `node scripts/preflight-production.mjs --self-test` |
| Participant portal typecheck, unit tests, build | Ready (hardened) | `pnpm check`, `pnpm test` (164 tests), and `pnpm build` pass with dead template code removed and previously flagged HIGH CVEs eliminated (`mysql2@3.27.0`, unused `streamdown`/`dompurify`/`parse5` removed) |
| Portal assessment stale-run recovery and operator controls | Ready | `server/portal/assessmentRecovery.ts`, recovery/cancel procedures and admin UI controls; `assessmentRecovery.test.ts`; exact activation steps below |
| Isolated Opengrep/Gitleaks candidate pass | Ready (workflow) | `.github/workflows/candidate-static-assessment.yml` `deep-pattern-scan` job; SHA-256-verified Opengrep `2.2.0` and Gitleaks `8.30.1` with trusted `.github/assessment/opengrep-rules.yml`, candidate ignore-file deletion, no callback secret, sanitized findings only |
| Portal API rate limiting (in-process defence-in-depth) | Ready (code) | `server/_core/rateLimit.ts` covers every `/api/` surface with bounded sliding windows; unit and HTTP tests; persistent edge/gateway limit is owner-only below |
| Dependency, secret and configuration scanning | Ready | `security.yml`, Trivy `vuln,secret,misconfig` for all six trees (`root`, `frontend`, `backend`, `participant-portal`, `intake`, `scripts`), HIGH/CRITICAL, `ignore-unfixed` |
| Repository secret and forbidden-path scan (tracked, history, credential shapes) | Ready | `security.yml` `secret-scan` job runs `scripts/scan-secrets.mjs` over full git history and its tests |
| Intake service (forms and careers) | Hardened; mirror inactive in prod | 176/176 tests pass, 18/18 `sites.deploy.json` parity. Dedicated `ADMIN_TOTP_SECRET` required unless `ALLOW_TOKEN_DERIVED_TOTP=1`. Production site `ovanite-intake-gn5iks.freebuff.site` reports `mirror: not_configured` until `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set |
| SBOM | Ready | CycloneDX artefacts for all six trees (plus Mops SBOM for `backend`), weekly rescan |
| Structured error tracking | Ready (code) | `server/_core/errorTracking.ts`; needs `RELEASE` and optionally `ERROR_WEBHOOK_URL` |
| Metrics | Ready (code) | `/api/metrics` with bearer token; hidden without `METRICS_TOKEN` |
| Browser E2E smoke | Ready | `src/frontend/e2e/smoke.spec.ts` against `vite preview` |
| Load test harness | Ready (harness only) | `scripts/load-test.mjs` blocks private/loopback/metadata IPs (including IPv4-mapped/hex/octal/decimal encodings); no target has been measured |
| Backup and retention | Tooling ready; scheduled backups skipped/unarmed | `scripts/portal-backup.mjs` dump/verify + `portal-backup.test.mjs`; opt-in `.github/workflows/portal-backup.yml` (workflow currently reports `success` with both backup jobs skipped until secrets/vars are configured) |
| Alerting | Code and workflow ready; skipped/unarmed | `scripts/check-portal-alerts.mjs` + `check-portal-alerts.test.mjs`; scheduled `.github/workflows/portal-alerting.yml` (skipped until variables/secrets and a live portal exist) |
| Legal copy | **Not done** | `privacyBody` / `termsBody` still seed `null` |
| Branch protection, Dependabot, stale workflows & legacy branches | **Not done** | Repository settings/history (outside code): enable `main` protection and Dependabot, delete 3 stale active workflows (`motoko-backend-quality.yml`, `ovanite-frontend-quality.yml`, `participant-portal-dependency-refresh.yml`), and prune 38 legacy branches containing `ovanite_repository_audit.pdf` |
| Production deployment | **Not done** | Blocked on owner inputs below |

## Gates and what they refuse

| Command | CI workflow | Refuses |
| --- | --- | --- |
| `node scripts/preflight-production.mjs` | `release-gates.yml` (self-test) | A deploy where the Motoko owner principal is `null`/invalid, the frontend runtime config still holds placeholders, or a required portal secret is missing |
| `node src/frontend/scripts/verify-runtime-config.mjs` | `release-gates.yml` | Publishing a bundle whose `env.json` cannot reach a backend |
| `pnpm --dir src/frontend build` with `--require-deployable` | release pipelines | Writing a non-deployable `dist/env.json` |
| `node scripts/generate-backend-sbom.mjs --check` | `security.yml`, `release-gates.yml` | An empty or unparseable Mops lockfile graph |
| `node scripts/load-test.mjs …` | `load-test.yml` (manual) | A target that breaches p95 or error-rate objectives; the lane refuses a non-HTTPS target |
| `pnpm --dir src/frontend exec playwright test` | `frontend-quality.yml` | A broken bundle, routing regression, or runtime-config failure |
| Trivy scans | `security.yml` | HIGH/CRITICAL vulnerable dependency, committed secret, or insecure configuration |
| `node scripts/scan-secrets.mjs` | `security.yml` (`secret-scan`) | A forbidden path or credential-shaped string in any tracked file or git history, or a known secret value in any commit |

`--self-test` is the important one: CI asserts that the preflight **refuses** the
current unconfigured repository. A gate that cannot fail is not a gate.

## Owner-only inputs still required

1. **Owner Internet Identity principal** — the canonical textual principal to put
   in `src/backend/lib/admin.mo` (`ownerPrincipalText`). Without it, ownership can
   never be claimed and the admin surface stays inert.
2. **Backend canister id and funding** — the deployed canister principal for
   `OVANITE_BACKEND_CANISTER_ID`, plus cycles and controller custody.
3. **Runtime origin** — the final public origin(s) for `OVANITE_II_DERIVATION_ORIGIN`
   and any additional frontend origins the backend must allow.
4. **Portal secrets** — `DATABASE_URL` (managed MySQL with backups), `MANUS_PROJECT_ID`,
   `OWNER_OPEN_ID`, `MANUS_JWT_SECRET` (≥32 chars), `MANUS_OAUTH_API_URL`, and the
   optional `METRICS_TOKEN`, `ERROR_WEBHOOK_URL`, `RELEASE`.
5. **Legal copy** — reviewed privacy policy and terms, published through the admin
   surface.
6. **Operational services** — alerting variables/secrets (and optionally a
   metrics backend or paging service), a private encrypted backup destination
   with retention, and an edge/gateway rate limit. Exact steps are in the
   sections below.
7. **Repository governance** — required checks on `main`, owner-only approval, and
   secret scanning. These are settings, not files.
8. **Intake Supabase mirror secrets** — `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` in the production intake Worker. Without them the
   off-host copy is inactive. See the next section.

## Intake Supabase mirror secrets (production)

The intake Worker mirrors submissions to Supabase only when both
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are present in its deployed
environment. A half-configured pair is ignored and logged as
`intake_mirror_config_incomplete`; the service keeps working without a copy.

Current production state (2026-12-22): the production intake site binds `DB`,
`FILES`, `INTAKE_ADMIN_TOKEN` and `RATE_SALT` only. The mirror is **not active**
until the owner adds the two secrets.

Owner setup steps:

1. Create (or open) the Supabase project. Apply
   `services/intake/supabase/001_intake_mirror.sql` and then
   `services/intake/supabase/002_intake_review.sql` once in the SQL editor. Both
   are idempotent; `001` also creates the private `intake-attachments` bucket.
2. Copy the project URL (`https://<project-ref>.supabase.co`) and the
   `service_role` key from the Supabase dashboard (Project Settings → API). The
   service-role key bypasses RLS: keep it server-side only.
3. Add both values to the **production** environment of the intake site
   (`17eabd31-52d9-4f99-9329-c0846adba139`) through the Sites panel
   (production → Secrets), or with the Sites secret tool from a local file that
   is never committed. Secret names: `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY`. Optional: `SUPABASE_BUCKET` (default
   `intake-attachments`), `SUPABASE_MIRROR_QUOTA_BYTES` (default 800 MiB),
   `SUPABASE_MIRROR=off` to pause copying.
4. Deploy the intake service so the new bindings attach.
5. Verify with the operator token: `GET /api/status` must report
   `mirror.configured: true` and `mirror.reachable: true` (see
   `services/intake/README.md` for the `--status` command).
6. Backfill existing records and objects once with
   `node services/intake/scripts/export-submissions.mjs --sync`, then confirm
   `--status` reports `pending: 0`.

Never put either value in chat, a commit, `env.json`, the frontend bundle or a
shell command line. Only the secret names are documented here.

## Portal alerting configuration (owner only)

Implemented in the repository, blocked only on the deployed portal URL and
credentials. Exact steps are also in `docs/operations/observability.md`.

1. Deploy the portal and set `METRICS_TOKEN` on it (`openssl rand -base64 48`, at
   least 32 characters). Confirm `GET /api/metrics` returns `200` with
   `Authorization: Bearer <token>` and a wrong or missing token returns `401`/`404`.
2. In `Abhijeetjain4075/ovanite` → Settings → Secrets and variables → Actions:
   - variables: `OVANITE_PORTAL_ALERTING_ENABLED=true` and
     `OVANITE_PORTAL_BASE_URL=https://<portal-host>` (origin only);
   - secrets: `OVANITE_PORTAL_METRICS_TOKEN` (same value as the portal),
     optional `OVANITE_ALERT_WEBHOOK_URL` (HTTPS URL without credentials;
     receives a Slack-compatible JSON body with `text`, `alerts`, `source`).
3. Verify manually: run the **Portal alerting** workflow (`.github/workflows/portal-alerting.yml`)
   or run `node scripts/check-portal-alerts.mjs` with `PORTAL_BASE_URL` and
   `PORTAL_METRICS_TOKEN` in the environment. Exit `0` is healthy, `2` means an
   alert fired, `1` is a configuration error. Prove failure detection by using a
   wrong token (expect `metrics_unavailable`) and by stopping the portal (expect
   `liveness_failed`/`readiness_failed`).
4. Remove `OVANITE_PORTAL_ALERTING_ENABLED` to pause. Scheduled workflows are
   disabled after 60 days without a repository commit; re-enable in Actions.

**Blocked:** no portal origin, `METRICS_TOKEN`, webhook, or paging backend is
provisioned. No Prometheus/Alertmanager is required for the built-in check; if
paging beyond failed workflow notifications and the webhook is required, the
owner must provision that backend.

## Portal and intake backup configuration (owner only)

Implemented in `scripts/portal-backup.mjs`, its tests, and the opt-in
`.github/workflows/portal-backup.yml`. Full runbook:
`docs/operations/backup-and-retention.md`.

1. Provision managed MySQL with automated snapshots and point-in-time recovery.
   Apply migrations `0000`–`0005`. Use a least-privilege backup user if possible.
2. Provision a private S3-compatible destination bucket in a different account
   or region: versioning on, default encryption on (SSE-S3 or KMS), public
   access blocked, 90-day lifecycle rule.
3. Set repository variables: `OVANITE_BACKUP_S3_BUCKET`,
   `OVANITE_BACKUP_AWS_REGION`, optional `OVANITE_BACKUP_S3_PREFIX`, and enable
   `OVANITE_PORTAL_BACKUP_ENABLED=true` and/or
   `OVANITE_INTAKE_BACKUP_ENABLED=true`.
4. Set repository secrets: `OVANITE_PORTAL_DATABASE_URL`,
   `OVANITE_BACKUP_AWS_ACCESS_KEY_ID`,
   `OVANITE_BACKUP_AWS_SECRET_ACCESS_KEY`, and `INTAKE_ADMIN_TOKEN` for the
   intake job.
5. Verify manually: run the **Portal and intake backups** workflow. Download the
   uploaded archive and run
   `node scripts/portal-backup.mjs verify <downloaded.sql.gz>`; it must exit `0`.
   Then perform the restore drill in the runbook against a disposable MySQL
   instance (checksum, gunzip/mysql restore, `db:migrate` reports no pending
   migrations, `/api/health/ready` returns `200`, row counts match, audit chain
   verifies). Record the drill result, duration, and object key.
6. Local dump/verify also works by hand:
   `DATABASE_URL=… node scripts/portal-backup.mjs dump --out portal-<stamp>.sql.gz`.
   The tool never prints the URL or password and removes a dump that fails
   verification.

**Blocked:** no managed portal database, no `DATABASE_URL`, no private bucket or
AWS credentials exist yet; no production backup or restore drill has run.
Provider snapshots and point-in-time recovery remain mandatory.

## Persistent API edge rate limit (owner only)

The portal already limits every `/api/` surface in-process by client address
(`callback`, `auth`, `read`, `write` classes; `/api/health/live` exempt). That
limiter is memory-only per process and cannot protect multiple replicas or the
hosting edge. Configure the persistent limit at the hosting gateway/CDN:

1. Put the portal behind a gateway/CDN that supports per-client request rate
   limits (for example provider WAF/rate-limit rules or a reverse proxy).
2. Apply distinct limits to `/api/*` (and `/manus-storage/*` if proxied), with a
   tighter limit for `/api/oauth/*` and `/api/trpc/*` write methods, and a
   separate allowance for `/api/assessment/callback` (it is authenticated by a
   bearer secret, so do not block GitHub-hosted runner egress by IP).
3. Return `429` with `Retry-After`; keep `/api/health/live` reachable for
   orchestrator liveness checks.
4. Set portal environment `TRUST_PROXY_HOPS` to the exact number of trusted proxy
   hops in front of Node (normally `1`) so the in-process limiter keys on the
   real client address. Never set it higher than the trusted chain; test that a
   spoofed `X-Forwarded-For` does not change the limit bucket.
5. Verify: burst more requests than the configured limit from one client with
   `curl` (expect `429` and `Retry-After`), confirm a different client is not
   blocked, confirm `/api/health/live` stays `200`, and check the portal's
   `/api/metrics` still counts rejected requests.

**Blocked:** portal hosting/gateway is not deployed and the owner has not chosen
a provider or limits. The repository cannot provision this from code.

## Portal static-assessment live activation (owner only)

Code, migrations, workflow, callback validation, and stale-run recovery are in the repository (`apps/participant-portal/TODO.md` records the evidence). The workflow can be dispatched manually with `callback_mode=verify` to prove all jobs and the merged report on a real runner without callback credentials; `callback_mode=portal` (default) still requires the portal callback configuration. Activation:

1. Apply migrations `0000`–`0005` to the production portal database; do not
   reset or seed data.
2. Deploy the portal with `DATABASE_URL`, `MANUS_PROJECT_ID`, `OWNER_OPEN_ID`,
   `MANUS_JWT_SECRET`, `MANUS_OAUTH_API_URL`, `RELEASE`, `METRICS_TOKEN`, and the
   assessment settings: `OVANITE_GITHUB_ACTIONS_TOKEN` (fine-grained, Actions:
   write on this repository only), `OVANITE_ASSESSMENT_CALLBACK_SECRET` (≥32
   bytes), `OVANITE_ASSESSMENT_PORTAL_BASE_URL` (HTTPS origin of this portal),
   `OVANITE_ASSESSMENT_PORTAL_ALLOWED_HOST` (exact hostname), and optional
   `OVANITE_ASSESSMENT_WORKFLOW_REF` (default `main`).
3. In GitHub repository settings, set the workflow secret
   `OVANITE_ASSESSMENT_CALLBACK_SECRET` to the same value as the portal and the
   repository variables `OVANITE_ASSESSMENT_PORTAL_BASE_URL` and
   `OVANITE_ASSESSMENT_PORTAL_ALLOWED_HOST` to the same public values.
4. Verify `/api/health/ready` returns `200` with `{"status":"ready"}`.
5. Sign in as a reviewer, open an authorized public test submission, request a
   static assessment, confirm the run moves `queued → dispatched → running →
   completed` with a report and workflow URL, and confirm the callback audit
   events appear. Then confirm a cancelled or callback-lost run can be recovered
   with **Recover stale runs** or marked **Mark run cancelled** in the admin
   submission page (or by requesting a new scan after the stale threshold).

**Blocked:** portal deployment, production migrations, OAuth/JWT/DB secrets, the
GitHub token/secret/variables, and an authorized public test repository are all
owner-supplied. Live dispatch/callback has not been exercised.

## First-run owner and program publication (owner only)

1. Set `OWNER_OPEN_ID` in the protected runtime environment to the verified
   owner identity. A missing value never auto-elects an owner (`server/portal/access.ts`
   and its tests cover the unset case); database role edits cannot grant owner.
2. Sign in as owner, publish reviewed program **terms** (draft → published) in
   `/admin/terms` and a reviewed **rubric** in `/admin/evaluations`. Terms and
   rubric drafts are seeded unapproved; final submission requires the current
   `published` terms version and scoring requires a `published` rubric, so both
   fail closed until the owner publishes.
3. Confirm `/api/health/ready` stays `200` and a participant cannot submit
   before terms are published (expect `PRECONDITION_FAILED`).

**Blocked:** owner identity, legal review of terms/privacy, and the approved
rubric content are owner decisions; placeholders must not be published.

## Explicit owner-only blocked list

Everything below cannot be completed in the repository. Each row states what is
blocked and why.

| Item | Blocked on | Why / action |
| --- | --- | --- |
| Backend owner principal (`ownerPrincipalText`) | Owner Internet Identity principal | Cannot invent an identity; ownership can never be claimed until set |
| Backend canister deployment | Canister id, cycles, controller custody | No funded canister exists; backend deploy cannot be verified |
| Runtime origin(s) | Final public origin(s) | Needed for `OVANITE_II_DERIVATION_ORIGIN` and backend CORS |
| Portal deployment and secrets | `DATABASE_URL`, OAuth/project secrets, `OWNER_OPEN_ID`, `MANUS_JWT_SECRET`, `MANUS_OAUTH_API_URL` | Portal is separate from the marketing site; without these it cannot start or authenticate |
| Legal copy | Approved privacy policy and terms | No approved legal text; code stays fail-closed until published |
| Alerting armed | Portal URL, `METRICS_TOKEN`, optional webhook/paging service | Workflow skips until repository variables/secrets are set; no metrics backend exists |
| Backups armed and restore drill | Managed MySQL credentials, private encrypted bucket, AWS keys, `INTAKE_ADMIN_TOKEN` | Workflow skips until owner secrets/variables exist; no production restore has been run |
| Persistent edge rate limit | Hosting/gateway provider, limits, `TRUST_PROXY_HOPS` | In-process limiter is single-process only; gateway is infrastructure outside the repo |
| Static-assessment live activation | Applied migrations, deployed portal, GitHub token/secret/variables, test repository | Workflow and portal must both be configured; no round-trip has run |
| Intake Supabase mirror | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Not set in production intake; mirror inactive (see section above) |
| Portal retention decisions | Owner/legal retention and legal-hold policy | Automated purge is deliberately not scheduled until decisions are recorded |
| Playwright staging / dynamic scans / retained scan evidence | Authorized isolated staging target and runner design | Must not run against arbitrary third-party or production targets; Opengrep/Gitleaks pass exists in the candidate workflow but has not run live |
| Restore drill and load baseline | Deployed staging/production target | No target exists yet; load-test harness is ready only |
| Repository governance | Branch protection, required checks, org secret scanning, owner-only approvals | Repository settings, not files |
| Branch consolidation (`mavis` and obsolete branches) | Repository runbook ruling and remote push credentials | `docs/operations/branch-consolidation.md` still says obsolete branches must not be merged; do not merge without updating that runbook |

## Release sequence once the inputs exist

1. Set the owner principal; run `mops check backend`, `mops build backend`, and the
   backend quality workflow.
2. Set the frontend and portal secrets; run
   `node scripts/preflight-production.mjs` and require exit `0`.
3. Deploy the backend to the funded canister; verify the public reads and the
   owner claim against the real network (not a local replica).
4. Apply portal migrations; confirm `/api/health/ready` returns `200`.
5. Deploy the frontend with `OVANITE_BACKEND_CANISTER_ID` and
   `OVANITE_BACKEND_HOST` set; confirm the deployed `env.json` contains no
   `undefined` values and that `intake_api_origin` points at the intake service
   whose `ALLOWED_ORIGINS` contains this exact origin (see
   [`services/intake/README.md`](../services/intake/README.md)).
6. Run the E2E smoke lane against the deployed origin, then a baseline load test.
7. Confirm `/api/metrics` responds with the token, arm the **Portal alerting**
   workflow, and confirm the first alert fires during a deliberate failing probe.
8. Arm the **Portal and intake backups** workflow or run
   `scripts/portal-backup.mjs dump` manually, verify the archive, take a canister
   snapshot, and record both object keys against the release tag.
9. Only then announce the release.

## Definition of done for "production ready"

All of the following, simultaneously:

- preflight exits `0` with the real values;
- the deployed frontend's `env.json` has zero placeholders, the deployed origin
  sets no `runtimeConfigError` marker, and `runtimeMode` reports the intended
  mode (`static` only while no canister is configured);
- `/api/health/ready` is `200` and `/api/metrics` is scraped successfully;
- the portal alert workflow is armed and fails on a deliberate probe failure, and
  the backup workflow or manual dump is verified and uploaded to the private
  encrypted destination;
- E2E smoke passes against the deployed origin;
- one restore drill and one load baseline have been completed and written down;
- legal copy is published;
- backup, alerting and retention are owned by a named person.

Until then the honest answer is: the code and its gates are hardened; the service is
not deployed or operated.
