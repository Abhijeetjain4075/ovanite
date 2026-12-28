# Careers and recruitment system

Ovanite's careers surface and internal recruitment dashboard run inside the
intake Worker (`services/intake`) with Cloudflare D1 and R2. The public site
(`src/frontend`) serves `/careers`, `/careers/:slug`, `/careers/:slug/apply`
and `/careers/status`; the authenticated dashboard is served by the Worker at
`/admin/recruitment` behind the same owner TOTP session as `/admin`.

## Components

| Component | Where |
| --- | --- |
| Domain data, state machines, permissions, seed vacancies, rubric, gate codes | `services/intake/src/recruitment-data.js` |
| Scoring engine (weighted score, bands, gates, disagreement, adjudication) | `services/intake/src/scoring.js` |
| D1 schema and idempotent seeds | `services/intake/src/recruitment-schema.js` |
| D1 store, hash-chained audit, rate tokens, erasure | `services/intake/src/recruitment-store.js` |
| Public careers API | `services/intake/src/recruitment-core.js` |
| Internal admin API and RBAC | `services/intake/src/recruitment-admin.js` |
| Dashboard UI (vanilla JS, strict CSP, no `innerHTML`) | `services/intake/src/recruitment-page.js` |
| Public pages and client | `src/frontend/src/pages/Career*.tsx`, `Careers.tsx`, `src/frontend/src/lib/careers.ts` |
| Worker routes | `services/intake/src/worker.js` |

## Public API

| Route | Method | Notes |
| --- | --- | --- |
| `/api/careers/vacancies` | `GET` | Published vacancies only; `count: 0` until the owner publishes one |
| `/api/careers/vacancies/<slug>` | `GET` | Published only; unknown or draft slugs return the same `404` |
| `/api/careers/applications` | `POST` | JSON or multipart (`payload` + `files`, max 3 files, 20 MB each, 25 MB total). R2 prefix `careers/` |
| `/api/careers/status` | `POST` | `reference` + `email`, compared in constant time; wrong pairs return the same `404` |

References are random, non-sequential: `OVA-<YYYY>-<CODE>-<8 base32 chars>`.

The public response omits every internal field: no reviewer identities, notes,
scores or gate outcomes cross the public boundary. Compensation is omitted
unless `compensation_confirmed = 1`; employment type, location and work model
are returned only when actually recorded and confirmed.

## Internal admin API

All routes are under `/api/admin/careers/*` and require the `__Host-ovanite_admin`
session cookie. State-changing requests must also be same-origin and carry the
`x-ovanite-admin: 1` header (the cookie is `SameSite=Strict`).

| Role | Can |
| --- | --- |
| `owner` | Everything (`*`): publish, staff, reviewer assignment, decisions, offers, erasure |
| `editor` | Review and workflow work: applications, assessments, scorecards, gates, interviews, comms; no publish, staff, reviewer assignment, decision, offer or erase |
| `viewer` | Read-only |

The owner signs in at `/admin` with their configured `ADMIN_EMAIL` (never
pre-filled in the login form) and a 6-digit RFC 6238 code on a 30-second time
step (the current step and one step either side are accepted for clock skew).
A dedicated `ADMIN_TOTP_SECRET` is required unless `ALLOW_TOKEN_DERIVED_TOTP=1`
is explicitly enabled. Each time step can be used once. The
owner session lasts 8 hours. To add a reviewer, the owner adds their email
under Staff and issues a one-time invite link
`/admin/recruitment#reviewer=<token>`. Only the SHA-256 hash is stored; the
token is single-use and expires after 72 hours. Opening the link exchanges it
for a 12-hour reviewer session with the role recorded in `rec_staff`. Revoking
a staff member ends their sessions and invalidates all unused invite tokens;
reactivating them does not revive old tokens. `/admin` and `/admin/recruitment`
serve only static sign-in shells with no data; every data API requires a valid
session and returns `401` without one.

## Workflow rules enforced server side

- Vacancy status: `draft → pending_approval → published → paused → closed → archived`.
  Drafts never appear on public routes.
