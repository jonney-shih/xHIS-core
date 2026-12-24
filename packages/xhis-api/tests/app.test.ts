import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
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
      outpatientShell: {
        ...createInMemoryServices().outpatientShell,
        readLatest: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2')),
      },
    };
    const app = buildApp({ services, auth: { secret: SECRET } });
    const response = await app.inject({ method: 'GET', url: '/readyz' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });
    expect(response.body).not.toContain('hunter2');
    await app.close();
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
