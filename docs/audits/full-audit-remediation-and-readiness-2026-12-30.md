# Ovanite Full Audit, Remediation History, and Production / Enterprise Readiness Report

- **Report date:** 2026-12-30
- **Repository:** `Abhijeetjain4075/ovanite` (public GitHub repository)
- **Branch:** `main` (tracking `origin/main`)
- **Baseline commit:** `53f42ba` (`ci(assessment): add explicit verify mode for runner report validation`)
- **Latest code commit covered:** `e9a25f180e6c3d0de0677235b331f7cbb752b3af` (`fix(intake): check updateRun null return and guard insertScorecard run status`)
- **Cumulative code diff (`53f42ba..e9a25f1`):** **363 files changed, +19,535 insertions / -22,844 deletions** across **19 commits** (including merge commit `3207aa7`)

> **Bottom-line verdict:** Ovanite's codebase, tests, static checks, and CI pipelines are substantially hardened relative to baseline (`53f42ba`), with **0 known production npm vulnerabilities** in both `src/frontend` and `apps/participant-portal`, **0 critical and 0 high** confirmed findings in Cloudflare `run-2`, and green triggered GitHub Actions across recent pushes. **However, Ovanite is NOT yet production-ready or enterprise-ready** because of fail-closed owner-gated configuration (`3` blocking preflight failures and `8` warnings), an inactive production Supabase off-host mirror, unarmed backup and alerting jobs, missing GitHub branch protection and Dependabot settings, pending live migrations, uncompleted automated secondary audit passes (`cross-unit` round 2, `variant search`, `lifecycle`, `entry-point`, full `history`), and the absence of an accredited independent third-party human penetration test against live staging infrastructure.

---

## 1. Chronological Record From Absolute Start

### Phase 1 — Initial Read-Only Full-Depth Audit (2026-12-27, at `53f42ba`)
- Conducted a strictly read-only inspection of all **527 tracked files** (`4,748,212` bytes, `103,648` text lines), **45 remote branches** (at the time), **42 pull requests**, open issue **#8**, **14 registered GitHub workflows** (11 active YAML files on `main` + 3 legacy workflows still `active` remotely), and **4,148 historical git blobs**.
- Ran custom adversarial reproduction scripts (`archive.mjs` zip/gzip bomb inflating 2,068 bytes to 2,097,152 bytes, mixed-case RFC 2046 multipart boundary failure on `/api/careers/applications`, `scan-secrets.mjs` blind spots missing 16/20 synthetic credential shapes, `audit-branches.mjs` crash on unrelated git root `37aae2fd`).
- Built and served `src/frontend/dist/` in headless Chromium with mobile Lighthouse (found Accessibility **96** due to 2.97:1 contrast failure on `#e37725`/`#fcfdff`, plus `/admin` and `/Admin` emitting `index, follow` instead of `noindex, nofollow` and SPA metadata leaking from `/identity-check` onto `/admin`).
- Identified **2 critical** baseline bugs (`src/frontend/vercel.json` invalid JSON from a missing comma; anonymous ICP principal `2vxsx-fae` accepted as `#editor` admin end-to-end) and **26 high** baseline bugs (including `SubmissionStatus.new` vs `new_` decoding mismatch masked by `// @ts-nocheck`, unbounded internal hrefs / UTF-8 list payloads in Motoko, broken PocketIC assertions & fail-open runner, pre-rate-limit 25.5 MiB body buffering, unilateral critical gate dismissal, `INTAKE_ADMIN_TOKEN`-derived TOTP secret coupling, 3 HIGH CVEs in portal lockfile, and `portal-backup.yml` / `portal-alerting.yml` false greens).
- Confirmed **zero real leaked secrets** across all 4,148 git blobs (all 12 regex hits were synthetic test fixtures).

