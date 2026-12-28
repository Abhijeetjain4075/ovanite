// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting ASCII control characters is intentional
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const raw = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (raw.endsWith(".")) {
    return true;
  }
  const normalized = raw;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  ) {
    return true;
  }
  if (normalized.includes(":")) {
    if (
      normalized === "::1" ||
      normalized === "::" ||
      /^f[cd][0-9a-f]{0,2}:/.test(normalized) ||
      /^fe[89ab][0-9a-f]:/.test(normalized) ||
      /^ff[0-9a-f]{2}:/.test(normalized) ||
      normalized.startsWith("2001:db8:") ||
      normalized.startsWith("100::") ||
      normalized.startsWith("::ffff:") ||
      normalized.startsWith("0:0:0:0:0:ffff:") ||
      normalized.startsWith("64:ff9b:")
    ) {
      return true;
    }
    const mappedHex = normalized.match(
      /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/,
    );
    if (mappedHex) return true;
  }
  const ipv4 = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3])];
    if (
      a === 0 ||
      a === 10 ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validate a public product image URL before saving it to the backend.
 *
 * Product images are loaded directly by the visitor's browser; they are not
 * uploaded to Ovanite storage. Restricting this field to clean external HTTPS
 * URLs avoids script/data URLs, credentials, control characters, loopback/private
 * addresses, and oversized values.
 */
export function productImageUrlError(value: string): string | null {
  if (CONTROL_CHARS.test(value)) {
    return "Image URLs must not contain control characters.";
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.length > 2048) {
    return "Image URLs must be 2048 characters or fewer.";
  }

  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return "Enter a valid HTTPS image URL without embedded credentials.";
    }
    if (isPrivateOrLoopbackHost(url.hostname)) {
      return "Image URLs must use a public HTTPS host.";
    }
    return null;
  } catch {
    return "Enter a valid HTTPS image URL.";
  }
}
