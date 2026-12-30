// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting ASCII control characters is intentional
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function parseIpv6Bytes(input: string): Uint8Array | null {
  let raw = input.toLowerCase();
  const mappedMatch = raw.match(
    /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/,
  );
  if (mappedMatch) {
    const octets = mappedMatch.slice(2).map(Number);
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255))
      return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    raw = `${mappedMatch[1]}${hi}:${lo}`;
  }
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    const word = Number.parseInt(groups[i], 16);
    bytes[i * 2] = (word >> 8) & 0xff;
    bytes[i * 2 + 1] = word & 0xff;
  }
  return bytes;
}

function isNonGlobalIpv6(bytes: Uint8Array): boolean {
  const isZeroRange = (start: number, end: number) => {
    for (let i = start; i < end; i += 1) {
      if (bytes[i] !== 0) return false;
    }
    return true;
  };
  // ::/96 (unspecified, loopback, deprecated IPv4-compatible)
  if (isZeroRange(0, 12)) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if (isZeroRange(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff)
    return true;
  // ::ffff:0:0:0/96 (IPv4-translated)
  if (
    isZeroRange(0, 8) &&
    bytes[8] === 0xff &&
    bytes[9] === 0xff &&
    bytes[10] === 0 &&
    bytes[11] === 0
  )
    return true;
  // 64:ff9b::/96 (NAT64 well-known)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    isZeroRange(4, 12)
  )
    return true;
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01
  )
    return true;
  // 100::/64 (discard-only)
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && isZeroRange(2, 8)) return true;
  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  )
    return true;
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x0d &&
    bytes[3] === 0xb8
  )
    return true;
  // 2002::/16 (6to4)
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  // fc00::/7 (unique local)
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // fe80::/10 (link-local) and fec0::/10 (site-local)
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return true;
  // ff00::/8 (multicast)
  if (bytes[0] === 0xff) return true;
  return false;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!normalized || normalized.endsWith(".")) {
    return true;
  }
  if (
    normalized === "localhost" ||
    normalized === "localhost.localdomain" ||
    normalized === "home.arpa" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (normalized.includes(":")) {
    const bytes = parseIpv6Bytes(normalized);
    return bytes === null || isNonGlobalIpv6(bytes);
  }
  if (!normalized.includes(".")) {
    return true;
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
      (a === 192 && b === 88 && c === 99) ||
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
