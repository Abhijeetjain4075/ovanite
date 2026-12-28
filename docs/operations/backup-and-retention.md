# Backup and retention runbook

This runbook covers every stateful store in the project. The repository contains
the backup tooling and an opt-in scheduled workflow
(`.github/workflows/portal-backup.yml`), but no production credentials or
backup destination: those remain owner-supplied. The workflow is skipped until
the owner enables it and provides secrets. Each section states what the owner
must configure, how a restore is proven, and what the acceptable loss window is.

Review it before every release that changes a schema, and rehearse the restore
drills at least quarterly.

## Stores and ownership

| Store | Contents | Backup mechanism | Owner action required |
| --- | --- | --- | --- |
| Portal MySQL (`DATABASE_URL`) | Users, sessions, submissions, rubric versions, validation results, evaluations, decisions, withdrawals, automated assessment runs, terms versions, and the hash-chained `portal_audit_events` | Managed provider snapshots **plus** logical `mysqldump` exports through `scripts/portal-backup.mjs` or the opt-in workflow | Provision managed MySQL with automated backups and point-in-time recovery; arm the backup workflow with the database URL and private S3 destination secrets |
| Object storage (presigned S3-compatible, reached through `MANUS_API_URL`) | Uploaded participant artefacts referenced by `/manus-storage/<key>` | Provider versioning + lifecycle policy | Enable bucket versioning, object lock if available, and a deletion-protection policy |
| Motoko backend canister | All published and draft content (products, FAQs, site copy) plus admins and submissions policy in stable memory | Stable-memory snapshot on upgrade + periodic export through the admin query surface | Fund the canister, configure the owner principal, and rehearse an upgrade |
| Frontend build artefact | Static bundle and publicly injected `env.json` | Git tag + immutable deploy artefact | Keep the deploy artefact for every released tag; never rebuild an old release from a moving branch |
| Secrets | JWT signing key, OAuth credentials, DB URL, metrics token, webhook URL, `INTAKE_ADMIN_TOKEN`, `ADMIN_TOTP_SECRET` | Secret store only | Rotate on a schedule and after any suspected exposure; never back them up to the repository |
| Intake submissions | Contact, waitlist and participant records in D1 plus attachments in R2, mirrored into Supabase (records table `intake`, objects in the private bucket `intake-attachments`) | Provider-managed durability; export on demand; off-host mirror with `--sync` | Erasure and retention purge are implemented (see below); the export is `node services/intake/scripts/export-submissions.mjs`; the free-plan mirror has no point-in-time backups, so the export is still the primary recovery artefact |
| Careers and recruitment | Candidate applications, assessment runs and submissions, scorecards, gates, interviews, decisions, offers, staff, communications and the hash-chained `rec_audit_event` in D1; application files and assessment artefacts in R2 under `careers/` | Provider-managed durability; owner export from `/admin/recruitment` (Audit/Privacy tab) | D1-only: not mirrored to Supabase. Erasure removes application rows and R2 objects. Use the dashboard export as the recovery artefact before schema changes or retention purges. Seed vacancies are drafts until the owner publishes them (see [`docs/careers-recruitment.md`](../careers-recruitment.md)) |

## Portal MySQL

### Schedule

| Backup | Frequency | Retention | Location |
| --- | --- | --- | --- |
| Provider automated snapshot | Daily (provider minimum) | 30 days | Provider-managed, cross-region if offered |
| Point-in-time recovery log | Continuous | 7 days minimum | Provider-managed |
| Logical `mysqldump --single-transaction --routines --triggers` | Daily | 90 days | Encrypted object storage in a different account or region |
| Quarterly restore drill export | Quarterly | 1 year | Encrypted archive, access-logged |

### Logical dump

The repository tool `scripts/portal-backup.mjs` creates, checksums, and verifies
a logical dump. Run it against a read replica or during a low-traffic window.
The portal writes an append-only hash chain in `portal_audit_events`, so a
restore must not silently rewrite or drop those rows. The tool refuses to
overwrite an existing file, passes the password to `mysqldump` through
`MYSQL_PWD` (never argv or logs), writes mode `0600` files, and removes the
archive if verification fails.

```bash
umask 077
: "${DATABASE_URL:?set DATABASE_URL}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
node scripts/portal-backup.mjs dump --out "portal-${stamp}.sql.gz"
node scripts/portal-backup.mjs verify "portal-${stamp}.sql.gz"
```

