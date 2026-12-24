import type { Identity } from '@xhis/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiServices } from '../services.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The authenticated actor's resolved identity; `null` until
     * `requireKnownCaller` has run for this request. */
    caller: Identity | null;
  }
}

/**
 * Authentication proved *who*; this decides whether that actor is anyone
 * the system knows. A valid token for an id the identity provider cannot
 * resolve, or one with no roles at all, gets `403 forbidden` -- a token
 * is not, by itself, a licence to read clinical data.
 *
 * Deliberately coarse: it does not decide which role may read which
 * resource. That need-to-know policy is undecided (see
 * `docs/GO_LIVE_GAP_ASSESSMENT.md`), and write endpoints get their real
 * role checks from `resolveActorForInstructions`, not from here.
 */
export function requireKnownCaller(services: ApiServices, now: () => number) {
  return async function gate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const actorId = request.actorId;
    const identity = actorId === null ? undefined : services.identityProvider.resolve(actorId, new Date(now() * 1000).toISOString());

    if (!identity || identity.roles.length === 0) {
      request.log.warn({ actorId }, 'caller has no resolvable identity or roles');
      return reply.status(403).send({ error: { code: 'forbidden' } });
    }
    request.caller = identity;
  };
}
