// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting ASCII control characters is intentional
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_LINK_LENGTH = 2048;

/**
 * Resolve a stored product link into a value that is safe to render as an
 * external anchor, or `null`.
 *
 * The canister rejects non-HTTPS product links on write, but a record created
 * before that validation existed must still never become an active
 * `javascript:`/`data:` link, so the render path re-checks the same policy.
 */
export function safeProductLink(
  value: string | null | undefined,
): string | null {
  const raw = value ?? "";
  if (CONTROL_CHARS.test(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_LINK_LENGTH) {
    return null;
  }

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
    return url.toString();
  } catch {
    return null;
  }
}