`dump` runs `mysqldump --single-transaction --quick --routines --triggers
--set-gtid-purged=OFF --default-character-set=utf8mb4 --no-tablespaces`, streams
it through gzip while hashing, writes the `.sha256` sidecar, then verifies the
archive automatically. `verify` checks the sidecar or `--sha256 <hex>`, gzip
integrity, every required portal table, the audit hash-chain columns (`prevHash`,
`hash`, `hashVersion`), the `portal_audit_chain_state` lock row table, and that
`__drizzle_migrations` recorded at least one applied migration. Unit and CLI
coverage is in `scripts/portal-backup.test.mjs`.

Upload both files to the private backup bucket (server-side encryption, e.g.
`aws s3 cp --sse AES256`), verify the uploaded object's SHA-256 against the
local digest, then delete the local copies and record the object key in the
release log. Never upload a database dump as a GitHub Actions artifact or attach
it to a ticket.

### Opt-in scheduled backup workflow

`.github/workflows/portal-backup.yml` runs the tooling tests on every run and
performs two opt-in jobs:

1. **Portal MySQL** (`OVANITE_PORTAL_BACKUP_ENABLED=true`): creates and verifies a
   dump, uploads the archive and `.sha256` sidecar with `--sse AES256`, re-reads
   the uploaded object to compare SHA-256, then deletes local files.
2. **Intake export** (`OVANITE_INTAKE_BACKUP_ENABLED=true`): runs
   `services/intake/scripts/export-submissions.mjs` using `INTAKE_ADMIN_TOKEN`,
   packages the export, uploads it with `--sse AES256`, verifies the uploaded
   checksum, then deletes local personal data.

Owner setup in repository settings (`Abhijeetjain4075/ovanite`):

1. Provision a **private** S3-compatible bucket in a different account or region
   with versioning on, default encryption on (SSE-S3 or KMS), public access
   blocked, and a 90-day lifecycle rule matching the retention table.
2. Add repository **variables**: `OVANITE_BACKUP_S3_BUCKET`,
   `OVANITE_BACKUP_AWS_REGION`, optional `OVANITE_BACKUP_S3_PREFIX` (base prefix,
   default `ovanite-backups`; the workflow appends `/portal` and `/intake`),
   optional `OVANITE_BACKUP_SSE_KMS_KEY_ID` (enables SSE-KMS instead of AES256), and
   `OVANITE_PORTAL_BACKUP_ENABLED=true` / `OVANITE_INTAKE_BACKUP_ENABLED=true`.
3. Add repository **secrets**: `OVANITE_PORTAL_DATABASE_URL` (read-only backup
   user preferred), `INTAKE_ADMIN_TOKEN` (only for the intake job),
   `OVANITE_BACKUP_AWS_ACCESS_KEY_ID`, and
   `OVANITE_BACKUP_AWS_SECRET_ACCESS_KEY` (least-privilege write to that prefix
   only).
4. Apply migrations `0000`–`0005` to the portal database before enabling the
   portal job; verification requires every table and the migration record.
5. Run the **Portal and intake backups** workflow manually once. Confirm both
   objects exist in the bucket, download the portal archive, and run
   `node scripts/portal-backup.mjs verify <downloaded.sql.gz>`; it must exit `0`.
   Restore it into a disposable database as described in the restore drill.
6. Provider snapshots and point-in-time recovery still must be enabled on the
   managed MySQL; the workflow dump is an additional off-host recovery artefact,
   not a replacement.

Scheduled workflows are disabled after 60 days without a commit in a public
repository. Re-enable from the Actions tab if that happens. Remove the
`OVANITE_*_BACKUP_ENABLED` variables to pause backups.

### Restore drill (never against production)

1. Provision a disposable MySQL 8 instance.
2. `sha256sum -c portal-<stamp>.sql.gz.sha256`.
3. `gunzip -c portal-<stamp>.sql.gz | mysql --default-character-set=utf8mb4 <target>`.
4. Run `pnpm --dir apps/participant-portal db:migrate` and confirm it reports no
   pending migrations. A dump that still needs a migration means the release
   notes and the migration chain drifted.
5. Start the portal against the restored database with a **test**
   `MANUS_JWT_SECRET`, then call `/api/health/ready`. It must return `200` and
   `{"status":"ready"}`; every required table is probed.
