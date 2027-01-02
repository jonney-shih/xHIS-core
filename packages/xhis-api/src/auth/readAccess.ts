import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimiter } from '../rateLimit.js';
import type { ReadAuditSink } from '../readAudit.js';

/**
 * Which roles may READ clinical data. Separate from who may write: a
 * write is decided by `resolveActorForInstructions` against the approval
 * policy, per instruction; a read has no instruction, so this is the
 * whole decision. Runs after `requireKnownCaller`, which has already
 * established a known identity holding at least one role.
 *
 * Fails closed: a request with no resolved caller is refused.
 */
export function requireReadRole(allowedRoles: ReadonlySet<string>, audit: ReadAuditSink, clock: () => Date) {
  return async function gate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const roles = request.caller?.roles ?? [];
    if (!roles.some((role) => allowedRoles.has(role))) {
      request.log.warn({ actorId: request.actorId }, 'caller holds no role permitted to read clinical data');
      // Nothing is disclosed by this refusal, so a failing audit write does
      // not change the answer -- but an attempt by a known person to read
      // patient data is exactly what the audit exists to show.
      const encounterId = (request.params as { id?: string } | undefined)?.id;
      await audit
        .record({
          occurredAt: clock().toISOString(),
          actorId: request.actorId as string,
          outcome: 'denied',
          resource: encounterId === undefined ? 'encounters' : 'encounter',
          ...(encounterId !== undefined && { encounterId }),
          patientIds: [],
        })
        .catch((error: unknown) => request.log.error({ err: error }, 'read audit write failed for a denied read'));
      return reply.status(403).send({ error: { code: 'forbidden' } });
    }
  };
}

/**
 * The read roles used when the deployment names none: `physician` only.
 * Deliberately narrow -- the institution chose to start with the smallest
 * audience and widen it later, on purpose, rather than the reverse. Other
 * roles (nurses, pharmacists, ...) are refused until a deployment lists
 * them explicitly in `XHIS_API_READ_ROLES`.
 */
export const DEFAULT_READ_ROLES: ReadonlySet<string> = new Set(['physician']);

/** Spends one unit of the caller's read budget; 429 with `Retry-After`
 * once it is gone. Keyed by the verified actor, so it runs after
 * authentication and an anonymous caller cannot create entries. */
export function rateLimitByActor(limiter: RateLimiter) {
  return async function gate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const decision = limiter.consume(request.actorId as string);
    if (!decision.allowed) {
      request.log.warn({ actorId: request.actorId }, 'read rate limit exceeded');
      return reply
        .header('Retry-After', String(decision.retryAfterSeconds))
        .status(429)
        .send({ error: { code: 'rate_limited' } });
    }
  };
}
