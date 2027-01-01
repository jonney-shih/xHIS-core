import { createHmac, timingSafeEqual } from 'node:crypto';
import { err, ok, type Result } from '@xhis/core';

/**
 * A STUB session token, not a standard one -- deliberately not a JWT, so
 * nobody mistakes it for something an identity provider could also issue.
 * Real SSO replaces `verifyToken` (and the `Authorization: Bearer` reader
 * in `authenticator.ts`); nothing downstream sees tokens, only the
 * `actorId` they resolve to.
 *
 * Wire format: `xhis1.<base64url(JSON {sub, exp})>.<base64url(HMAC-SHA256)>`.
 * The HMAC covers the version prefix and the payload, so neither can be
 * swapped. The signature is checked before the payload is parsed -- JSON
 * from an unauthenticated caller is never touched.
 */
const VERSION = 'xhis1';
const MAX_ACTOR_ID_LENGTH = 256;

export interface TokenClaims {
  /** The actor's identity id, as `IdentityProvider.resolve` expects it. */
  readonly sub: string;
  /** Expiry, in whole seconds since the epoch. */
  readonly exp: number;
}

export type TokenFailure = 'malformed' | 'bad-signature' | 'expired';

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(secret: string, signedPart: string): string {
  return b64url(createHmac('sha256', secret).update(signedPart).digest());
}

export function signToken(secret: string, claims: TokenClaims): string {
  const signedPart = `${VERSION}.${b64url(JSON.stringify({ sub: claims.sub, exp: claims.exp }))}`;
  return `${signedPart}.${sign(secret, signedPart)}`;
}

export function verifyToken(
  secret: string,
  token: string,
  nowSeconds: number,
): Result<{ readonly actorId: string }, TokenFailure> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) {
    return err('malformed');
  }
  const [, payload, signature] = parts as [string, string, string];

  // Canonical comparison of the encoded strings, constant time. Equal
  // length first: timingSafeEqual throws on a mismatch.
  const expected = sign(secret, `${VERSION}.${payload}`);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return err('bad-signature');
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return err('malformed');
  }
  if (typeof claims !== 'object' || claims === null) {
    return err('malformed');
  }
  const { sub, exp } = claims as { sub?: unknown; exp?: unknown };
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_ACTOR_ID_LENGTH) {
    return err('malformed');
  }
  if (typeof exp !== 'number' || !Number.isInteger(exp)) {
    return err('malformed');
  }
  if (nowSeconds >= exp) {
    return err('expired');
  }
  return ok({ actorId: sub });
}