6. Spot-check counts:
   ```sql
   SELECT COUNT(*) FROM users;
   SELECT COUNT(*) FROM submissions;
   SELECT COUNT(*) FROM portal_audit_events;
   ```
   Compare with the counts recorded when the dump was taken.
7. Verify audit-chain continuity by reading the most recent events through the
   admin surface; a restore that breaks the chain is a failed drill.
8. Destroy the instance and record the drill result, duration and any anomaly.

**RPO/RTO targets to confirm with the owner:** RPO ≤ 15 minutes (point-in-time
recovery), RTO ≤ 4 hours (restore plus readiness verification). These are targets,
not measured guarantees, until a drill has been timed.

### Retention decisions still open

- How long withdrawn submissions and their evidence must be retained.
- Whether applicant data must be deleted on request, and how that interacts with
  the append-only audit chain (the chain records the event; the payload must be
  purgeable).
- Legal hold requirements for decisions and evaluations.

Until the owner records these, treat all portal data as retained indefinitely and
**do not** enable an automated purge job.

## Object storage

Participant artefacts are written through a presigned URL from the Forge/Manus
storage provider and served back through `/manus-storage/<key>`.

Required provider configuration:

1. Bucket versioning **on**, with a lifecycle rule that expires non-current
   versions after 90 days.
2. Block public access; all reads go through the signed proxy.
3. Server-side encryption with a customer-managed key if the provider supports it.
4. A cross-region replication target, or a documented provider durability
   guarantee if replication is not available.
5. Object-lock or a deletion-protection policy so a compromised key cannot erase
   evidence in one request.

Deletion of a participant's artefacts must be an explicit, audited operation:
remove the object *and* record the deletion in the portal audit chain. A backup
copy surviving in a non-current version is expected and must be documented in the
privacy notice.

## Motoko backend canister

Content lives in stable memory. There is no automatic off-chain backup; the
durable copies are the upgrade snapshot and an intentional export.

### Before every upgrade

```bash
# From the repository root, with the pinned Mops toolchain installed.
mops check backend
node scripts/generate-backend-sbom.mjs --check
# 1. Record the current module hash and cycle balance.
icp canister status backend
# 2. Snapshot stable memory to a local file.
icp canister snapshot create backend --name "pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ)"
# 3. Export the snapshot off the controller machine.
icp canister snapshot download backend <snapshot-id> --output backend-<stamp>.snap
sha256sum backend-<stamp>.snap > backend-<stamp>.snap.sha256
# 4. Deploy the new Wasm.
icp deploy backend
# 5. Verify the public contract survived.
icp canister call backend listPublishedProducts '()'
icp canister call backend listPublishedFaqs '(10 : nat)'
icp canister call backend getSiteContent '()'
icp canister call backend isOwnerClaimed '()'
```

The migration chain must contain exactly one pending migration; the backend
quality workflow enforces this with `scripts/check-backend-migrations.mjs`.

### Rollback

1. Stop traffic to the frontend (or point `backend_canister_id` at the previous
   canister if one is still funded).
2. Restore the pre-upgrade snapshot, then reinstall the previous Wasm from the
   release tag.
3. Re-run the public-contract checks above.
4. Record the incident and the restored snapshot id.

**Cycle balance is availability.** An out-of-cycles canister is a full outage and
cannot be fixed by a backup. Monitor the balance, top up ahead of a threshold, and
keep the controller keys in the same custody model as production secrets.

### Export policy

Export published content (products, FAQs, site copy) monthly through the admin
surface and store it with the same encryption and retention as the MySQL dumps.
This is the only recovery path for content if the canister is lost entirely.

## Frontend release artefacts

- Tag every production release; the tag plus `pnpm-lock.yaml` is the reproducible
  build input.
- Keep the built bundle and the exact `env.json` served in that release. The
  runtime configuration is part of the artefact, not of the repository.
- Retain release artefacts for at least one year, and longer for any release
  referenced in a legal or audit context.
- Never re-deploy an old tag with a rebuilt `env.json` unless the change is
  recorded: a canister id change silently re-points the site.

## Intake submissions and attachments

Participant submissions may carry up to three files (a zip, a tarball, a PDF or
a source file). They are retained exactly as long as the submission they belong
to: deleting the submission means deleting its `intake_file` rows and the R2
objects named by them. Nothing else indexes those objects, so an orphaned row is
the only way to reach a file.