### Phase 2 — Round 1 & Round 2 Remediation on `fix-ovanite-antigravity-2026-12-28` (2026-12-28)
- Created isolated branch `fix-ovanite-antigravity-2026-12-28` from `main` @ `53f42ba` and executed disjoint workstreams across backend, intake, participant portal, frontend, CI/scripts/docs:
  - **Motoko backend (`117dbd0`, `574916d`):** Hardened owner rotation and principal validation (rejecting anonymous `2vxsx-fae` and management canister `aaaaa-aa`), hardened mixins and `content.mo` href/UTF-8 limits, enabled IR checking (`mops check backend`), rebuilt Candid/Wasm/bindings, and strengthened parity gates + PocketIC lane.
  - **Intake service (`97e95d9`, `2a74637`):** Decoupled `ADMIN_TOTP_SECRET` from `INTAKE_ADMIN_TOKEN` (unless `ALLOW_TOKEN_DERIVED_TOTP=1`), fixed mixed-case multipart boundaries, added bounded archive decompression (`archive.mjs`), hardened rate limits and body caps, hardened recruitment critical-gate/adjudication rules, hardened Supabase mirror checks, and expanded unit/regression tests.
  - **Participant portal (`8b672cd`, `1fd279f`, `1c4b6ec`):** Replaced `axios`, eliminated deadlocks via consistent lock ordering (`lockAuditChainState(tx)` first), removed dead template code (`streamdown`/`dompurify`/`parse5`), eliminated HIGH CVEs (`mysql2`, `qs` override to `6.16.1`), hardened client/server auth and validation, and cleaned scaffold TODOs.
  - **Frontend (`1082ddb`, `e4bda11`):** Repaired `src/frontend/vercel.json` syntax + security headers, mounted `InternetIdentityProvider`, fixed `SubmissionStatus.new_` mapping, fixed mobile Lighthouse accessibility (`96 -> 100`), enforced `noindex, nofollow` on admin/private routes, tightened runtime-config and URL guards, and pruned unused dependencies.
  - **CI, scripts, docs (`91b6ad4`):** Hardened all 11 active workflow files, expanded `scripts/scan-secrets.mjs` patterns and history checks, hardened `scripts/preflight-production.mjs`, repaired `scripts/audit-branches.mjs`, and updated operational documentation.
- Merged `fix-ovanite-antigravity-2026-12-28` into `main` at `3207aa7` (verified `1c4b6ec` is an ancestor of `main`).

### Phase 3 — Post-Merge CI & Backend Stabilization (2026-12-28)
- `4955c56`: Removed extra trailing blank lines flagged by `git diff --check`.
- `bfdea64`: Pointed `check-stable` at `backend.most` and scoped `lintoko` rules.
- `2d01552`: Handled nested callback parentheses in `scripts/normalize-generated-candid-options.mjs` and aligned `src/frontend/src/backend.ts`.
- `d8fdc1a`: Aligned backend smoke-test trap assertions with hardened mixins and `content.mo`.

### Phase 4 — Cloudflare `security-audit-skill` Installation, `run-1` Execution & Remediation (`f680b02`)
- Installed and executed `cloudflare/security-audit-skill` (`skill 095116d14429`) across all **38/38 source units** (`~/security-audit-skill/ovanite/run-1/FINAL-REPORT.md`), producing **108 baseline findings** at `d8fdc1a` (`critical 1, high 4, medium 28, low 75; 26 facts for owners`) plus **1** new low finding (`u030` `sidebar.tsx:86` cookie attributes).
- Remediated across **69 files (`+3,862 / -817`)** in `f680b02`:
  - Workflows: sanitized `/healthz` stdout in `intake-keepalive.yml`, wired `OVANITE_BACKUP_SSE_KMS_KEY_ID` and required origin in `portal-backup.yml`.
  - Portal: added MySQL strict TLS translation in `server/db.ts`, added migration `0006_identity_collation_and_active_repo_unique.sql` (`utf8mb4_bin` on `users.openId` + `activeRepositoryKey` releasing `'withdrawn'`), enforced verbatim `openId` checks in `db.ts`/`access.ts`/`oauth.ts`/`router.ts`, isolated per-surface rate-limit maps and overflow buckets, cancelled active assessment runs on `repositoryUrl` change, fixed `tRPC` error formatter stack-trace stripping, Unicode/control/bidi handling in `assessmentCallback.ts`, `normalizeRepositoryKey` canonicalization, `currentTerms` projection, `detailMine` audit event filtering, `SubmitPage` terms checkbox reset, `AdminSubmissionPage` rubric version pinning, `safeMailto` validation, `vite.config.ts` `allowedHosts` and `fs.deny`, and `main.tsx` dev-only bearer guard.
  - Intake: right-to-left `x-forwarded-for` parsing (`trustForwardedFor` default `false`), bounded multipart boundary checks, adjudication supersession, top-level RBAC gate in `recruitment-admin.js`, `generateReference` 80-bit entropy, duplicate-application reference redaction, per-reference status rate limiting, `intake_rate` pruning, `/healthz` caching (`cachedHealthz`), `admin-page.js` DOM clearing on logout/401, `core.js` `finally` mirror reconciliation, `mirror-supabase.js` fail-closed quota RPC + partial upload cleanup, `archive.mjs` control/bidi/NTFS colon guards, `export-submissions.mjs` `validateObjectKey` and `printTable` sanitization, `admin-code.mjs` secret-file guidance.
  - Scripts & frontend: hardened `preflight-production.mjs`, `scan-secrets.mjs`, `portal-backup.mjs`, `load-test.mjs`, `check-portal-alerts.mjs`, `generate-backend-sbom.mjs`, `.github/assessment/opengrep-rules.yml`, `sidebar.tsx`, `CareerStatus.tsx`, and `productImageUrl.ts`.
- All **6/6** GitHub Actions workflows passed on `f680b02`.

