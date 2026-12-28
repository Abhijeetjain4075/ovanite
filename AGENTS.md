# Project Guidance

## User Preferences

[No preferences yet]

## Verified Commands

**Frontend** (run from `src/frontend/` or via `pnpm --dir src/frontend`):

- **install**: `pnpm install --prefer-offline`
- **typecheck**: `pnpm typecheck`
- **lint / format check**: `pnpm check` (`pnpm fix` to auto-fix)
- **test**: `pnpm test`
- **build**: `pnpm build`

**Backend** (run from repo root with `mops` / `caffeine-bindgen` on `PATH`):

- **install**: `mops install`
- **typecheck**: `mops check backend` (IR checking is enabled in `mops.toml`)
- **build**: `mops build backend`
- **parity / migrations / SBOM**: `node scripts/verify-backend-contract-parity.mjs`, `node scripts/check-backend-migrations.mjs`, `node scripts/generate-backend-sbom.mjs --check`
- **PocketIC tests**: `node test/pocketic/run-backend-lane.mjs`

**Intake service** (run from repo root):

- **test**: `node --test services/intake/test/*.test.mjs`

**Participant portal** (run from `apps/participant-portal/` or via `pnpm --dir apps/participant-portal`):

- **typecheck**: `pnpm check`
- **test**: `pnpm test`
- **build**: `pnpm build`

**Repository scripts & gates** (run from root):

- **generate bindings**: `pnpm bindgen` (required after changing Motoko public methods; run `node scripts/normalize-generated-candid-options.mjs` if needed)
- **script tests**: `node --test scripts/*.test.mjs`
- **secret scan**: `node scripts/scan-secrets.mjs`
- **preflight self-test**: `node scripts/preflight-production.mjs --self-test`
- **portal migrations check**: `node scripts/check-portal-migrations.mjs`

## Head Metadata (SEO and Link Previews)

`src/frontend/index.html` ships static social-sharing tags: `description`, `robots`,
canonical-facing Open Graph metadata, `twitter:card`, and an `Organization`/`WebSite`
JSON-LD graph. Per-route values are applied at runtime by
`src/frontend/src/components/layout/PageMeta.tsx`, which rewrites title/description,
canonical, robots, Open Graph and Twitter tags. Every public route uses the first-party
1200×630 share image at `src/frontend/public/assets/images/ovanite-social.png`; admin and
private routes emit `noindex, nofollow`.

Rules when changing this metadata:

- **Never remove the static meta tags.** Update them instead.
- Keep `og:title` identical to `<title>`, and `og:description` identical to the `description`
  meta tag.
- Keep the share image path and dimensions aligned with the real `1200x630` asset.
- `robots.txt`, `sitemap.xml` and `llms.txt` use `__PUBLIC_ORIGIN__`; the build materializes
  the canonical origin and fails on unresolved tokens or non-canonical sitemap URLs.

## Learnings

[No learnings yet]
