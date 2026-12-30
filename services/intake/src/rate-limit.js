/**
 * Atomic rate-limit slots for failure-counting routes.
 *
 * The D1 stores expose `claimRateToken`, which reserves a slot and increments
 * the counter in one statement. A request reserves before it checks a secret
 * and releases the slot when the request succeeds, so concurrent guesses
 * cannot race past the limit while valid callers are not charged.
 *
 * Older or test stores without `claimRateToken` keep the previous
 * read-check, increment-on-failure contract.
 */

export async function reserveRateSlot(store, bucket, windowStart, max) {
  if (typeof store?.claimRateToken === "function") {
    const claim = await store.claimRateToken(bucket, windowStart, max);
    return { allowed: claim?.allowed === true, reserved: true };
  }
  if (typeof store?.readRateToken === "function") {
    const used = Number(await store.readRateToken(bucket));
    if (Number.isFinite(used) && used >= max) {
      return { allowed: false, reserved: false };
    }
  }
  return { allowed: true, reserved: false };
}

/** Counts a failed attempt that was not already counted by a reservation. */
export async function recordRateFailure(store, bucket, windowStart, reservation) {
  if (reservation?.reserved) return;
  if (typeof store?.takeRateToken === "function") {
    await store.takeRateToken(bucket, windowStart);
  }
}

/** Releases a reserved slot after a successful check. */
export async function releaseRateSlot(store, bucket, reservation) {
  if (!reservation?.reserved) return;
  if (typeof store?.releaseRateToken === "function") {
    await store.releaseRateToken(bucket);
  }
}

/** Standard `retry-after` value for a fixed window. */
export function retryAfterSeconds(windowStart, windowMs, now) {
  return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
}

function expandIpv6(address) {
  let addr = address.toLowerCase();
  if (addr.includes(".")) {
    const lastColon = addr.lastIndexOf(":");
    const ipv4 = addr.slice(lastColon + 1);
    const octets = ipv4.split(".");
    if (octets.length !== 4) return null;
    const nums = [];
    for (const part of octets) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const n = Number(part);
      if (n < 0 || n > 255) return null;
      nums.push(n);
    }
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(missing).fill("0"), ...right]
    : left;
  if (groups.length !== 8) return null;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
  }
  return groups.map((g) => g.padStart(4, "0"));
}

function normalizeClientIp(raw) {
  const value = String(raw ?? "").trim().replace(/^\[|\]$/g, "");
  if (!value || value.length > 64) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split(".");
    for (const p of parts) {
      if (p.length > 1 && p.startsWith("0")) return null;
      const n = Number(p);
      if (n < 0 || n > 255) return null;
    }
    return parts.map((p) => String(Number(p))).join(".");
  }
  if (value.includes(":")) {
    const groups = expandIpv6(value.split("%", 1)[0]);
    if (!groups) return null;
    // Collapse IPv4-mapped IPv6 addresses to IPv4 so they share buckets.
    if (
      groups[0] === "0000" &&
      groups[1] === "0000" &&
      groups[2] === "0000" &&
      groups[3] === "0000" &&
      groups[4] === "0000" &&
      groups[5] === "ffff"
    ) {
      const a = Number.parseInt(groups[6].slice(0, 2), 16);
      const b = Number.parseInt(groups[6].slice(2, 4), 16);
      const c = Number.parseInt(groups[7].slice(0, 2), 16);
      const d = Number.parseInt(groups[7].slice(2, 4), 16);
      return `${a}.${b}.${c}.${d}`;
    }
    // Collapse standard IPv6 addresses to /64 prefix to limit address rotation.
    return `${groups.slice(0, 4).join(":")}::/64`;
  }
  return null;
}

/**
 * Resolves and canonicalizes the client IP address.
 * Neither `cf-connecting-ip` nor `x-forwarded-for` is trusted unless the
 * caller explicitly opts in via proxy flags. For `x-forwarded-for`, hops are
 * walked right-to-left (`forwardedHops`, default 1) so attacker-supplied
 * leftmost entries are ignored.
 */
export function clientAddressFrom(
  request,
  { trustCfConnectingIp = false, trustForwardedFor = false, forwardedHops = 1 } = {},
) {
  if (trustCfConnectingIp) {
    const cfIp = normalizeClientIp(request.headers.get("cf-connecting-ip"));
    if (cfIp) return cfIp;
  }
  if (trustForwardedFor) {
    const raw = request.headers.get("x-forwarded-for");
    if (raw) {
      const parts = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      const hops = Math.max(1, Math.trunc(Number(forwardedHops) || 1));
      const idx = parts.length - hops;
      if (idx >= 0) {
        const candidate = normalizeClientIp(parts[idx]);
        if (candidate) return candidate;
      }
    }
  }
  return "unknown";
}
