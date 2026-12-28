# Ovanite intake service

One small HTTP service for every public intake surface on the site: contact,
waitlist and participant submission. It exists because the public frontend has no
server of its own — a static deployment cannot store a submission.

## Contract

`POST /api/intake` with `content-type: application/json`, or
`multipart/form-data` when files are attached: the same JSON travels in a
`payload` field and each file is a `files` part.

| Field | `contact` | `waitlist` | `participant` | Notes |
| --- | --- | --- | --- | --- |
| `kind` | required | required | required | `contact` \| `waitlist` \| `participant` |
| `name` | required | required | required | ≤ 120 chars |
| `email` | required | required | required | ≤ 254 chars, syntax checked |
| `message` | required | — | required | ≥ 10, ≤ 4000 chars (project description for participants) |
| `note` | — | optional | — | ≤ 500 chars |
| `project` | — | — | required | ≤ 120 chars |
| `stack` | — | — | optional | ≤ 300 chars |
| `repository` | — | — | optional | HTTPS URL only |
| `status` | — | — | optional | ≤ 60 chars |
| `website` | — | — | — | Honeypot. Any value is accepted and discarded. |
| `files` | — | — | optional | Multipart file parts: up to 3, 20 MB each, 25 MB total |

Responses:

| Status | Body | Meaning |
| --- | --- | --- |
| `201` | `{ok, status:"received", reference}` | Stored durably; safe to show a success page |
| `200` | `{ok, status:"duplicate", reference}` | An identical submission already exists |
| `400` | `{ok:false, error:"invalid", fields}` | Field-level validation failure |
| `403` | `{ok:false, error:"origin_not_allowed"}` | Browser origin not in the allowlist; the refusal carries `access-control-allow-origin` for the refused origin so the page can read this code instead of seeing an opaque network failure |
| `413` / `415` | `{ok:false, error}` | Payload too large / not JSON |
| `429` | `{ok:false, error:"rate_limited"}` + `retry-after` | 5 per hour and 20 per day per client |
| `500` / `503` | `{ok:false, error:"unavailable"}` | Generic failure; never a stack or SQL fragment |

### Attachments

The participant form accepts files so a visitor can send a repository zip, a
tarball, a PDF or a single source file.

| Rule | Value |
| --- | --- |
| Files per submission | 3 |
| Size per file | 20 MB |
| Total per submission | 25 MB |
| Archives | `.zip`, `.tar.gz`, `.tgz`, `.gz`, `.7z`, `.rar` |
| Documents | `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.md`, `.txt`, `.csv` |
| Source files | `.ts`, `.tsx`, `.js`, `.py`, `.go`, `.rs`, `.java`, `.sql`, `.json`, `.yaml`, `.sh`, and the rest of the list in `src/files.js` |

An archive must carry its signature (`PK\x03\x04` for zip, `1f 8b` for gzip) and
a text file must contain no NUL bytes, so renaming an executable to `.zip` is
refused. The service never unpacks, executes or serves an upload inline: bytes go
to the R2 binding `FILES` under a generated key (`intake/<year>/<month>/<uuid>.<ext>`)
and the original name is kept only as metadata. A rejected or failed submission
leaves no object behind.

`GET /healthz` returns `{ok:true}` once the database answers.

`GET /api/files?submission=<reference>` lists a submission's attachments and
`GET /api/files/<id>` streams one as a download. Both require the same bearer
token as the operator read path, both are absent without `INTAKE_ADMIN_TOKEN`,
and nothing about an attachment is reachable from the public site.

`GET /api/intake?limit=50` is the operator read path. It does not exist unless
`INTAKE_ADMIN_TOKEN` is set to at least 32 characters, and it requires
`Authorization: Bearer <token>`. It never returns the stored IP digest.

