# Project Guidance

## User Preferences

[No preferences yet]

## Verified Commands

**Frontend** (run from `src/frontend/`):

- **install**: `pnpm install --prefer-offline`
- **typecheck**: `pnpm typecheck`
- **lint fix**: `pnpm fix`
- **build**: `pnpm build`

**Backend** (run from `src/backend/`):

- **install**: `mops install`
- **typecheck**: `mops check --fix`
- **build**: `mops build`

**Backend and frontend integration** (run from root):

- **generate bindings**: `pnpm bindgen` This step is necessary to ensure the frontend can call the backend methods.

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
