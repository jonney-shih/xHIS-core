import type { FastifyReply, FastifyRequest } from 'fastify';
import { createRateLimiter, type RateLimiter } from '../rateLimit.js';
import type { ReadAuditEntry, ReadAuditSink } from '../readAudit.js';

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
      await record(request, audit, clock, 'denied', request.actorId as string);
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
 * authentication and an anonymous caller cannot create entries.
 *
 * The first refusal in a window is recorded in the read audit; the rest of
 * that window's refusals are not, or an actor hammering a closed door would
 * write a row per request. (Each refusal is still logged.) */
export function rateLimitByActor(limiter: RateLimiter, audit: ReadAuditSink, clock: () => Date) {
  const auditOncePerMinute = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => clock().getTime() });
  return async function gate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const actorId = request.actorId as string;
    const decision = limiter.consume(actorId);
    if (!decision.allowed) {
      request.log.warn({ actorId }, 'read rate limit exceeded');
      if (auditOncePerMinute.consume(actorId).allowed) {
        await record(request, audit, clock, 'rate_limited', actorId);
      }
      return reply
        .header('Retry-After', String(decision.retryAfterSeconds))
        .status(429)
        .send({ error: { code: 'rate_limited' } });
    }
  };
}

/** At most this many unauthenticated read attempts are audited per minute
 * (for the whole process); the rest are only logged. Anyone on the network
 * can send a request with no token, so an unbounded audit would be a way to
 * fill the audit store. */
export const UNAUTHENTICATED_AUDIT_PER_MINUTE = 60;

/**
 * For `createAuthenticator`'s `onFailure`: records a read of patient data
 * attempted with no valid token. There is no verified actor, so `actorId` is
 * empty -- a token's claimed subject is never trusted, and is not stored.
 * Only the two read routes are recorded; a failed login to anything else
 * (orders, `/whoami`) is not a read of patient data.
 */
export function auditUnauthenticatedRead(audit: ReadAuditSink, clock: () => Date) {
  const cap = createRateLimiter({
    limit: UNAUTHENTICATED_AUDIT_PER_MINUTE,
    windowMs: 60_000,
    now: () => clock().getTime(),
  });
  return async function onFailure(request: FastifyRequest): Promise<void> {
    if (describeRead(request) === undefined) return;
    if (!cap.consume('unauthenticated').allowed) {
      request.log.warn('unauthenticated read attempt not audited: per-minute audit cap reached');
      return;
    }
    await record(request, audit, clock, 'unauthenticated', '');
  };
}

const MAX_RECORDED_ID_LENGTH = 256;

/** Which read this request is, or undefined when it is not one of the two
 * encounter reads. The id comes from the URL, so it is only ever stored
 * truncated -- before authentication it is attacker-controlled. */
function describeRead(request: FastifyRequest): Pick<ReadAuditEntry, 'resource' | 'encounterId'> | undefined {
  if (request.method !== 'GET') return undefined;
  const route = request.routeOptions.url;
  if (route === '/encounters') return { resource: 'encounters' };
  if (route === '/encounters/:id') {
    const id = (request.params as { id?: unknown } | undefined)?.id;
    return typeof id === 'string'
      ? { resource: 'encounter', encounterId: id.slice(0, MAX_RECORDED_ID_LENGTH) }
      : { resource: 'encounter' };
  }
  return undefined;
}

/** Writes one refusal to the audit. Never throws and never changes the
 * answer: a refusal discloses nothing, so an audit outage is logged. */
async function record(
  request: FastifyRequest,
  audit: ReadAuditSink,
  clock: () => Date,
  outcome: ReadAuditEntry['outcome'],
  actorId: string,
): Promise<void> {
  const read = describeRead(request);
  if (read === undefined) return;
  await audit
    .record({ occurredAt: clock().toISOString(), actorId, outcome, ...read, patientIds: [] })
    .catch((error: unknown) => request.log.error({ err: error, outcome }, 'read audit write failed for a refused read'));
}
