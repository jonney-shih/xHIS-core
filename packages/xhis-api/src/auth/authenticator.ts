import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyToken } from './token.js';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * Who made this request, from a verified token and nowhere else.
     * `null` outside the authenticated scope. Handlers must never take an
     * actor id from the body, query, params or any other header -- the
     * architecture guard greps for it.
     */
    actorId: string | null;
  }
}

export interface AuthenticatorOptions {
  readonly secret: string;
  /** Whole seconds since the epoch. Injectable so expiry is testable. */
  readonly now: () => number;
  /** Called once per refused request, before the 401 is sent. Its failure never changes the answer. */
  readonly onFailure?: (request: FastifyRequest) => Promise<void> | void;
}

const BEARER = /^Bearer ([^\s]+)$/;

/**
 * An `onRequest` hook for the authenticated scope. Every failure looks the
 * same to the caller (`401 unauthenticated`) so a probe learns nothing
 * about *why*; the reason goes to the server log, never the token.
 */
export function createAuthenticator(options: AuthenticatorOptions) {
  return async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const match = BEARER.exec(request.headers.authorization ?? '');
    const verified = match ? verifyToken(options.secret, match[1] as string, options.now()) : undefined;

    if (!verified || !verified.ok) {
      request.log.warn({ reason: verified ? verified.error : 'missing-or-malformed-header' }, 'authentication failed');
      if (options.onFailure) {
        await Promise.resolve(options.onFailure(request)).catch((error: unknown) =>
          request.log.error({ err: error }, 'recording the failed authentication failed'),
        );
      }
      return reply
        .header('WWW-Authenticate', 'Bearer')
        .status(401)
        .send({ error: { code: 'unauthenticated' } });
    }

    request.actorId = verified.value.actorId;
  };
}
