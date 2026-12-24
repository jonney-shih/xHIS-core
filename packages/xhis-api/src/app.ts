import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { createAuthenticator } from './auth/authenticator.js';
import { requireKnownCaller } from './auth/caller.js';
import { registerEncounterRoutes } from './routes/encounters.js';
import type { ApiServices } from './services.js';

export interface BuildAppOptions {
  readonly services: ApiServices;
  readonly auth: {
    readonly secret: string;
    /** Whole seconds since the epoch; defaults to the wall clock. */
    readonly now?: () => number;
  };
  readonly logger?: FastifyServerOptions['logger'];
}

/**
 * Builds the Fastify instance without listening, so tests drive it with
 * `app.inject()` and `server.ts` is the only place that opens a port.
 *
 * Deliberately no domain routes yet (`docs/CPOE_CLIENT_PLAN.md` steps 3+):
 * this is the skeleton -- error handling, health, readiness.
 */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { services } = options;
  const now = options.auth.now ?? (() => Math.floor(Date.now() / 1000));
  const app = Fastify({
    logger: options.logger ?? false,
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
    return reply.status(statusCode).send({ error: { code: 'bad_request' } });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({ error: { code: 'not_found' } });
  });

  /** Liveness: the process is up and the event loop is turning. Touches nothing else. */
  app.get('/healthz', () => ({ status: 'ok' }));

  /** Readiness: can the API reach the state it would write to? */
  app.get('/readyz', async (request, reply) => {
    try {
      await services.outpatientShell.readLatest();
      return { status: 'ready' };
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
    registerEncounterRoutes(clinicalScope, services);
  });

  return app;
}