### Phase 5 — OSV Dependency Remediation, Motoko Review & `u026`/`u028–u031`/`u033` Closure (`330315c`)
- Ran OSV dependency lookup across **735 packages** (`116` direct; `pnpm-lock.yaml` + `apps/participant-portal/pnpm-lock.yaml`) — remediated **`149 -> 1`** advisory:
  - Remaining advisory: `GHSA-67mh-4wv8-2f99` (`esbuild@0.18.20`, moderate, `dev=true`), pulled exclusively via `drizzle-kit@0.31.5 -> @esbuild-kit/esm-loader@2.6.5 -> @esbuild-kit/core-utils@3.3.2`.
  - Upgraded `pnpm` (`10.18.0 -> 10.34.10`), `sharp` (`0.34.5 -> ^0.35.6`), frontend `vite`/`vitest`/`jsdom`, portal `tailwindcss`/`@tailwindcss/vite`/`vite`/`vitest`, and transitive overrides in `pnpm-workspace.yaml` / `apps/participant-portal/pnpm-workspace.yaml`.
- Audited all **22 `src/backend/*.mo`** files; hardened `src/backend/lib/content.mo` (`localhost.localdomain`, `home.arpa`, `.home.arpa`), updated stale `src/backend/mixins/api-doc.mo`, and rebuilt `src/backend/dist/backend.wasm` (`backend.did` unchanged, 48 Candid methods).
- Closed `u026`, `u028–u031`, `u033` (`sidebar.tsx` cookie flags, `carousel.tsx` `reInit` listener leak, `productImageUrl.ts` `192.88.99.0/24`).
- All **5/5** triggered workflows passed on `330315c` (plus `Portal and intake backups` run `52735389867` passed).

