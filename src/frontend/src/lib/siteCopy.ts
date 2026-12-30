import { isIntakeOpen } from "@/lib/intake";
import type { SiteContent, SiteCopy } from "@/types/content";

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control characters in URLs
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const RELATIVE_BASE = "https://local.invalid";

function parseSafeHttpsUrl(raw: string): URL | null {
  if (CONTROL_CHARS.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

/**
 * True when a site-copy href is a safe external HTTPS URL. Admins may enter a
 * full URL, which must render as a real anchor rather than a client-side route.
 */
export function isAbsoluteUrl(href: string): boolean {
  return parseSafeHttpsUrl(href) !== null;
}

/**
 * A stored site-copy value counts as set only when it has visible content.
 * The backend stores whatever string it is given, so an empty or
 * whitespace-only value is treated as "unset" and falls back to the default.
 * This is what makes clearing a field in the admin form genuinely reset it.
 */
function stored(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.trim() === "" ? undefined : value;
}

function hasDangerousHrefEncoding(value: string): boolean {
  for (let i = 0; i + 2 < value.length; i += 1) {
    if (value[i] !== "%") continue;
    const hex = value.slice(i + 1, i + 3);
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) continue;
    const byteVal = Number.parseInt(hex, 16);
    if (
      byteVal === 0x2f ||
      byteVal === 0x5c ||
      byteVal === 0x2e ||
      byteVal <= 0x1f ||
      byteVal === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function hasDotSegment(path: string): boolean {
  const withoutQueryOrHash = path.split(/[?#]/, 1)[0] ?? "";
  return withoutQueryOrHash
    .split("/")
    .some((segment) => segment === "." || segment === "..");
}

/**
 * Resolves a stored site-copy href to something safe to render as an anchor.
 * Only clean HTTPS URLs (returned normalized via `url.toString()`) and
 * same-origin root-relative paths without control chars, backslashes, dangerous
 * percent-encoding, or dot segments are allowed; anything else falls back to
 * the default route.
 */
export function safeHref(value: string | undefined, fallback: string): string {
  const candidate = stored(value);
  if (candidate === undefined) return fallback;
  const href = candidate.trim();
  if (CONTROL_CHARS.test(href)) return fallback;

  const httpsUrl = parseSafeHttpsUrl(href);
  if (httpsUrl) return httpsUrl.toString();

  if (
    href.startsWith("/") &&
    !href.startsWith("//") &&
    !href.includes("\\") &&
    !hasDangerousHrefEncoding(href) &&
    !hasDotSegment(href)
  ) {
    try {
      const resolved = new URL(href, RELATIVE_BASE);
      if (resolved.origin === RELATIVE_BASE) {
        return href;
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/**
 * Resolves editable site copy from the backend, falling back to the Ovanite
 * defaults whenever a field is unset or blank. Components never hardcode site
 * copy.
 */
export function resolveSiteCopy(content: SiteContent | undefined): SiteCopy {
  const intakeOpen = isIntakeOpen();

  return {
    heroHeadline: stored(content?.heroHeadline) ?? "Software, built to matter.",
    heroDescription:
      stored(content?.heroDescription) ??
      "Ovanite builds thoughtful digital products designed to solve meaningful problems.",
    primaryCtaLabel: stored(content?.primaryCtaLabel) ?? "Explore products",
    primaryCtaHref: safeHref(content?.primaryCtaHref, "/products"),
    secondaryCtaLabel: stored(content?.secondaryCtaLabel) ?? "About Ovanite",
    secondaryCtaHref: safeHref(content?.secondaryCtaHref, "/about"),
    philosophyTitle: stored(content?.philosophyTitle) ?? "Built with purpose.",
    philosophyBody:
      stored(content?.philosophyBody) ??
      "We start from the problem, not the technology. Every product we build begins with a clear understanding of who it serves and what it must make possible — then we hold it to that standard through every release.",
    approachTitle: stored(content?.approachTitle) ?? "From idea to impact.",
    approachBody:
      stored(content?.approachBody) ??
      "We work in small, focused cycles: define the outcome, build the smallest complete version, measure what changed, and refine. That discipline keeps scope honest and turns early momentum into durable software.",
    aboutTitle:
      stored(content?.aboutTitle) ?? "A software company, not a service.",
    aboutBody:
      stored(content?.aboutBody) ??
      "Ovanite designs and builds its own software products. We are deliberately small, international in outlook, and focused on work that compounds over time rather than chasing short-lived trends.",
    contactTitle:
      stored(content?.contactTitle) ??
      (intakeOpen
        ? "Get in touch with Ovanite."
        : "Contact intake is currently closed."),
    contactBody:
      stored(content?.contactBody) ??
      (intakeOpen
        ? "Send a message about a product, collaboration, or data-deletion request. Submissions are stored for review and answered directly."
        : "Contact submissions are currently closed while production persistence and operational controls are being verified. No information is collected through this page."),
    waitlistTitle:
      stored(content?.waitlistTitle) ??
      (intakeOpen
        ? "Join the waitlist."
        : "Waitlist registration is currently closed."),
    waitlistBody:
      stored(content?.waitlistBody) ??
      (intakeOpen
        ? "Leave your email to hear when new products ship. We only send updates worth reading."
        : "We are preparing the systems for a responsible launch. No registration is active and no details are collected. This page will be updated before registration opens."),
    privacyBody:
      stored(content?.privacyBody) ??
      (intakeOpen
        ? "This notice explains what Ovanite collects across its live intake and recruitment flows, how records are stored, and how long they are kept. Page-view analytics is currently disabled, and no consent choice is used to record page views."
        : "Ovanite's contact and waitlist forms are currently disabled; information entered on those pages is not submitted. Page-view analytics is also disabled, and no consent choice is used to record page views. If any of these features are enabled later, this notice will be updated before collection begins to explain the information collected, its purpose, retention, and available choices. The infrastructure delivering and protecting this website may process technical request data under the relevant provider terms."),
    termsBody:
      stored(content?.termsBody) ??
      "This website is provided for general information about Ovanite and its products. Content is offered as-is and may change without notice. Product descriptions do not constitute a binding offer. By using this site you agree to use it lawfully and not to interfere with its operation. These terms are governed by the laws applicable at Ovanite's place of establishment.",
    footerText:
      stored(content?.footerText) ??
      "Ovanite builds software products designed to matter — precise, durable, and made for the long term.",
  };
}
