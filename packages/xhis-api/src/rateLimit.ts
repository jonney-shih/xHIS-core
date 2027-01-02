/**
 * A per-key fixed-window request counter, in memory and dependency-free.
 *
 * Deliberately small, and honest about what it is:
 * - **Per process.** Several API instances each keep their own counts, so
 *   the effective ceiling across N instances is up to N x the limit. It
 *   bounds a stolen token's bulk export; it is not a global quota.
 * - **Fixed window.** A caller can spend a full window's budget just
 *   before a boundary and another just after (up to 2 x the limit in a
 *   short span). Fine for this purpose; not a smoothing guarantee.
 * - **Keys must be bounded by something authenticated.** The API keys it
 *   by the verified actor id, after authentication, so an anonymous caller
 *   cannot grow the map. Expired windows are swept once per window.
 */
export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export interface RateLimiter {
  consume(key: string): RateLimitDecision;
}

export function createRateLimiter(options: {
  /** Requests allowed per window, per key. An integer >= 1. */
  readonly limit: number;
  readonly windowMs: number;
  /** Milliseconds since the epoch; injected so expiry is testable. */
  readonly now?: () => number;
}): RateLimiter {
  if (!Number.isInteger(options.limit) || options.limit < 1) {
    throw new RangeError('rate limit must be an integer >= 1');
  }
  if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
    throw new RangeError('rate limit window must be > 0 ms');
  }

  const windows = new Map<string, { start: number; count: number }>();
  const clock = options.now ?? Date.now;
  let lastSweep = clock();

  return {
    consume(key) {
      const now = clock();

      if (now - lastSweep >= options.windowMs) {
        for (const [k, slot] of windows) {
          if (now - slot.start >= options.windowMs) windows.delete(k);
        }
        lastSweep = now;
      }

      const current = windows.get(key);
      if (current === undefined || now - current.start >= options.windowMs) {
        windows.set(key, { start: now, count: 1 });
        return { allowed: true };
      }
      if (current.count < options.limit) {
        current.count += 1;
        return { allowed: true };
      }
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((current.start + options.windowMs - now) / 1000)),
      };
    },
  };
}
