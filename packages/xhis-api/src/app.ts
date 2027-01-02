import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { createAuthenticator } from './auth/authenticator.js';
import { requireKnownCaller } from './auth/caller.js';
import { DEFAULT_READ_ROLES, rateLimitByActor, requireReadRole } from './auth/readAccess.js';
import { createRateLimiter } from './rateLimit.js';
import { registerEncounterRoutes } from './routes/encounters.js';
import { registerOrderRoutes } from './routes/orders.js';
import type { RelayHealth } from './relayHealth.js';
import type { ApiServices } from './services.js';

export interface BuildAppOptions {
  readonly services: ApiServices;
  readonly auth: { readonly secret: string };
  /** The one clock the API reads: token expiry and the timestamps it
   * stamps onto clinical records. Injectable so both are testable. */
  readonly clock?: () => Date;
  readonly logger?: FastifyServerOptions['logger'];
  /**
   * How the department relays are doing (`relayHealth.ts`). Omitted, as in
   * tests and when delivery is off: `/readyz` says nothing about relays. Given,
   * `/readyz` is 503 while any relay is stale and otherwise reports each one's lag.
   */
  readonly relayHealth?: RelayHealth;
  /**
   * Who may read clinical data, and how fast. Omitted: read roles default
   * to `physician` only (`DEFAULT_READ_ROLES`), and each actor may make 120 reads per minute.
   */
  readonly read?: {
    readonly roles?: readonly string[];
    readonly requestsPerMinute?: number;
  };
}

const DEFAULT_READS_PER_MINUTE = 120;

/**
 * Builds the Fastify instance without listening, so tests drive it with
 * `app.inject()` and `server.ts` is the only place that opens a port.
 *
 * Deliberately no domain routes yet (`docs/CPOE_CLIENT_PLAN.md` steps 3+):
 * this is the skeleton -- error handling, health, readiness.
 */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { services } = options;
  const clock = options.clock ?? (() => new Date());
  const now = (): number => Math.floor(clock().getTime() / 1000);
  const app = Fastify({
    logger: options.logger ?? false,
    // Orders are small; a cap keeps a hostile or broken client from
    // making the server buffer megabytes.
    bodyLimit: 16 * 1024,
    // Fastify's default strips unknown query parameters instead of
    // rejecting them, so a typo such as `?statuss=completed` would quietly
    // return everything while the caller believes a filter applied. Refuse.
    ajv: { customOptions: { removeAdditional: false } },
  });

  app.decorateRequest('actorId', null);
  app.decorateRequest('caller', null);

  // A clinical API must never leak internals to a caller. The detail goes
  // to the server log; the response carries only a stable code.
  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, 'unhandled error');
      return reply.status(500).send({ error: { code: 'internal_error' } });
    }
    // Schema failures say which field and why (ajv's own message, which
    // never echoes the offending value), so a screen can show the user what
    // to fix. Malformed JSON and other 4xx stay a bare code.
    const validation = (error as { validation?: readonly { instancePath?: string; message?: string }[] }).validation;
    if (validation) {
      const issues = validation.map((v) => ({ path: v.instancePath ?? '', message: v.message ?? 'invalid' }));
      return reply.status(400).send({ error: { code: 'bad_request', issues } });
    }
    return reply.status(statusCode).send({ error: { code: 'bad_request' } });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({ error: { code: 'not_found' } });
  });

  /** Liveness: the process is up and the event loop is turning. Touches nothing else. */
  app.get('/healthz', () => ({ status: 'ok' }));

  /** Readiness: can the API reach the state it would write to, and can it
   * still tell who holds which role? An instance that cannot answer the
   * second would refuse every caller, so it must not look ready. The same
   * goes for a department relay that has stopped getting through (when
   * `relayHealth` is given). A refusal never says which dependency failed;
   * the log does. A ready answer also carries each relay's lag. */
  app.get('/readyz', async (request, reply) => {
    try {
      if (!services.identityReady()) {
        request.log.error('readiness check failed: the identity source cannot answer (stale or never loaded)');
        return reply.status(503).send({ status: 'unavailable' });
      }
      await services.openShell().readLatest();
      const staleRelays = options.relayHealth?.stale() ?? [];
      if (staleRelays.length > 0) {
        // Orders would still be accepted, but their status on the physician's
        // screen would read "awaiting" for orders that may have been delivered.
        request.log.error(
          { relays: options.relayHealth?.status() },
          `readiness check failed: no successful relay pass in time for: ${staleRelays.join(', ')}`,
        );
        return reply.status(503).send({ status: 'unavailable' });
      }
      return options.relayHealth === undefined ? { status: 'ready' } : { status: 'ready', relays: options.relayHealth.status() };
    } catch (error) {
      request.log.error({ err: error }, 'readiness check failed');
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  // Everything registered in this scope requires a valid token. Routes
  // registered outside it (health, readiness) stay public on purpose:
  // an orchestrator probes them without credentials. New routes belong
  // inside, so forgetting to authenticate is not the default.
  void app.register(async (protectedScope) => {
    protectedScope.addHook('onRequest', createAuthenticator({ secret: options.auth.secret, now }));

    /** Who the server believes the caller is -- for clients and for debugging a token. */
    protectedScope.get('/whoami', async (request) => {
      const identity = services.identityProvider.resolve(
        request.actorId as string,
        new Date(now() * 1000).toISOString(),
      );
      return {
        actorId: request.actorId,
        displayName: identity?.displayName ?? null,
        roles: identity?.roles ?? [],
      };
    });
  });

  // Clinical reads: authenticated, and the caller must be someone the
  // identity provider knows. A nested scope so `/whoami` above stays
  // available to a valid token whose holder has no roles yet.
  void app.register(async (clinicalScope) => {
    clinicalScope.addHook('onRequest', createAuthenticator({ secret: options.auth.secret, now }));
    clinicalScope.addHook('onRequest', requireKnownCaller(services, now));
    registerOrderRoutes(clinicalScope, services, clock);

    // Reads carry two extra gates that writes do not: a role allowlist
    // (writes are decided per instruction by the approval policy) and a
    // per-actor rate limit that bounds a single token's bulk export.
    const readRoles =
      options.read?.roles !== undefined ? new Set(options.read.roles) : DEFAULT_READ_ROLES;
    const readLimiter = createRateLimiter({
      limit: options.read?.requestsPerMinute ?? DEFAULT_READS_PER_MINUTE,
      windowMs: 60_000,
      now: () => clock().getTime(),
    });
    void clinicalScope.register(async (readScope) => {
      readScope.addHook('onRequest', requireReadRole(readRoles, services.readAudit, clock));
      readScope.addHook('onRequest', rateLimitByActor(readLimiter));
      registerEncounterRoutes(readScope, services, clock);
    });
  });

  return app;
}
