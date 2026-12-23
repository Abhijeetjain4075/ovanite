/** Canonical public origin used when the browser is not on an HTTPS origin. */
export const DEFAULT_PUBLIC_ORIGIN = "https://ovanite.vercel.app";

/** First-party 1200x630 social preview image served from the public site. */
export const SOCIAL_IMAGE_PATH = "/assets/images/ovanite-social.png";

/** Absolute default share image for metadata rendered outside a live page. */
export const DEFAULT_SOCIAL_IMAGE = `${DEFAULT_PUBLIC_ORIGIN}${SOCIAL_IMAGE_PATH}`;

/** The origin that canonical and social URLs should use for the active page. */
export function currentPublicOrigin(): string {
  if (
    typeof window !== "undefined" &&
    window.location.protocol === "https:" &&
    window.location.origin
  ) {
    return window.location.origin;
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

/** Build an absolute canonical URL from a path, without query or fragment. */
export function absolutePublicUrl(
  path: string,
  origin = currentPublicOrigin(),
): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${origin}${normalized}`;
}

/** True for routes that must never be indexed by search engines. */
export function isPrivateRoute(pathname: string): boolean {
  return /^\/(admin|identity-check|thank-you|participants\/status|careers\/status)(\/|$)/.test(
    pathname,
  );
}