Both operations below are implemented and tested; neither is scheduled, because
scheduling them needs the operator token and a decision about the window.

### Review decisions

An owner decision on a submission or one of its files updates D1's
`review_status` / `reviewed_at` columns and appends a row to
`intake_review_audit` (reference, optional file id, decision, owner email, time).
The audit row holds no name or email of the submitter, and it is not deleted
when a submission is erased: it proves the decision happened without keeping the
personal record. Owner console sessions live in `intake_admin_session` as
SHA-256 digests only; expired rows are removed on each sign-in. The Supabase
mirror copies the review columns; `--sync` replays them.

## Erasure on request

The published privacy notice promises deletion on request. Run:

```bash
node services/intake/scripts/delete-submission.mjs <reference> --yes \
  --token-file ~/.config/ovanite/intake-admin-token
```

The Worker removes the R2 objects, then the file rows and the record in one D1
batch, and logs an `intake_submission_deleted` line with the reference and the
attachment count. A failed object deletion aborts the whole call, leaving the
record intact for a retry. Record the reference, the date and who asked in the
release log: that line is the audit trail.

### Retention purge

The notice states a maximum of 12 months after review. The purge is dry by
default:

```bash
# Report what is due (no deletion).
node services/intake/scripts/delete-submission.mjs --older-than-days 365 \
  --token-file ~/.config/ovanite/intake-admin-token

# Delete the reported set.
node services/intake/scripts/delete-submission.mjs --older-than-days 365 --yes \
  --token-file ~/.config/ovanite/intake-admin-token
```

Run it quarterly or monthly, keep the printed output as the deletion log, and
remember that a cloud provider's own backups may retain a copy for their
snapshot window — say so in the notice if that becomes material.

### The off-host copy in Supabase

The intake service mirrors every record and attachment into Supabase after the
local write commits. It is a copy, not the system of record: on the free plan the
project pauses after a week without traffic and holds no point-in-time backups,
so it must never be the only place a submission exists.

```bash
# Coverage and storage used (counts only).
node services/intake/scripts/export-submissions.mjs --status \
  --token-file ~/.config/ovanite/intake-admin-token

# Replay anything missing. Idempotent: every write is an upsert by record id.
node services/intake/scripts/export-submissions.mjs --sync \
  --token-file ~/.config/ovanite/intake-admin-token
```

`pending` greater than zero means the copy is behind — expected after a pause,
an outage or hitting the 800 MiB object quota. The local copy is complete either
way, and `--sync` repairs the mirror once the project is restored. Restore a
paused project from the Supabase dashboard, then confirm `/healthz` reports
`"mirror":"ok"`; while it reports `unavailable` the intake form keeps working.

A restore drill for the mirror is: `--status` reports `pending` 0, the record
count equals the stored count, and one attachment downloads from the Supabase
dashboard. A drill has not been run against production data yet, so treat the
mirror as validated by construction (schema, RLS and bucket verified; the write
path is exercised in tests) rather than as a proven recovery path.

### Never publish the preview environment

The intake service's preview environment has its own database and bucket and no
operator token. A published preview therefore accepts real visitor data that
nobody can read. Production is the only environment that should be published;
unpublishing leaves the data, secrets and URL in place.

## Secret rotation and retention

- Rotate `MANUS_JWT_SECRET` on a schedule and immediately after suspected
  exposure. Rotation invalidates every session; announce it.
- Rotate `METRICS_TOKEN`, `ERROR_WEBHOOK_URL` credentials, `MANUS_API_KEY`,
  `OVANITE_GITHUB_ACTIONS_TOKEN` and `OVANITE_ASSESSMENT_CALLBACK_SECRET` on the
  same schedule.
- Never store secrets in the repository, in `env.json`, in SBOMs, in CI logs or in
  backup filenames. SBOM generation reads only dependency metadata.
- Audit access to the secret store quarterly.

## What is deliberately not automated here

- Backup scheduling is opt-in and **skipped** until the owner supplies database
  credentials, a private encrypted destination, and enables the workflow
  variables. There is no production deployment yet, so no workflow job has run
  against production data.
- No retention job runs on a schedule. The purge exists and is tested, but
  running it needs the operator token and a reviewed decision, so it is invoked
  by hand and its output is the audit trail.
- No restore has been performed against production data, because there is no
  production deployment yet. The dump/verify tooling and drill steps are tested
  locally only.
