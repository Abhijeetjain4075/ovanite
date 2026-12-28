# Observability and error tracking

The participant portal and the static frontend are two different operability
problems. This document covers what exists in the repository today, what an
operator must supply, and which guarantees are still missing.

## Participant portal

### Metrics

`/api/metrics` exposes Prometheus text exposition (version 0.0.4) for the running
Node process:

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `portal_http_requests_total` | counter | `method`, `route`, `status` | Every response, including rejected and rate-limited traffic |
| `portal_http_request_duration_seconds` | histogram | `route` | Request latency, buckets 5ms → 10s plus `+Inf` |
| `portal_readiness_checks_total` | counter | `result` | `ready` / `not_ready` outcomes of the readiness probe |
| `portal_errors_total` | counter | `operation` | Allowlisted operational failures (`http_request`, `readiness_probe`, `server_start`, `server_runtime`, `trpc_internal`) |
| `portal_build_info` | gauge | `release` | Build identity, always `1` |
| `portal_uptime_seconds` | gauge | – | Seconds since the metrics registry was created |

Design constraints that must not be relaxed:

- **Route labels are allowlisted.** `/api/trpc/...`, `/api/oauth/...`,
  `/api/assessment/...` and `/manus-storage/...` are collapsed to fixed labels;
  everything unrecognised becomes `other`. A scanner hammering random paths
  cannot create unbounded series.
- **Series are capped** at 2,000 per metric family; excess traffic folds into
  `overflow` instead of growing memory without limit.
- **No identifiers.** No IP addresses, user ids, canister principals, query text
  or request bodies are recorded.
- **No token, no route.** `METRICS_TOKEN` must be at least 32 characters. When it
  is unset or too short, `/api/metrics` answers `404` and reveals nothing. A
  wrong or malformed `Authorization: Bearer …` answers `401`.

Scrape example (Prometheus):

```yaml
scrape_configs:
  - job_name: ovanite-portal
    scheme: https
    metrics_path: /api/metrics
    authorization:
      credentials_file: /etc/prometheus/portal-metrics-token
    static_configs:
      - targets: ["portal.example.com"]
```

`METRICS_TOKEN` generation, for the secret store — never commit it:

```bash
openssl rand -base64 48
```

The registry is **per process**. With more than one replica, scrape every replica
(or scrape through a load balancer that exposes per-target endpoints) and
aggregate in the metrics backend. Counters reset when a process restarts, which
`rate()` handles correctly as long as the scraper is not treating them as
absolute totals.

### Structured error reporting

`server/_core/errorTracking.ts` emits one JSON line per failure on stderr:

```json
{"event":"portal_error","timestamp":"2026-01-02T03:04:05.000Z","release":"v1.2.3","requestId":"req-12345678","operation":"http_request","name":"Error","code":"ECONNREFUSED","category":"connection"}
```

- Only allowlisted fields are emitted. Exception messages, stack traces, SQL,
  URLs, request bodies and user identifiers are deliberately excluded — those are
  what leak credentials and personal data into log storage.
- `requestId` is the same value returned in the `X-Request-Id` response header, so
  a user can quote it and an operator can find the report.
- `ERROR_WEBHOOK_URL` optionally forwards every report to an external tracker.
  Only absolute `https:` URLs without embedded credentials are accepted, delivery
  is fire-and-forget with a 3-second timeout, and a delivery failure is swallowed:
  losing a report must never fail the request that produced it.
- `RELEASE` (or `GIT_SHA`) sets the `release` label; anything outside
  `[A-Za-z0-9._-]{1,64}` is reported as `unknown`.

`X-Request-Id` accepts an inbound value only when it matches
`[A-Za-z0-9._-]{8,64}`; anything else is replaced by a fresh UUID, so a hostile
header cannot inject log content.

### Automated alert evaluation

`scripts/check-portal-alerts.mjs` evaluates the live probes and the Prometheus
text endpoint against the thresholds below. It is dependency-free and has unit
and CLI tests in `scripts/check-portal-alerts.test.mjs`.

