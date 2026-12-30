/** Canonical public origin used across canonical tags, Open Graph, and JSON-LD. */
export const DEFAULT_PUBLIC_ORIGIN = "https://ovanite.vercel.app";

/** First-party 1200x630 social preview image served from the public site. */
export const SOCIAL_IMAGE_PATH = "/assets/images/ovanite-social.png";

/** Absolute default share image for metadata rendered outside a live page. */
export const DEFAULT_SOCIAL_IMAGE = `${DEFAULT_PUBLIC_ORIGIN}${SOCIAL_IMAGE_PATH}`;

/**
 * Canonical public origin pinned to the configured production origin so preview
 * deployments never emit self-referential preview canonicals.
 */
export function currentPublicOrigin(): string {
  const configured =
    typeof import.meta !== "undefined" && import.meta.env?.VITE_PUBLIC_ORIGIN;
  if (
    typeof configured === "string" &&
    configured.trim().startsWith("https://")
  ) {
    try {
      const parsed = new URL(configured.trim());
      if (parsed.protocol === "https:" && parsed.origin === configured.trim()) {
        return parsed.origin;
      }
    } catch {
      // Fall back to DEFAULT_PUBLIC_ORIGIN.
    }
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

/** Build an absolute canonical URL from a path, without query, fragment, or duplicate leading slashes. */
export function absolutePublicUrl(
  path: string,
  origin = currentPublicOrigin(),
): string {
  const withoutQueryOrHash = path.split(/[?#]/, 1)[0] ?? "/";
  const collapsed = `/${withoutQueryOrHash.replace(/^\/+/, "")}`;
  return `${origin}${collapsed}`;
}

/** True for routes that must never be indexed by search engines (case-insensitive). */
export function isPrivateRoute(pathname: string): boolean {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  const collapsed = `/${decoded.replace(/^\/+/, "")}`.replace(/\/+/g, "/");
  return /^\/(admin|identity-check|thank-you|participants\/submit|participants\/status|participants\/my-submissions|careers\/status|careers\/[^/]+\/apply)(\/|$)/i.test(
    collapsed,
  );
}
