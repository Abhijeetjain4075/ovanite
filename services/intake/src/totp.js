/**
 * RFC 6238 time-based one-time codes for the owner admin console.
 *
 * The admin console has no third-party identity provider. The owner proves
 * possession of the deployment's operator secret by entering a short-lived
 * code derived from it (or, when `ADMIN_TOTP_SECRET` is configured, from a
 * dedicated base32 authenticator secret). The secret itself never leaves the
 * Worker and is never placed in a browser.
 *
 * Everything here is pure and uses WebCrypto only, so the Worker and the
 * local code generator share one implementation.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MIN_SECRET_BYTES = 16;

export class TotpConfigError extends Error {}

/** Decodes RFC 4648 base32 strictly (case-insensitive, whitespace stripped). */
export function decodeBase32(input) {
  const raw = String(input ?? "").toUpperCase().replace(/\s+/g, "");
  if (raw.length === 0) {
    throw new TotpConfigError("empty base32 secret");
  }
  const firstPad = raw.indexOf("=");
  const data = firstPad === -1 ? raw : raw.slice(0, firstPad);
  const pad = firstPad === -1 ? "" : raw.slice(firstPad);
  if (pad.length > 0) {
    if (!/^=+$/.test(pad) || (data.length + pad.length) % 8 !== 0) {
      throw new TotpConfigError("invalid base32 padding");
    }
    const validPads = new Set([1, 3, 4, 6]);
    if (!validPads.has(pad.length)) {
      throw new TotpConfigError("invalid base32 padding");
    }
  }
  const remainder = data.length % 8;
  if (remainder === 1 || remainder === 3 || remainder === 6) {
    throw new TotpConfigError("invalid base32 length");
  }
  if (data.length === 0) {
    throw new TotpConfigError("empty base32 secret");
  }
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const character of data) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index === -1) {
      throw new TotpConfigError("invalid base32 secret");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

/** Encodes bytes as unpadded RFC 4648 base32. */
export function encodeBase32(bytes) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function generateTotpSecret(byteLength = 20) {
  return encodeBase32(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256Bytes(value) {
  const input =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

/**
 * Resolves the HMAC secret for the admin console.
 *
 * A dedicated `ADMIN_TOTP_SECRET` (base32, >= 16 bytes decoded) is required by
 * default so compromising the operator bearer token does not compromise owner
 * TOTP sign-in. Token derivation is only permitted when `allowTokenDerived` is
 * explicitly enabled (`ALLOW_TOKEN_DERIVED_TOTP=1`).
 */
export async function resolveTotpSecret({
  totpSecret,
  token,
  allowTokenDerived = false,
} = {}) {
  const configured = String(totpSecret ?? "").trim();
  if (configured) {
    const bytes = decodeBase32(configured);
    if (bytes.length < MIN_SECRET_BYTES) {
      throw new TotpConfigError(
        "ADMIN_TOTP_SECRET must decode to at least 16 bytes",
      );
    }
    return bytes;
  }
  if (allowTokenDerived) {
    const operatorToken = String(token ?? "").trim();
    if (operatorToken.length >= 32) {
      const digest = await sha256Bytes(
        `ovanite-intake-admin-totp-v1:${operatorToken}`,
      );
      return digest.slice(0, 20);
    }
  }
  throw new TotpConfigError(
    allowTokenDerived
      ? "neither ADMIN_TOTP_SECRET nor a 32+ character operator token is configured"
      : "ADMIN_TOTP_SECRET is required unless ALLOW_TOKEN_DERIVED_TOTP=1 is explicitly set",
  );
}

function counterBytes(counter) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);
  return new Uint8Array(buffer);
}

/** One HOTP value (RFC 4226), zero-padded to `digits`. */
export async function hotp(secretBytes, counter, digits = 6) {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, counterBytes(counter)),
  );
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function stepFor(nowMs, stepSeconds = 30) {
  return Math.floor(nowMs / 1000 / stepSeconds);
}

/** The code for a point in time. */
export async function totp(secretBytes, nowMs, { step = 30, digits = 6 } = {}) {
  return hotp(secretBytes, stepFor(nowMs, step), digits);
}

function safeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Checks a submitted code against the current step and `window` neighbouring
 * steps (clock skew). The default window of 1 accepts the previous, current
 * and next 30-second step (about 90 seconds in total); the handler accepts
 * each step once. Returns `{ ok, counter }`; `counter` lets the caller refuse
 * a replay of a code that was already used.
 */
export async function verifyTotp(
  secretBytes,
  code,
  nowMs,
  { window = 1, step = 30, digits = 6 } = {},
) {
  const normalized = typeof code === "string" ? code.trim() : "";
  if (!new RegExp(`^\\d{${digits}}$`).test(normalized)) {
    return { ok: false, counter: null };
  }
  const current = stepFor(nowMs, step);
  let matched = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const counter = current + offset;
    if (counter < 0) continue;
    const expected = await hotp(secretBytes, counter, digits);
    if (safeEqual(expected, normalized) && matched === null) {
      matched = counter;
    }
  }
  return matched === null
    ? { ok: false, counter: null }
    : { ok: true, counter: matched };
}