```bash
# Manual run; set PORTAL_BASE_URL and PORTAL_METRICS_TOKEN in the environment,
# or pass --base-url and --token-file <path>. Never pass the token in argv.
node scripts/check-portal-alerts.mjs
node scripts/check-portal-alerts.mjs --json
```

Exit codes: `0` no alert, `2` at least one alert fired, `1` configuration or
unexpected error. The script prints only fixed alert codes, sanitized messages
and counts — never the metrics token or the webhook URL.

| Alert code | Severity | Condition | Rationale |
| --- | --- | --- | --- |
| `liveness_failed` | critical | `/api/health/live` is not HTTP 200 with `{"status":"ok"}` | The process is gone or wedged |
| `readiness_failed` | critical | `/api/health/ready` is not HTTP 200 with `{"status":"ready"}` | Required secrets, database connectivity, or a portal table failed |
| `metrics_unavailable` | critical | `/api/metrics` is not HTTP 200 | `METRICS_TOKEN` is wrong, too short, or the portal is unreachable |
| `http_error_ratio` | warning | 5xx share of `portal_http_requests_total` > 2% with ≥20 requests | Error budget burn on a meaningful sample |
| `latency_p95` | warning | histogram p95 from `portal_http_request_duration_seconds_bucket` > 1s with ≥20 requests | p95 above one second |
| `operational_errors` | critical | `portal_errors_total{operation=…}` > 0 for `server_start`, `server_runtime`, or `readiness_probe` | Crash loop, listener failure, or failing readiness probe |
| `readiness_history` | warning | `portal_readiness_checks_total{result="not_ready"}` > 0 in the process lifetime | Secrets or schema regressed since start |

These thresholds are a starting point, not a validated SLO. Re-derive them from
measured traffic before paging anyone. For a Prometheus-backed deployment, the
equivalent rate-based rules are:

| Alert | Expression |
| --- | --- |
| Portal down | `sum(rate(portal_readiness_checks_total{result="ready"}[5m])) == 0` while probes are being sent |
| Error budget burn | `sum(rate(portal_http_requests_total{status=~"5.."}[5m])) / sum(rate(portal_http_requests_total[5m])) > 0.02` |
| Latency | `histogram_quantile(0.95, sum by (le) (rate(portal_http_request_duration_seconds_bucket[5m]))) > 1` |
| Operational errors | `sum(rate(portal_errors_total[10m])) > 0` for `server_start` / `server_runtime` |
| Readiness config drift | `increase(portal_readiness_checks_total{result="not_ready"}[15m]) > 0` |

The readiness probe checks required secret **names**, database connectivity and
the presence of every portal table. It never returns values, SQL, hostnames or
connection strings.

#### Scheduled workflow and owner setup

`.github/workflows/portal-alerting.yml` runs the script every 10 minutes and on
manual dispatch. It is skipped until the owner arms it in repository settings
(the repository is `Abhijeetjain4075/ovanite`):

1. Deploy the participant portal and confirm `/api/metrics` returns `200` with
   the bearer token. Generate `METRICS_TOKEN` with `openssl rand -base64 48` and
   set it on the portal runtime, never in the repository.
2. Add repository **variable** `OVANITE_PORTAL_ALERTING_ENABLED` = `true`
   (Settings → Secrets and variables → Actions → Variables).
3. Add repository **variable** `OVANITE_PORTAL_BASE_URL` = the HTTPS origin of
   the deployed portal (for example `https://portal.example.com`; origin only,
   no path or credentials).
4. Add repository **secret** `OVANITE_PORTAL_METRICS_TOKEN` with the same value
   as the portal's `METRICS_TOKEN`.
5. Optional: add repository **secret** `OVANITE_ALERT_WEBHOOK_URL` — an HTTPS
   URL without embedded credentials. A fired alert posts a Slack-compatible
   JSON payload with `text`, `alerts`, and `source` fields. Delivery failure is
   reported in the log but does not hide the failed run.
