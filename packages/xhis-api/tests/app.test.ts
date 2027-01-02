import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createRelayHealth } from '../src/relayHealth.js';
import { createInMemoryServices, type ApiServices } from '../src/services.js';
import { SECRET } from './support.js';

describe('buildApp', () => {
  it('GET /healthz is 200 and touches no state', async () => {
    const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
    const response = await app.inject({ method: 'GET', url: '/healthz' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('GET /readyz is 200 when the shell can be read', async () => {
    const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
    const response = await app.inject({ method: 'GET', url: '/readyz' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
    await app.close();
  });

  it('GET /readyz is 503 when the shell cannot be read, without leaking why', async () => {
    const services: ApiServices = {
      ...createInMemoryServices(),
      openShell: () => ({
        ...createInMemoryServices().openShell(),
        readLatest: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2')),
      }),
    };
    const app = buildApp({ services, auth: { secret: SECRET } });
    const response = await app.inject({ method: 'GET', url: '/readyz' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });
    expect(response.body).not.toContain('hunter2');
    await app.close();
  });

  describe('GET /readyz and the department relays', () => {
    function withHealth(staleAfterMs: number | undefined) {
      let now = Date.parse('2027-01-01T00:00:00Z');
      const health = createRelayHealth({
        names: ['lab', 'imaging', 'pharmacy'],
        clock: () => new Date(now),
        ...(staleAfterMs !== undefined && { staleAfterMs }),
      });
      const pass = { kind: 'ok' as const, pass: { entries: 0, ordered: 0, failures: [], caughtUp: true } };
      const allOk = (): void => ['lab', 'imaging', 'pharmacy'].forEach((name) => health.record(name, pass));
      return { health, allOk, advance: (ms: number) => void (now += ms) };
    }
    const readyz = (health: ReturnType<typeof createRelayHealth>) =>
      buildApp({ services: createInMemoryServices(), auth: { secret: SECRET }, relayHealth: health });

    it('says nothing about relays when none are given', async () => {
      const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
      expect((await app.inject({ url: '/readyz' })).json()).toEqual({ status: 'ready' });
      await app.close();
    });

    it('is ready and carries each relay\'s lag while they are getting through', async () => {
      const { health, allOk, advance } = withHealth(60_000);
      allOk();
      advance(7_000);
      const app = readyz(health);
      const response = await app.inject({ url: '/readyz' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ready',
        relays: {
          lab: { state: 'ok', secondsSinceOk: 7, consecutiveErrors: 0, caughtUp: true, refusedOrders: 0 },
          imaging: { state: 'ok', secondsSinceOk: 7, consecutiveErrors: 0, caughtUp: true, refusedOrders: 0 },
          pharmacy: { state: 'ok', secondsSinceOk: 7, consecutiveErrors: 0, caughtUp: true, refusedOrders: 0 },
        },
      });
      await app.close();
    });

    it('is 503 once one relay has gone stale, without saying which or why', async () => {
      const { health, advance } = withHealth(60_000);
      // The lab never gets through a pass; the other two keep up.
      advance(61_000);
      health.record('imaging', { kind: 'ok', pass: { entries: 0, ordered: 0, failures: [], caughtUp: true } });
      health.record('pharmacy', { kind: 'ok', pass: { entries: 0, ordered: 0, failures: [], caughtUp: true } });
      const app = readyz(health);
      const response = await app.inject({ url: '/readyz' });

      expect(response.statusCode).toBe(503);
      // Nothing about which relay, how late, or that relays are involved at all.
      expect(response.body).toBe('{"status":"unavailable"}');
      await app.close();
    });

    it('is ready again as soon as the relay gets through one pass', async () => {
      const { health, allOk, advance } = withHealth(60_000);
      allOk();
      advance(90_000);
      const app = readyz(health);
      expect((await app.inject({ url: '/readyz' })).statusCode).toBe(503);
      allOk();
      expect((await app.inject({ url: '/readyz' })).statusCode).toBe(200);
      await app.close();
    });

    it('with no threshold a stuck relay is reported, never fatal', async () => {
      const { health, advance } = withHealth(undefined);
      advance(10 * 3600 * 1000);
      health.record('lab', { kind: 'error', error: new Error('x') });
      const app = readyz(health);
      const response = await app.inject({ url: '/readyz' });

      expect(response.statusCode).toBe(200);
      expect(response.json().relays.lab).toMatchObject({ state: 'starting', secondsSinceOk: 36_000, consecutiveErrors: 1 });
      await app.close();
    });

    it('a broken shell is still 503 and takes precedence over healthy relays', async () => {
      const { health, allOk } = withHealth(60_000);
      allOk();
      const services: ApiServices = {
        ...createInMemoryServices(),
        openShell: () => ({ ...createInMemoryServices().openShell(), readLatest: () => Promise.reject(new Error('down')) }),
      };
      const app = buildApp({ services, auth: { secret: SECRET }, relayHealth: health });
      expect((await app.inject({ url: '/readyz' })).statusCode).toBe(503);
      await app.close();
    });
  });

  it('an unknown route is a 404 with a stable code, not framework text', async () => {
    const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
    const response = await app.inject({ method: 'GET', url: '/nope' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'not_found' } });
    await app.close();
  });

  it('an unhandled error is a 500 whose body never contains the error message', async () => {
    const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
    app.get('/boom', () => {
      throw new Error('secret internal detail');
    });
    const response = await app.inject({ method: 'GET', url: '/boom' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: { code: 'internal_error' } });
    expect(response.body).not.toContain('secret');
    await app.close();
  });

  it('a malformed JSON body is a 400 with a stable code', async () => {
    const app = buildApp({ services: createInMemoryServices(), auth: { secret: SECRET } });
    app.post('/echo', (request) => request.body);
    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: { code: 'bad_request' } });
    await app.close();
  });
});