`POST /api/intake/status` with `{reference, email}` is the submitter's own status
check. It returns the submission and each file's review decision only when both
the reference and the record's email match. A wrong email and an unknown
reference get the same `404`, the comparison is constant-time, and lookups are
limited to 30 per client per hour. No file id, object key or download link is
returned.

### Owner admin console

`GET /admin` serves a self-contained console for the one owner account
(`therealabhijeetjain@gmail.com` by default). The shell carries no data; every
value arrives from `/api/admin/*` after a session check.

| Property | How it works |
| --- | --- |
| Who | Exactly one email: `ADMIN_EMAIL` (default `therealabhijeetjain@gmail.com`). Any other email is refused with the same `401` as a wrong code |
| Sign-in | Owner email + a 6-digit RFC 6238 code on a 30-second time step. The current step and the two adjacent steps are accepted for clock skew (about 90 seconds of validity in total). A dedicated `ADMIN_TOTP_SECRET` (base32, ≥ 16 bytes decoded) is required by default; derivation from `INTAKE_ADMIN_TOKEN` is disabled unless `ALLOW_TOKEN_DERIVED_TOTP=1` is explicitly set. The secret never reaches the browser |
| Local code | `node services/intake/scripts/admin-code.mjs --token-file ~/.config/ovanite/intake-admin-token` prints the current code. The token is never sent to the service |
| Session | 256-bit random token in an `HttpOnly; Secure; SameSite=Strict; Max-Age=28800` `__Host-ovanite_admin` cookie, 8-hour absolute expiry. Only its SHA-256 digest is stored in D1. Staff/reviewer sessions use the same cookie with a 12-hour expiry; only an explicit `owner`-role session can use `/admin` and the owner `/api/admin/*` routes |
| Replay | Each TOTP time step is accepted once; the last accepted step is kept in D1, so a code from a used or older step fails even while its 30-second window is open |
| Sign-out | `POST /api/admin/logout` requires a valid session plus the origin and custom header; it revokes that session and clears the cookie |
| Guessing | 10 failed sign-ins per client per 5 minutes, then `429` with `retry-after` |
| CSRF | Every mutating call must be same-origin and carry `x-ovanite-admin: 1`; the cookie is `SameSite=Strict` and never accepted cross-origin |
| Separation | Admin routes never accept the operator bearer token; operator routes never accept the session cookie |
| Page hardening | Strict CSP (`script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'`), no inline script or style, `X-Frame-Options: DENY`, no `innerHTML` with data |

The console lists submissions newest first with name, email, project, stack,
link, message, stage and each file. The owner can open a file (text/JSON preview
in the page, PDF inline in a new tab under a sandbox CSP), download any file,
and approve or reject the submission or any individual file. Every decision
updates D1, writes an `intake_review_audit` row (reference, file, decision,
owner email, time) and is mirrored to Supabase best-effort. The submitter sees
the decision on `/participants/status` in the public site after a matching
reference and email check.

Without `ADMIN_TOTP_SECRET` (or `INTAKE_ADMIN_TOKEN` with
`ALLOW_TOKEN_DERIVED_TOTP=1`), `/admin` renders without pre-filling an email
and every API route answers `404`: a misconfigured deployment exposes nothing.

## Where a submission goes, and how to get it

A submission is stored in two places, both owned by this service:

| Part | Location |
| --- | --- |
| The record (name, email, message, project, stack, repository, status, origin, timestamps, reference) | D1 binding `DB`, table `intake` |
| Attachments (up to 3, 25 MB total) | R2 binding `FILES`, key `intake/<year>/<month>/<uuid>.<ext>`, indexed by table `intake_file` |
| Off-host copy (optional) | Supabase: records in table `intake`, attachments in the private bucket `intake-attachments`, at the same generated key |

The public site never reads any of them. All are reachable only with
`INTAKE_ADMIN_TOKEN`, which is why that token is required for an operator to see
anything at all.

### See what arrived (no download)

```bash
node services/intake/scripts/export-submissions.mjs --list \
  --token-file ~/.config/ovanite/intake-admin-token
```

