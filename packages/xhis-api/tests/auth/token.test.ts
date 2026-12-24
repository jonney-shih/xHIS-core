import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../../src/auth/token.js';

const SECRET = 'a-secret-that-is-long-enough-for-tests-0123';
const NOW = 1_800_000_000;

function tamperPayload(token: string, claims: object): string {
  const [version, , signature] = token.split('.');
  return `${version}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
}

describe('signToken / verifyToken', () => {
  it('round-trips the actor id', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken(SECRET, token, NOW)).toEqual({ ok: true, value: { actorId: 'dr-lin' } });
  });

  it('is rejected under a different secret', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken('another-secret-another-secret-another-0', token, NOW)).toEqual({
      ok: false,
      error: 'bad-signature',
    });
  });

  it('rejects a payload swapped to another actor, keeping the original signature', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken(SECRET, tamperPayload(token, { sub: 'admin', exp: NOW + 60 }), NOW)).toEqual({
      ok: false,
      error: 'bad-signature',
    });
  });

  it('rejects a payload with a later expiry, keeping the original signature', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken(SECRET, tamperPayload(token, { sub: 'dr-lin', exp: NOW + 999_999 }), NOW).ok).toBe(false);
  });

  it('rejects a truncated or altered signature, including one of the wrong length', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken(SECRET, token.slice(0, -2), NOW)).toEqual({ ok: false, error: 'bad-signature' });
    expect(verifyToken(SECRET, `${token}AA`, NOW)).toEqual({ ok: false, error: 'bad-signature' });
    expect(verifyToken(SECRET, `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, NOW).ok).toBe(false);
  });

  it('expires exactly at exp, not after', () => {
    const token = signToken(SECRET, { sub: 'dr-lin', exp: NOW + 60 });
    expect(verifyToken(SECRET, token, NOW + 59).ok).toBe(true);
    expect(verifyToken(SECRET, token, NOW + 60)).toEqual({ ok: false, error: 'expired' });
    expect(verifyToken(SECRET, token, NOW + 61)).toEqual({ ok: false, error: 'expired' });
  });

  it.each(['', 'abc', 'a.b', 'a.b.c.d', 'xhis2.e30.abc', '.', '..'])('rejects malformed input %j', (input) => {
    const result = verifyToken(SECRET, input, NOW);
    expect(result.ok).toBe(false);
  });

  it('rejects a validly signed token whose claims are the wrong shape', () => {
    // signToken's types forbid these, so cast: the verifier must still refuse
    // whatever a (future, or compromised) issuer might sign.
    const bad = [
      { sub: '', exp: NOW + 60 },
      { sub: 'x'.repeat(257), exp: NOW + 60 },
      { sub: 'x', exp: 1.5 },
    ];
    for (const claims of bad) {
      const token = signToken(SECRET, claims as { sub: string; exp: number });
      expect(verifyToken(SECRET, token, NOW), JSON.stringify(claims)).toEqual({ ok: false, error: 'malformed' });
    }
  });
});
