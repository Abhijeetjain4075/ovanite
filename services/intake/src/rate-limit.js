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

/**
 * Resolves the client IP address. Prefers `cf-connecting-ip` and ignores the
 * spoofable leftmost `x-forwarded-for` value unless `trustForwardedFor` is
 * explicitly enabled via `TRUST_X_FORWARDED_FOR=1`.
 */
export function clientAddressFrom(request, { trustForwardedFor = false } = {}) {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  if (trustForwardedFor) {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return "unknown";
}