Prints one row per submission — reference, received time, kind, attachment
count, name, email, project — newest first, ending with how many records carry
files. Nothing is written to disk.

The count is read from the attachment route, a few records at a time, so listing
200 rows costs 200 small requests rather than 200 downloads. A `?` in that column
means the count could not be read (the deployment has no object store); it is
never shown as `0`, which would read as "nothing attached".

### Download everything

```bash
node services/intake/scripts/export-submissions.mjs \
  --token-file ~/.config/ovanite/intake-admin-token \
  --out ./intake-export
```

That writes:

```
intake-export/
  submissions.json                     every stored record, newest first
  attachments/<reference>/<name>       the files exactly as sent
```

### Extract the archives

```bash
node services/intake/scripts/export-submissions.mjs --extract \
  --token-file ~/.config/ovanite/intake-admin-token --out ./intake-export
```

Adds `attachments/<reference>/extracted/<archive>/…` for `.zip`, `.tar.gz`,
`.tgz` and `.gz`. Extraction is treated as hostile input: an entry that would
escape its folder is refused, links are never followed, encryption is refused
rather than guessed at, and the entry count and sizes are capped (2,000 files,
64 MB each, 256 MB total). A file that cannot be extracted leaves the original
untouched and is reported next to it, so one odd attachment never aborts an
export. The originals are always kept.

Tarballs are read as real tools write them: ustar `prefix` names, GNU long names
(`././@LongLink`) and pax extended headers (`path=`, `linkpath=`, `size=`) are
honoured, and header checksums are verified so a damaged header is an error
instead of plausible-looking garbage. Anything that cannot become a file — a
fifo, a device, a volume label — is printed by name and recorded under
`notices` in the export result, and a sparse file, a hard link or two entries
writing one path is refused rather than half-extracted. Nothing is dropped
quietly: an attachment you cannot see is one you would wrongly assume was never
sent.

### Share one submission with a reviewer

```bash
node services/intake/scripts/export-submissions.mjs --bundle \
  --token-file ~/.config/ovanite/intake-admin-token --out ./intake-export
```

Writes `intake-export/share/<reference>.zip` for every submission: the record as
`submission.json` plus `attachments/<name>`. It is a plain zip any machine opens,
it contains no token, and it is the only thing you should ever send to another
person. Send it over a channel you already trust, and delete it afterwards.

**There is deliberately no share link.** A URL that serves a submission would be
a second read path for personal data — exactly what the rest of this service is
built to avoid — so sharing means handing over a file you control, not publishing
an endpoint. If you ever need time-limited reviewer access, build it as a
separate authenticated surface with an expiry and an audit trail; do not widen
this one.

Every file is written `0600` inside a `0700` folder because submissions are
personal data; `intake-export/` is ignored by git. A stored attachment name is
reduced to a single path segment, so a crafted name cannot escape the export
folder.

Remove the export when you are done with it, and follow
[`docs/operations/backup-and-retention.md`](../../docs/operations/backup-and-retention.md)
for deletion and retention.

### Keep an off-host copy in Supabase

Every submission is written to D1 and R2 first, then mirrored into a Supabase
project: the record through PostgREST, its bytes through Storage. The copy exists
so the records are queryable with SQL and survive losing the hosting account —
without putting a second, publicly reachable read path in front of personal data.

| Property | Value |
| --- | --- |
| Order | D1 + R2 commit first; the copy is written afterwards, after the visitor has been answered |
| Failure mode | A paused, slow or full mirror never fails a submission. The submission stays stored and the copy is simply behind |
| Repair | `--sync` replays every record and object; every write is an upsert, so a replay changes nothing |
| Copied | the record row, its `intake_file` rows, and the bytes at the same generated key |
| Deliberately not copied | `ip_hash` (the address digest) and the rate-limit counters, so the second copy holds less personal data than the first |
| Access | RLS enabled with no policies; every grant revoked from `anon` and `authenticated`. Only the service-role key can read or write |
| Bucket | `intake-attachments`, private, 20 MB per object |
| Free-plan guard | object copies stop at 800 MiB (`SUPABASE_MIRROR_QUOTA_BYTES`); records keep copying |
| Health | `GET /healthz` pings the mirror as well, so a daily health check also keeps the free project from pausing for inactivity |