6. Verify: run the **Portal alerting** workflow manually once. A healthy portal
   exits `0`; stop the portal or use a wrong token to confirm the job fails and
   the webhook (if configured) receives the alert. Remove the variables to
   pause alerting.

Scheduled workflows are disabled after 60 days without a commit in a public
repository. Re-enable from the Actions tab if that happens. Firing alerts also
fail the workflow run, so GitHub notifies repository watchers even without a
webhook.

## Static frontend

The exported site has no server-side logging. What it does have:

- `/api/health` on the portal is unrelated, the static site cannot be probed for
  readiness; use an external uptime check on `/` plus a content assertion.
- A deployed origin with an unusable `env.json` keeps rendering the public site
  in static mode when `loadRuntimeConfig()` returns a static fallback:
  backend-dependent features (site copy, forms, admin, sign-in) stay in their
  closed states, every problem is logged to the console, and
  `document.documentElement.dataset.runtimeMode = "static"` is set. If
  `showRuntimeConfigFailure()` (`src/frontend/src/lib/runtimeConfigFatal.ts`) is
  invoked instead, it sets `runtimeConfigError = "failed"` on non-local origins
  and renders a neutral reload prompt (`data-ocid="startup-failure"`), never
  naming an environment, canister, or configuration key.
- A bootstrap that cannot mount at all also sets `runtimeMode = "failed"` and
  `runtimeConfigError = "failed"`, showing the same neutral reload prompt.
- A static-mode deployment never mounts the Caffeine actor or identity
  providers (`BackendActorProvider` / `IdentityProvider` render only when the
  runtime contract names a canonical canister principal), so the visitor console
  stays free of the SDK's `CANISTER_ID_BACKEND is not set` diagnostics. The only
  runtime-config output is a warning per problem.
- Alerts: `runtimeConfigError` present is an incident (the page did not mount).
  `runtimeMode = "static"` is the expected, alertable-but-not-failing signal that
  backend-backed features are inactive on a deployment that has no canister; an
  uptime check should also assert a known heading is present.
- The E2E smoke lane (`src/frontend/e2e/smoke.spec.ts`) fails if an unexpected
  console error appears or a failure surface is rendered.

## Environment variables introduced here

| Variable | Where | Required | Purpose |
| --- | --- | --- | --- |
| `METRICS_TOKEN` | portal | For scraping | ≥32 characters; the route is hidden without it |
| `ERROR_WEBHOOK_URL` | portal | Optional | HTTPS endpoint for structured error events |
| `RELEASE` / `GIT_SHA` | portal | Recommended | Build identity in logs and metrics |
| `X-Request-Id` (header) | portal | Optional inbound | Accepted only when already safe to log |

## Portal API rate limiting

`server/_core/rateLimit.ts` applies a bounded, per-process sliding-window limit
to every `/api/` surface (only `/api/health/live` is exempt): `callback`, `auth`,
`read`, and `write` classes keyed by client address (or the bounded trusted
proxy hop when `TRUST_PROXY_HOPS` is set). It is defence-in-depth for a single
Node process; it is not a distributed quota. A persistent edge/gateway limit for
general public API traffic requires the owner's hosting/gateway configuration.
Exact steps are in `docs/production-readiness.md` ("Persistent API edge rate
limit").

## Known gaps

- There is **no distributed trace** and no OpenTelemetry exporter; correlation is
  by `requestId`, not by span.
- **Alert delivery** exists as the scheduled evaluator above (failed workflow
  run plus optional webhook). A Prometheus/Alertmanager or paging service is not
  provisioned; the owner must supply it if paging beyond GitHub notifications or
  a generic webhook is required.
- Metrics are **per process**; with multiple replicas each replica must be
  scraped and alert counters are evaluated per scraped target. Gateway-level
  rate-limit metrics do not exist here.