- Applications follow a fixed state machine with per-target permissions.
- An assessment must be invited before a submission. Only the owner can assign
  reviewers or adjudicators (`reviewer:assign`). A scorecard or critical gate
  requires an assignment with role `reviewer` to that run; the owner is not
  exempt and must assign themselves first. An adjudicator assignment cannot
  submit scorecards or gates.
- Scorecards are immutable; corrections are revision amendments.
- Critical gates cannot be offset by score. A confirmed critical gate blocks a
  hiring recommendation until an adjudication is recorded; reviewer disagreement,
  conflicting gates, missing evidence and a review with fewer than two scorecards
  are flagged explicitly and also require adjudication before a hiring
  recommendation.
- An adjudication only counts when its adjudicator is assigned to the run with
  role `adjudicator`, is active staff (or the owner) and did not score the run.
  It also only counts while it is fresh: it must be recorded at or after the
  newest active scorecard and gate change and must name every active scorecard.
  A later scorecard, amendment or gate needs a new adjudication.
- A hiring recommendation needs at least one scorecard and, when the run summary
  requires adjudication, a fresh adjudication. An offer can only be created or
  issued after a recorded `hire` recommendation and the same fresh adjudication
  checks.
- Offers move `draft → issued → accepted | declined` and require owner rights.
- Scoring is advisory. AI never makes or scores decisions; humans enter every
  rating and note.
- Candidate code is never executed by the service.

## Audit and privacy

Every admin mutation appends to `rec_audit_event`, a hash chain over canonical
JSON (`prev_hash`, `hash`) that also covers the explicit sequence number `seq`.
Each append claims the next `seq`; a concurrent writer that loses the insert
race retries from the new tail, so the chain cannot fork. Older rows hashed
without `seq` stay verifiable. `GET /api/admin/careers/audit?verify=1` returns
`integrity` from a full chain walk (`valid`, `count`, `legacyCount`,
`brokenAtSeq`, `reason`). The Audit tab lists the newest events; the owner can
request the integrity result.

Erasure removes the R2 objects first (object deletion is idempotent), then
removes all application, assessment, interview, decision, offer and
communication rows in one atomic D1 batch. If the database step fails the batch
rolls back, the rows stay intact, the call returns `503 erasure_incomplete`
with `retryable: true`, and a retry is safe. The audit trail and the
`rec_privacy_request` rows are kept: privacy requests are detached from the
erased application (`application_id = NULL`) as compliance evidence. Staff and
privacy controls are owner-only.

Candidate communications are stored in-portal (`channel=portal`,
`deliveryStatus=not_sent`, `failureReason=email_not_configured`) because no email
provider is configured. Candidates see them on `/careers/status`; the dashboard
shows the true delivery state instead of claiming an email was sent.

The client IP is never stored; a salted digest is used only for rate limiting.
Recruitment data lives in D1 only and is not mirrored to Supabase. The owner can
export the recruitment dataset from the dashboard as the recovery artefact.

## Seed data and go-live

On first use the Worker seeds six vacancies as **drafts** (fixed UUIDs), rubric
`v1` and two assessment templates as published. The public vacancies list
therefore returns zero roles until the owner reviews, confirms the facts, and
publishes each role in `/admin/recruitment`.

Seed vacancies carry a stored compensation expectation of ₹50,000/month with
`compensation_confirmed = 0`, and no employment type, location or work model.
These stay unconfirmed and non-public until the owner explicitly sets and
confirms them. Do not invent or imply them.

## Resubmission

Duplicate identical applications are detected and reported as `duplicate`
rather than stored twice. A retake workflow (a reviewer issuing a new assessment
run and telling the candidate) is not implemented in the dashboard yet; do not
promise retakes to candidates until it is.

## Configuration

Inherits the intake Worker bindings (`DB`, `FILES`, `RATE_SALT`,
`INTAKE_ADMIN_TOKEN`, `ADMIN_EMAIL`, `ADMIN_TOTP_SECRET`). No additional secrets
are required for recruitment. `ALLOWED_ORIGINS` must include the public site
origin for browser calls.

## Limitations (true today)

- No email delivery: candidate updates are portal messages only.
- Recruitment tables are D1-only; the Supabase mirror covers intake submissions,
  not recruitment.
- The dashboard is a single page with tabs; it does not replace independent
  legal review of the privacy notice.