Apply `services/intake/supabase/001_intake_mirror.sql` and then
`services/intake/supabase/002_intake_review.sql` once per project (SQL editor or
`supabase db push`). Both are idempotent; `001` also creates the bucket and
`002` adds the review columns (`review_status`, `reviewed_at`) and restates the
deny-all grants.

```bash
# Is the copy keeping up? Counts only — never a name or an address.
node services/intake/scripts/export-submissions.mjs --status \
  --token-file ~/.config/ovanite/intake-admin-token

# Copy whatever is missing. Safe to re-run; this is a replay, not a migration.
SUPABASE_URL=https://<project>.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=... \
node services/intake/scripts/export-submissions.mjs --sync \
  --token-file ~/.config/ovanite/intake-admin-token
```

`--status` prints `pending`: how many stored records the copy does not have yet.
A positive number after a mirror outage is expected, and `--sync` clears it. The
same line shows how much of the quota is used; at 90% it warns, because the free
plan's 1 GB is shared with the project's database, so purge with
`delete-submission.mjs --older-than-days` rather than waiting for uploads to
start failing.

`.github/workflows/intake-keepalive.yml` calls `/healthz` once a day, which pings
the mirror and so keeps the free project from pausing for inactivity, while
also failing loudly when the service itself is down.

The free plan pauses a project after a week without traffic and does not include
point-in-time backups. That is why the mirror is a copy and never the write path:
a pause degrades the copy, not the intake form, and `--sync` repairs it when the
project is restored.

A manual recovery from the mirror, if the hosting account is ever lost, is the
Supabase table export plus a download of the `intake-attachments` objects; the
`intake_file.object_key` column names each object. There is deliberately no
reverse-sync command, because a restore is not something to run by reflex.

The service-role key bypasses RLS. It belongs in the deployment's secret store
and in the operator's environment only — never in `env.json`, the frontend, a
shell history, a commit or an export folder.

### Retrieve a single item without the script

```bash
curl -sS https://ovanite-intake-gn5iks.freebuff.site/api/intake?limit=50 \
  -H "Authorization: Bearer $INTAKE_ADMIN_TOKEN"

curl -sS "https://ovanite-intake-gn5iks.freebuff.site/api/files?submission=<reference>" \
  -H "Authorization: Bearer $INTAKE_ADMIN_TOKEN"

curl -sS "https://ovanite-intake-gn5iks.freebuff.site/api/files/<file-id>" \
  -H "Authorization: Bearer $INTAKE_ADMIN_TOKEN" -o attachment.zip
```

### If the site says it could not reach the service

The visitor message has three distinct causes, and the service distinguishes them:

| What the visitor sees | What happened |
| --- | --- |
| "We could not reach the submission service" | The browser could not complete the request: offline, DNS/TLS failure, or a blocked fetch. Nothing was stored. |
| "This website address is not authorised to send submissions" | The page's origin is not in `ALLOWED_ORIGINS`. A Vercel preview or custom domain must be added there explicitly; the canonical site is `https://ovanite.vercel.app`. Nothing was stored. |
| "The submission service took too long to answer" | The request exceeded its budget (20 s for a record, 180 s for one carrying files). Nothing was stored. |

`GET /healthz`, an `OPTIONS` preflight from the canonical origin, and a
`curl -X POST` to `/api/intake` are the three checks that separate a site problem
from a service problem.

### Adding a deployment origin

