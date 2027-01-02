import { describe, expect, it } from 'vitest';
import { createRateLimiter } from '../src/rateLimit.js';

describe('createRateLimiter', () => {
  it('allows up to the limit in a window, then refuses with a retry hint', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => now });
    for (let i = 0; i < 3; i++) expect(limiter.consume('a')).toEqual({ allowed: true });
    now = 10_000;
    expect(limiter.consume('a')).toEqual({ allowed: false, retryAfterSeconds: 50 });
  });

  it('counts each key separately', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => 0 });
    expect(limiter.consume('a').allowed).toBe(true);
    expect(limiter.consume('a').allowed).toBe(false);
    expect(limiter.consume('b').allowed).toBe(true);
  });

  it('starts a fresh window once the old one has elapsed', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => now });
    limiter.consume('a');
    expect(limiter.consume('a').allowed).toBe(false);
    now = 1000;
    expect(limiter.consume('a').allowed).toBe(true);
  });

  it('never tells a caller to retry in less than one second', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => now });
    limiter.consume('a');
    now = 999;
    expect(limiter.consume('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('rejects a limit or window that would silently disable or break it', () => {
    expect(() => createRateLimiter({ limit: 0, windowMs: 1000 })).toThrow(RangeError);
    expect(() => createRateLimiter({ limit: 1.5, windowMs: 1000 })).toThrow(RangeError);
    expect(() => createRateLimiter({ limit: 1, windowMs: 0 })).toThrow(RangeError);
  });
});