### Phase 6 — Secondary Cloudflare Audit (`run-2`), Vendored Dep Inspection & Residual Hardening (`86987c3`)
- Generated `~/security-audit-skill/ovanite/run-2/` packets (`check-001`..`check-011`, `cross-unit/x001`..`x005`, `deps-reach/x001`, `entry`, `lifecycle`, `history`, `variants`), inspected vendored `.mops/caffeineai-oql@0.6.2` and `@caffeineai/core-infrastructure`, checked GitHub repo settings (read-only), and performed static repo-wide sink scans (`dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `insertAdjacentHTML`, `eval`/`new Function`, `sql.raw`, `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED` — clean in production code).
- Fixed residual defects uncovered by the secondary check (**24 files, `+1,968 / -63`**):
  - **Portal JWT session revocation (`F-f128ad9d59` / `F-b52771e91b`):** Added `users.sessionVersion` via [0007_user_session_version.sql](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/drizzle/0007_user_session_version.sql), [0007_snapshot.json](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/drizzle/meta/0007_snapshot.json), [_journal.json](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/drizzle/meta/_journal.json), [schema.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/drizzle/schema.ts), [`incrementUserSessionVersion`](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/db.ts#L222-L234), [routers.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/routers.ts), [oauth.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/_core/oauth.ts), and [sdk.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/_core/sdk.ts) (preserving external cron JWT compatibility while rejecting missing/mismatched `sv` for human sessions).
  - **Portal `projectId` & TLS readiness (`F-44fd44c51d`, `F-0f63849d7d`):** Changed `projectId` checks in [sdk.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/_core/sdk.ts#L406-L430) to fail closed when missing/non-string; reused `parseMysqlPoolOptions` in [readiness.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/apps/participant-portal/server/_core/readiness.ts).
  - **Intake & recruitment (`F-3bad058ae6`, `F-e4596bb201`, `F-9a060de08a`, `F-4c5747e389`, `F-03b4b18d82`, `F-446fef6336`, `F-09d42dc8dd`, `F-f44b0054a5`, `F-383233e60c`):** Removed leaked `reference` on concurrent `DUPLICATE` race in [core.js](file:///home/antigravity/Abhijeetjain4075/ovanite/services/intake/src/core.js#L549); replaced unbounded `arrayBuffer()` in `export-submissions.mjs` with `readResponseBytesBounded()` + SHA-256 check + sanitized error text; added `expectedStatus` optimistic guards in `recruitment-store.js` and `recruitment-admin.js` (returning `409 conflict` on vacancy, application, privacy, and offer races with offer rollback); rejected gate updates on cancelled runs (`409 run_cancelled`); re-verified staff status/role after token claim and session creation (deleting session on mid-exchange revocation); hardened `recruitment-page.js` (`clearSessionState` on `401`, `sessionEpoch` guard, `selectedApplicationId` reset, `try/catch` logout).
  - **Frontend & preflight (`F-9662e9481e`, `F-9ede7cf994`, `F-c12d64ad90`):** Rejected `2vxsx-fae` and `aaaaa-aa` in `isCanonicalPrincipal` ([preflight-production.mjs](file:///home/antigravity/Abhijeetjain4075/ovanite/scripts/preflight-production.mjs#L187-L196)); required explicit click-to-preview for published external product image URLs in [AdminProducts.tsx](file:///home/antigravity/Abhijeetjain4075/ovanite/src/frontend/src/pages/admin/AdminProducts.tsx#L209); added `hasDangerousHrefEncoding` and `hasDotSegment` in [siteCopy.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/src/frontend/src/lib/siteCopy.ts); aligned `publicFormsExplicitlyDisabled` (`false`/`0`/`no`/`off`) in [generate-runtime-config.mjs](file:///home/antigravity/Abhijeetjain4075/ovanite/src/frontend/scripts/generate-runtime-config.mjs); updated `useClaimOwner` JSDoc in [useAdminTeam.ts](file:///home/antigravity/Abhijeetjain4075/ovanite/src/frontend/src/hooks/useAdminTeam.ts).
- Merged all **109** `run-2` verdicts and `deps-reach-replies/x001.json` into `~/security-audit-skill/ovanite/run-2/FINAL-REPORT.md`.
- All **6/6** GitHub Actions runs on `86987c3` (including `Intake keepalive` `52744697187`) passed.

### Phase 7 — Deep Re-Check of `86987c3` & Scorecard Race Fix (`e9a25f1`)
- Re-reading the diff of `86987c3` uncovered a real bug: [`updateRun`](file:///home/antigravity/Abhijeetjain4075/ovanite/services/intake/src/recruitment-store.js#L883-L909) returns `null` (not `false`) on `0` changed rows, making `if (transitioned === false)` in [recruitment-admin.js](file:///home/antigravity/Abhijeetjain4075/ovanite/services/intake/src/recruitment-admin.js) dead code.
- Changed `transitioned === false` to `!transitioned`, hardened [`insertScorecard`](file:///home/antigravity/Abhijeetjain4075/ovanite/services/intake/src/recruitment-store.js#L969-L1044) to enforce `AND status IN ('submitted', 'reviewing')` on both `INSERT` and amendment `UPDATE` and return a boolean, handled `inserted === false` with `409 run_status_conflict`, and added two regression tests in [round2-regressions.test.mjs](file:///home/antigravity/Abhijeetjain4075/ovanite/services/intake/test/round2-regressions.test.mjs#L246-L329).
- Both triggered GitHub Actions workflows on `e9a25f1` (`52781457377`, `52781457510`) passed.

### Phase 8 — Final Leftover Check & Consolidation Document (2026-12-30)
- Re-verified clean working tree, `0 0` sync with `origin/main`, `git stash list` empty, zero untracked non-ignored files, `services/intake/sites.deploy.json` manifest parity (`1/1`), live `preflight-production.mjs` refusal output (`3` blocking gates, `8` warnings), live intake `/healthz` response (`{"ok":true,"store":"d1","mirror":"not_configured"}`), and live GitHub repository posture.
- Added this canonical summary report at `docs/audits/full-audit-remediation-and-readiness-2026-12-30.md`.

---

## 2. Complete Commit Ledger (`53f42ba..e9a25f1`)

| Commit | Date | Diff Stat | Summary |
| --- | --- | --- | --- |
| `117dbd0` | 2026-12-28 | 26 files, +1,461 / -528 | Harden Motoko modules, enable IR checks, rebuild bindings and PocketIC tests |
| `97e95d9` | 2026-12-28 | 28 files, +1,432 / -550 | Harden intake auth/TOTP, recruitment gates, archives, mirror, and tests |
| `8b672cd` | 2026-12-28 | 69 files, +1,547 / -7,236 | Eliminate portal CVEs, remove dead template code, harden client/server |
| `1082ddb` | 2026-12-28 | 94 files, +2,906 / -1,189 | Repair `vercel.json`, tighten runtime/URL guards, hit 100 mobile a11y |
| `574916d` | 2026-12-28 | 18 files, +962 / -266 | Harden owner rotation, mixins, parity gates, and PocketIC lane |
| `2a74637` | 2026-12-28 | 14 files, +319 / -95 | Close Round-2 intake auth, archive, mirror, and recruitment flaws |
| `1fd279f` | 2026-12-28 | 82 files, +736 / -8,885 | Replace `axios`, prevent deadlocks, prune dead code, harden portal UI/API |
| `e4bda11` | 2026-12-28 | 52 files, +464 / -1,701 | Mount `InternetIdentityProvider`, harden URL/runtime guards, prune frontend deps |
| `91b6ad4` | 2026-12-28 | 40 files, +2,597 / -550 | Harden CI workflows, security gates, configs, and docs |
| `1c4b6ec` | 2026-12-28 | 5 files, +6 / -43 | Override `qs` to `6.16.1` for zero prod CVEs and clean scaffold TODOs |
| `3207aa7` | 2026-12-28 | Merge commit | Merge `fix-ovanite-antigravity-2026-12-28` into `main` |
| `4955c56` | 2026-12-28 | 13 files, -13 | Remove extra trailing blank lines flagged by `git diff --check` |
| `bfdea64` | 2026-12-28 | 1 file, +7 / -2 | Point `check-stable` at `backend.most` and scope `lintoko` rules |
| `2d01552` | 2026-12-28 | 3 files, +27 / -2 | Handle nested callback parens in Candid normalizer and align `backend.ts` |
| `d8fdc1a` | 2026-12-28 | 1 file, +2 / -2 | Align backend smoke-test trap assertions with hardened mixins and `content.mo` |
| `f680b02` | 2026-12-30 | 69 files, +3,862 / -817 | Remediate Cloudflare `run-1` audit findings across all subsystems |
| `330315c` | 2026-12-30 | 19 files, +1,978 / -1,744 | Remediate OSV advisories (`149 -> 1`), harden Motoko URL/docs, close `u026`/`u028–u031`/`u033` |
| `86987c3` | 2026-12-30 | 24 files, +1,968 / -63 | Remediate secondary Cloudflare audit findings and add portal session revocation (`0007`) |
| `e9a25f1` | 2026-12-30 | 3 files, +112 / -9 | Fix `updateRun` `null` return check and guard `insertScorecard` run status |

*(Total net diff from `53f42ba` to `e9a25f1`: **363 files changed, +19,535 / -22,844**.)*

---

## 3. Verification Evidence Matrix

### Local Verification (most recent run per suite)

| Suite / Gate | Command | Result |
| --- | --- | --- |
| Intake unit & regression tests | `node --test services/intake/test/*.test.mjs` | **185/185 passed** (43 suites, 0 failed) |
| Intake deploy manifest parity | `node --test services/intake/test/deploy-manifest.test.mjs` | **1/1 passed** |
| Participant portal check / test / build | `pnpm --dir apps/participant-portal run check && test && build` | `tsc --noEmit` ok, **173/173 passed** (24 files), Vite + esbuild built |
| Participant portal prod audit | `pnpm --dir apps/participant-portal audit --prod` | **0 known vulnerabilities** |
| Frontend check / typecheck / test / build | `pnpm --dir src/frontend run check && typecheck && test && build` | Biome + `tsc` ok, **219/219 Vitest** (41 files) + **22/22 runtime-config**, Vite built |
| Frontend prod audit | `pnpm --dir src/frontend audit --prod` | **0 known vulnerabilities** |
| Repository script tests | `node --test scripts/*.test.mjs` | **66/66 passed** (10 suites) |
| Secret & history scan | `node scripts/scan-secrets.mjs` | Clean (`469` tracked, `773` historical, `4,850` blobs) |
| Production preflight self-test | `node scripts/preflight-production.mjs --self-test` | Armed and refuses unconfigured repo |
| Backend migration invariants | `node scripts/check-backend-migrations.mjs` | OK (`4` migrations, `1` pending: `20261029_150000.mo`) |
| Portal migration invariants | `node scripts/check-portal-migrations.mjs` | OK (`8` migrations, chain intact) |
| Backend contract parity & SBOM | `verify-backend-contract-parity.mjs`, `generate-backend-sbom.mjs --check` | OK (`backend.did` unchanged, 48 Candid methods) |
| Workflow YAML validation | `ruby -ryaml` over `.github/workflows/*.yml` | **11/11 valid** |
| Live intake health probe | `curl -fsS https://ovanite-intake-gn5iks.freebuff.site/healthz` | `{"ok":true,"store":"d1","mirror":"not_configured"}` |

### GitHub Actions Evidence on `main`

| Workflow | Latest Run ID | Commit | Conclusion |
| --- | --- | --- | --- |
| Intake service | `52781457377` | `e9a25f1` | `success` |
| Dependency, secret, configuration, and SBOM scanning | `52781457510` | `e9a25f1` | `success` (7/7 jobs) |
| Intake keepalive | `52744697187` | `86987c3` | `success` |
| Frontend quality and public metadata (incl. E2E smoke) | `52735880392` | `86987c3` | `success` |
| Participant portal quality and security (incl. Trivy & workflow lint) | `52735880472` | `86987c3` | `success` |
| Production release gates | `52735880485` | `86987c3` | `success` |
| Portal and intake backups | `52735389867` | `330315c` | `success` *(real backup jobs skipped until secrets/vars are set)* |
| Backend source quality | `52685046437` | `330315c` | `success` *(not path-triggered on `86987c3`/`e9a25f1`)* |
| Portal alerting | `52729967802` | `330315c` | `skipped` *(unarmed until vars/secrets and live portal exist)* |

---

## 4. Cloudflare Security Audit Summary (`run-1` -> `run-2`)

- **`run-1` (baseline at `d8fdc1a`):** 38/38 source units reviewed; **108 baseline findings** (`critical 1, high 4, medium 28, low 75; 26 facts for owners`) + 1 new low (`sidebar.tsx`). OSV lookup covered **735 packages** (`116` direct, `0` skipped) and returned **1 advisory** (`GHSA-67mh-4wv8-2f99`, `esbuild@0.18.20`, `dev=true`).
- **`run-2` (second check at `86987c3`):** Verdicts saved for all **109** findings (`check-001.json`..`check-011.json`) and `deps-reach-replies/x001.json` (`A-001` = `no-defect`, dev-only CLI dependency under `drizzle-kit` that never runs an esbuild dev server):
  - **90 refuted (fixed in code)**
  - **19 confirmed** (`0 critical`, `0 high`, `4 medium`, `15 low`; `5` facts for owners)
  - *(Note: 3 entries recorded in `run-2` turned out on fresh re-inspection to be already mitigated further or strictly policy-scoped: `F-4753016df3` — `src/frontend/vercel.json:18` now lists exact ICP origins `https://icp-api.io https://icp0.io https://ic0.app` with no wildcard `https://*.icp0.io`; `F-3b2b029548` — `storageProxy.ts:18` permits an empty allowlist only when `NODE_ENV` is `"development"` or `"test"` and fails closed when `"production"` or unset; `F-4f05895695` — public vacancy reads emit `public, max-age=30, stale-while-revalidate=60` rather than disabling caching.)*

---

## 5. Everything That Still Limits Production and Enterprise Readiness

### A. Hard Owner-Gated / Fail-Closed Launch Blockers (Live `preflight-production.mjs` Output)

Running `node scripts/preflight-production.mjs` currently fails with **3 blocking gates and 8 warnings**:

1. **`backend.owner-principal` (FAIL):** `ownerPrincipalText` is `null` in `src/backend/lib/admin.mo:23` — no owner can claim or administer the Motoko canister.
2. **`frontend.runtime-config` (FAIL):** `OVANITE_BACKEND_HOST` and `OVANITE_BACKEND_CANISTER_ID` are unset placeholders (no funded mainnet canister).
3. **`portal.runtime-config` (FAIL):** `MANUS_PROJECT_ID`, `OWNER_OPEN_ID`, `MANUS_JWT_SECRET` (≥32 bytes), `MANUS_OAUTH_API_URL` (HTTPS), and `DATABASE_URL` (`mysql://` with strict TLS) are unset.
4. **Public write switches still closed (intentional):** `publicSubmissionWritesEnabled = false` (`src/backend/lib/submission-policy.mo:8`) and `publicAnalyticsWritesEnabled = false` (`src/backend/lib/analytics-policy.mo:10`).
5. **Legal copy unseeded (WARN):** `privacyBody` and `termsBody` seed `null` (`src/backend/main.mo:246-247`); reviewed legal text must be published before public launch.
6. **Optional frontend/portal config unset (WARN):** `ii_derivation_origin`, `storage_gateway_url`, `project_id`, `intake_api_origin` (non-Vercel builds), `METRICS_TOKEN` (`/api/metrics` disabled `404`), automated static-assessment callback vars, and `RELEASE` / `GIT_SHA` (`release=unknown`).

### B. Independent Assurance & Audit Process Gaps

1. **No true independent third-party human penetration test:** All audits in this session were performed by an AI assistant in the same VM/session against source code and local tests. Enterprise launch requires an accredited external human penetration test against live staging endpoints (covering auth flows, IdP integration, Cloudflare edge rules, R2/Supabase IAM, D1/MySQL concurrency, and IC canister calls).
2. **`run-2` report status is `INCOMPLETE`:** The automated `cross-unit` round 2 pass, `variant search` (4 findings: `F-b3d19c4e3b`, `F-fde9747946`, `F-97227e47aa`, `F-08f25510b6`), `lifecycle`, `entry-point`, and full `history` passes were not executed as completed standalone scripts, and the local clone is shallow (`100` commits on `main`; `545` across refs).
3. **PocketIC not installed locally:** Backend IC canister replica tests run in GitHub CI (`backend-quality.yml`), not inside this local container.

### C. GitHub Repository Governance & Supply-Chain Posture (Read-Only Observations)

1. **`main` branch protection disabled (`HTTP 404`):** No required status checks, PR reviews, or force-push restrictions on `main`.
2. **Security settings disabled:** `dependabot_security_updates`, `secret_scanning_non_provider_patterns`, and `secret_scanning_validity_checks` are all `disabled` (`secret_scanning` and `secret_scanning_push_protection` are `enabled`).
3. **3 legacy workflows still `active` remotely:** `.github/workflows/motoko-backend-quality.yml`, `.github/workflows/ovanite-frontend-quality.yml`, and `.github/workflows/participant-portal-dependency-refresh.yml` remain registered in GitHub even though their YAML files are removed from `main`.
4. **46 remote branches (0 tags):** Legacy unrelated-root (`37aae2fd`) branches remain published publicly (historically noted to contain `ovanite_repository_audit.pdf` and older scaffold files).
5. **Open release gate issue #8:** Still open tracking mainnet canister, Vercel env vars, `ownerPrincipalText`, and storage gateway verification.
6. **Unlocked transitive installs in CI (`F-f6ff800bd6`, low):** `.github/workflows/backend-quality.yml:91,94,135` runs global `npm install` for pinned top-level versions (`ic-mops`, `@icp-sdk/icp-cli`, `@icp-sdk/ic-wasm`, `pnpm`, `@caffeineai/bindgen`) without `--ignore-scripts` or a transitive lockfile.
7. **Upstream `drizzle-kit` advisory (`GHSA-67mh-4wv8-2f99`, dev-only):** `drizzle-kit@0.31.5` (and upstream `0.31.11`) transitively pins `@esbuild-kit/esm-loader -> esbuild@0.18.20`; not reachable in production runtime, monitor upstream for removal.
8. **No public advisory feed for `mops.lock`:** Motoko packages lack an npm/OSV-equivalent automated advisory feed.

### D. Live Infrastructure, Backup, Alerting & Migration Gaps

1. **Production Supabase mirror is INACTIVE:** Live `https://ovanite-intake-gn5iks.freebuff.site/healthz` returned `{"ok":true,"store":"d1","mirror":"not_configured"}` on 2026-12-30. D1 is currently an unbacked-up single point of failure for live intake/careers data.
2. **Scheduled backups & alerting are unarmed:** `portal-backup.yml` skips both actual backup jobs until secrets/vars are configured, and `portal-alerting.yml` skips evaluation on every scheduled run (`52729967802`).
3. **No live load testing performed:** `scripts/load-test.mjs` harness is verified locally, but no real deployed HTTPS target has been load-tested or SLO-measured.
4. **Pending migrations not yet applied to live environments:** Backend migration `20261029_150000.mo` (1 pending) and portal migrations `0006_identity_collation_and_active_repo_unique.sql` + `0007_user_session_version.sql` must be applied and verified against live production databases before enabling traffic.
5. **Audit log tamper-evidence limit (`F-0486f2b364`, low):** Portal audit chain uses unkeyed SHA-256 without an external WORM/KMS-signed anchor; an attacker with direct DB write access could rewrite the full chain.

### E. Remaining Architectural, Conditional, Policy & Vendored Code Items (`run-2`)

| ID | Severity | Location | Status / Limitation |
| --- | --- | --- | --- |
| `F-fde9747946` | medium | `apps/participant-portal/drizzle/0006_identity_collation_and_active_repo_unique.sql:4` | Policy trade-off: `withdrawn` releases `activeRepositoryKey`; `rejected`, `not_eligible`, and `archived` intentionally retain the lock pending support intervention |
| `F-8008df72e8` | low | `apps/participant-portal/server/portal/router.ts:62,439` | Capped at `MAX_SUBMISSIONS_PER_USER=25`, but non-withdrawn terminal rows retain `activeRepositoryKey` |
| `F-97227e47aa` | medium (cond.) | `apps/participant-portal/client/src/const.ts:40` | OAuth uses `__Host-` nonce `state` CSRF protection, not PKCE (`code_challenge`); conditional on external Manus OAuth server enforcement |
| `F-b3d19c4e3b` | medium (cond.) | `services/intake/src/worker.js:376` | Defaults `TRUST_CF_CONNECTING_IP='1'` for Cloudflare Workers; must be set to `'0'` if deployed outside Cloudflare |
| `F-08f25510b6` | medium (cond.) | `services/intake/src/rate-limit.js:127` | Falls back to shared `'unknown'` bucket if neither trusted proxy header is present |
| `F-75f86e1b0f` | low | `apps/participant-portal/server/portal/router.ts:369,499` | `saveDraft` and `updateSubmitted` acquire `lockAuditChainState(tx)` before checking `unchanged` |
| `F-f765d5837e` | low | `apps/participant-portal/server/portal/router.ts:455,514` | Generic `409 CONFLICT` on duplicate `repositoryKey` is an inherent existence oracle for active global uniqueness |
| `F-9bbb9f19cb` | low | `apps/participant-portal/server/portal/router.ts:716,746` | `requestAutomatedAssessment` calls `resolvePublicGitHubRevision()` before counting failed attempts against the 5/hour staff quota |
| `F-b62a77baf1` | low | `services/intake/scripts/export-submissions.mjs:343` | CLI export checks final segment symlinks rather than every ancestor directory |
| `F-7ee7ad11ad` | low | `services/intake/src/admin.js:123` | Rotating `ADMIN_TOTP_SECRET` does not revoke existing D1 owner sessions (8h absolute TTL) |
| `F-401e9418e0` | low | `services/intake/src/mirror-supabase.js:339` | Supabase mirror quota check is non-atomic under concurrent uploads (partial uploads cleaned on error) |
| `F-a3a61632a1` | low | `services/intake/src/recruitment-admin.js:189,1861` | Owner-only adjudication trusts owner-supplied `adjudicatorEmail` instead of a second adjudicator session |
| `F-4b7bd72878` | low | `services/intake/src/recruitment-page.js:3` | `#reviewer=<token>` exchanges automatically on open rather than waiting for an explicit confirmation click |
| `F-bac2485673` | low | `services/intake/src/recruitment-schema.js:1` | D1 recruitment schema relies on application checks rather than enforced SQLite `FOREIGN KEY` constraints |
| `F-4753016df3` | low (stale in `run-2`) | `src/frontend/vercel.json:18` | Already lists exact origins (`icp-api.io`, `icp0.io`, `ic0.app`), no wildcard `*.icp0.io` |
| `F-3b2b029548` | low (cond.) | `apps/participant-portal/server/_core/storageProxy.ts:18` | Fails closed in production and when `NODE_ENV` is unset; allows empty host allowlist only in `development`/`test` |
| `F-4f05895695` | low (cond.) | `services/intake/src/recruitment-core.js:117` | Emits `public, max-age=30, stale-while-revalidate=60`; relies on Cloudflare/edge WAF rate limiting |
| Vendored `.mops/` | note | `caffeineai-oql@0.6.2` (`Json.mo`, `Executor.mo`) | Auth guards (`#controllerOnly`, `listPublished*`) verified, but no JSON byte/nesting cap, `parseNat` cap, or `select` column cap beyond IC replica limits |
| Vendored frontend | note | `@caffeineai/core-infrastructure` (`config.js`, `useInternetIdentity.js`) | `config.js:23` fetches `env.json` without `cache: "no-store"`; `useInternetIdentity.js:219-225` swallows finish errors (mitigated because backend verifies caller principal directly) |

---

## 6. Leftover / Uncommitted Audit Verification (2026-12-30)

Before adding this document, the repository was verified completely clean and synchronized:
- `git status -sb`: `## main...origin/main` (0 ahead, 0 behind, `e9a25f1`)
- `git ls-files -m -d -o --exclude-standard`: empty (zero modified, deleted, or untracked files)
- `git stash list`: empty
- Only ignored local artifacts exist (`node_modules/`, `.mops/`, `src/frontend/dist/`, `apps/participant-portal/dist/`, `src/frontend/test-results/`, `src/backend/dist/.backend.buildlock`).
- Earlier remediation branch `fix-ovanite-antigravity-2026-12-28` (`1c4b6ec`) and `origin/freebuff/9f99c6a3b4898e545f68fb65` (`a8748dd`) are both ancestors of `main`.

---

## 7. Prioritized Checklist to Reach Production & Enterprise Launch

1. **Owner inputs & secrets:** Set `ownerPrincipalText` in `src/backend/lib/admin.mo`, fund/deploy the IC canister (`OVANITE_BACKEND_CANISTER_ID`), configure portal env vars/secrets (`MANUS_*`, `OWNER_OPEN_ID`, strict-TLS `DATABASE_URL`, `METRICS_TOKEN`, `RELEASE`), configure `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` on the intake Worker, and publish reviewed `privacyBody` and `termsBody`.
2. **GitHub governance:** Enable branch protection & required status checks on `main`, enable Dependabot security updates + non-provider secret patterns + validity checks, remove the 3 stale active workflows, and prune/clean the 38 unrelated-root legacy branches (after archiving any desired reference).
3. **Database migrations & backups:** Apply and verify `20261029_150000.mo` (backend) and `0006` + `0007_user_session_version.sql` (portal MySQL); arm `portal-backup.yml` (with `OVANITE_BACKUP_SSE_KMS_KEY_ID`) and `portal-alerting.yml`, and verify a real backup restore drill.
4. **Edge & observability:** Confirm Cloudflare overwrites `CF-Connecting-IP` (or set `TRUST_CF_CONNECTING_IP=0`), add WAF/edge rate limiting on public endpoints including `/api/careers/vacancies*`, run `scripts/load-test.mjs` against live staging, and add an external WORM/KMS-signed anchor for audit chains.
5. **Engineering follow-ups:** Lock transitive CI installs in `backend-quality.yml` with `--ignore-scripts`, monitor upstream `drizzle-kit` for `esbuild@0.18.20` removal, consider PKCE (if supported by Manus OAuth), ancestor symlink checks in `export-submissions.mjs`, and explicit click confirmation on `#reviewer=` invites.
6. **External assurance:** Unshallow history and finish standalone automated `cross-unit` / `variant` / `lifecycle` / `entry-point` / `history` passes, then commission an **accredited independent third-party human penetration test** against the live staging environment prior to flipping `publicSubmissionWritesEnabled` / `publicAnalyticsWritesEnabled` to `true`.