`ALLOWED_ORIGINS` is an exact allowlist, never a wildcard: an entry is a scheme
and host with no path. Add the origin (for example a Vercel preview host) as a
comma-separated value on the service, redeploy, then submit from that origin. A
refused origin gets a readable 403, so the failure is diagnosable rather than a
silent timeout.

## Security model

A submission is personal data. The design rule is therefore that **no anonymous
request can ever read stored data**, and that the operator path is the only one.

| Surface | Anonymous | Operator (bearer token) |
| --- | --- | --- |
| `POST /api/intake` | create only; the response is a reference and attachment names | — |
| `POST /api/intake/status` | 200 only for the matching reference + email; otherwise `404`; rate limited | — |
| `GET /admin`, `/admin/assets/*` | static owner console shell; no data | — |
| `/api/admin/*` | `401` without an owner session; owner-only after sign-in | — |
| `GET /api/intake` | `401` (or `404` when no token is configured) | record list, never the IP digest |
| `GET /api/files?submission=` | `401` | attachment metadata |
| `GET /api/files/<id>` | `401` | the bytes, as a download |
| `DELETE /api/intake/<reference>` | `401` | erasure of the record, its objects and the off-host copy |
| `GET /api/status` | `401` (or `404` when no token is configured) | counts only: stored records, attachments, mirror coverage and mirror bytes used |
| anything else, including `/` and `/env.json` | `404` | `404` |

How those rules are enforced:

- **The token is compared in constant time.** Both sides are hashed and every
  byte is combined, so response timing cannot reveal a prefix of the token.
- **Guessing is rate-limited.** Ten failed operator attempts per client per hour
  return `429` with `retry-after`; the counter is keyed by the same salted
  address digest as the intake limit, never by the address itself. The limit is
  per client address and applies to correct tokens too, so an address that has
  already failed ten times waits out the hour (or uses another network). That is
  deliberate: a check that ran before the counter would give every guess one
  comparison.
- **A missing token hides the routes.** With no `INTAKE_ADMIN_TOKEN` the operator
  routes answer `404`, so an unconfigured deployment has no readable surface at
  all rather than an unauthenticated one.
- **Nothing is echoed.** A response never repeats a submitted value beyond the
  reference and attachment names; error bodies are static codes. Database and
  provider errors are logged as a message without row contents and returned as a
  generic `503`.
- **Attachments are inert.** Bytes are never unpacked, executed, transformed or
  served inline: the key is generated server-side, the stored name is reduced to
  a single segment, the response is `attachment` + `nosniff` +
  `content-security-policy: default-src 'none'; sandbox` +
  `cross-origin-resource-policy: same-origin`, so opening a file in a browser
  cannot run it or hand anything to another page.
- **No browser can replay the token.** CORS allows only `content-type` as a
  request header, so a script running on any origin — including the site origin —
  cannot attach an `authorization` header.
- **Transport and response hardening.** Every response carries `no-store`,
  `nosniff`, `referrer-policy: no-referrer` and HSTS; nothing is cacheable by an
  intermediary.

This repository is publicly readable, so anything committed is world-readable
forever. `pnpm scan:secrets --needle <value>` (or `--needles-file <path>`) refuses
a tree that tracks a `.secrets/` or export path, that ever tracked one, that
contains a credential-shaped string, or whose history contains a known value. It
prints paths and commit ids only, never the matched text. Run it before a release
and any time a token or a personal record is copied into the tree.

Residual properties an operator should know:

- **A duplicate answer is an oracle.** `200 duplicate` versus `201 received`
  confirms that an identical submission already exists, but only to someone who
  already knows the exact name, email, message and attachment bytes, and only
  within the 5-per-hour limit. This is inherent to telling a visitor "we already
  have this"; it reveals nothing about any other record.
- **The address digest is pseudonymous, not anonymous.** `ip_hash` is a salted
  SHA-256 of the client address, stored so abuse can be traced to a rate-limit
  bucket. It is never returned by any route.
