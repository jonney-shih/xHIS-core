import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { ApiServices } from './services.js';

export interface BuildAppOptions {
  readonly services: ApiServices;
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
  const app = Fastify({ logger: options.logger ?? false });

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

  return app;
}