- **Attachments are at rest in R2 under platform-managed encryption.** This
  service adds no encryption of its own; anyone who controls the Cloudflare
  account, the Sites project, or the operator token can read the objects.
- **The preview environment must not be published.** It has its own database and
  bucket and no operator token, so a published preview is a write-only sink for
  real visitor data. Publish production only.

## Erasing a submission

The privacy notice promises deletion on request, so erasure is an implemented
operation, not a manual database edit:

```bash
# One submission: the reference is required, and --yes confirms permanence.
node services/intake/scripts/delete-submission.mjs <reference> --yes \
  --token-file ~/.config/ovanite/intake-admin-token
```

`DELETE /api/intake/<reference>` removes the R2 objects first, then the
`intake_file` rows and the record in one D1 batch, and writes an audit line
(`intake_submission_deleted`, with the reference and attachment count, no
personal data). If an object cannot be removed the call fails and the record is
left intact, so a retry still finds every attachment it is responsible for.

### Retention purge

The notice also says a submission is deleted at most 12 months after review. The
purge is dry by default and reports exactly what it would remove:

```bash
node services/intake/scripts/delete-submission.mjs --older-than-days 365 \
  --token-file ~/.config/ovanite/intake-admin-token

# Same command with --yes actually deletes.
node services/intake/scripts/delete-submission.mjs --older-than-days 365 --yes \
  --token-file ~/.config/ovanite/intake-admin-token
```

## Privacy

The client address is never stored. `ip_hash` is a salted SHA-256 digest used
only for rate limiting, and `RATE_SALT` should be a stable non-public value.
Submissions contain personal data: retention and deletion follow
[`docs/operations/backup-and-retention.md`](../../docs/operations/backup-and-retention.md).

## Configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `DB` | yes | D1 binding; `schema.sql` is applied idempotently on first request |
| `FILES` | for attachments | R2 binding; without it a submission carrying files is refused with `503` |
| `ALLOWED_ORIGINS` | recommended | Comma-separated browser origins; defaults to `https://ovanite.vercel.app` |
| `RATE_SALT` | required in production | High-entropy secret salt for the IP digest; avoid weak/predictable values and keep it out of source control |
| `TRUST_X_FORWARDED_FOR` | optional | Only enable (`1`) when running behind a trusted reverse proxy that strips client-supplied `X-Forwarded-For` headers; otherwise only `CF-Connecting-IP` is used for rate-limit keys |
| `INTAKE_ADMIN_TOKEN` | required to retrieve | ≥ 32 characters; enables the operator read path, attachments and `/api/status`. Without it those routes answer `404` on purpose, so a misconfigured deployment exposes nothing |
| `SUPABASE_URL` | optional | Project origin, e.g. `https://abcdefghijklmnop.supabase.co`; enables the off-host copy |
| `SUPABASE_SERVICE_ROLE_KEY` | with `SUPABASE_URL` | Service-role key, server-side only; it bypasses RLS |
| `SUPABASE_BUCKET` | optional | Object bucket for the copy; default `intake-attachments` |
| `SUPABASE_MIRROR_QUOTA_BYTES` | optional | Stop copying objects above this many bytes; default `838860800` (800 MiB) |
| `SUPABASE_MIRROR` | optional | `off` disables the copy while keeping the configuration |
| `ADMIN_EMAIL` | optional | The one email allowed into `/admin`; default `therealabhijeetjain@gmail.com`. An invalid value disables the console. The login UI never pre-fills the email |
| `ADMIN_TOTP_SECRET` | recommended (required unless opted out) | Base32 secret for an authenticator app (≥ 16 bytes decoded) |
| `ALLOW_TOKEN_DERIVED_TOTP` | optional (default off) | Set to `1` only for legacy compatibility to derive the TOTP secret from `INTAKE_ADMIN_TOKEN` when `ADMIN_TOTP_SECRET` is unset. Keep unset in production so bearer-token compromise cannot compromise owner MFA |

Audit and pagination notes:
- `GET /api/admin/careers/audit` accepts `limit` (1–500, default 100), `offset` (0–1,000,000), and `verify=1` (checks sequential `seq`, JSON payload validity, and hash-chain continuity).
- `POST /api/admin/careers/export` paginates across all records in chunks of 200 (up to 20,000 records, reporting `truncated: true` if hit).
- Plan audit-row retention in `rec_audit_event` alongside [`docs/operations/backup-and-retention.md`](../../docs/operations/backup-and-retention.md); never truncate or delete mid-chain rows without re-anchoring an off-host export, because `verifyAudit()` flags sequence gaps.

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` together. A half-configured
pair is logged as `intake_mirror_config_incomplete` and the service runs without
a copy rather than half-mirroring.

### Production mirror secrets (owner only)

The production Worker reads these from its deployed environment. To enable the
off-host copy:

1. Apply `services/intake/supabase/001_intake_mirror.sql` and then
   `002_intake_review.sql` in the Supabase project.
2. Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to the production
   environment of the intake site (Sites panel, production → Secrets). Add the
   optional variables the same way.
3. Deploy the intake service so the bindings attach.
4. Check `GET /api/status` with the operator token: `mirror.configured` and
   `mirror.reachable` must both be `true`.
5. Run `export-submissions.mjs --sync` once to backfill, then confirm
   `--status` reports `pending: 0`.

Never put the service-role key in chat, a commit, `env.json`, the frontend or a
command line. As of 2026-12-22, production has only `DB`, `FILES`,
`INTAKE_ADMIN_TOKEN` and `RATE_SALT` bound, so the mirror is inactive until the
owner adds the two secrets. See
[`docs/production-readiness.md`](../../docs/production-readiness.md) for the
current status.

The frontend reaches the service through the `intake_api_origin` key in
`env.json`, generated from `OVANITE_INTAKE_API_ORIGIN`.

## Careers and recruitment

The same Worker also serves the careers API and the internal recruitment
dashboard. See [`docs/careers-recruitment.md`](../../docs/careers-recruitment.md)
for the full contract, RBAC matrix, workflow rules, seed data and limitations
in one place. Short version:

- Public: `GET /api/careers/vacancies`, `GET /api/careers/vacancies/<slug>`,
  `POST /api/careers/applications`, `POST /api/careers/status`.
- Dashboard: `/admin/recruitment` behind the same owner TOTP session as `/admin`.
  Owner adds staff, then issues a one-time 72-hour reviewer invite
  `/admin/recruitment#reviewer=<token>` (single use, hash stored).
- Roles: owner (`*`), editor (review and workflow, no publish/staff/decision/
  offer/erase), viewer (read-only). All enforced server side.
- Six seed vacancies start as **drafts** with fixed UUIDs; `/api/careers/vacancies`
  returns `count: 0` until the owner publishes one. Seed compensation
  (₹50,000/month) is stored with `compensation_confirmed = 0` and is never
  public until the owner confirms it. Employment type, location and work model
  are null until recorded.
- Communications are portal messages (`deliveryStatus=not_sent`, reason
  `email_not_configured`); no email provider is wired.
- Recruitment lives in D1 only (no Supabase mirror). Owner export is the
  recovery artefact. Every admin mutation is hash-chained in `rec_audit_event`.

## Tests

```bash
node --test services/intake/test/*.test.mjs
```

`test/recruitment.test.mjs` runs the recruitment schema and handlers against
`node:sqlite` (`DatabaseSync`) as a D1 shim, exercising real SQL: scoring,
seeded drafts, applications and files, status isolation, rate limits, RBAC and
CSRF, invites and revocation, the full assessment-to-offer pipeline, audit-chain
verification, export, erasure and dashboard CSP.

The suite exercises the handler against an in-memory store: validation, duplicate
handling, honeypot, rate limiting, origin refusal, payload limits, and the
operator read path.
