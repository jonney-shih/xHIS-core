import { describe, expect, it } from 'vitest';
import { NOW, PHYSICIAN, SECRET, bearer, makeApp, tokenFor } from '../support.js';

describe('authentication', () => {
  it('health and readiness stay public', async () => {
    const { app } = await makeApp();
    expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/readyz' })).statusCode).toBe(200);
    await app.close();
  });

  it.each([
    ['no header', {}],
    ['wrong scheme', { authorization: 'Basic abc' }],
    ['bearer with no token', { authorization: 'Bearer ' }],
    ['garbage token', { authorization: 'Bearer not-a-token' }],
    ['token signed with another secret', { authorization: `Bearer ${tokenFor('dr-lin', NOW + 60, 'x'.repeat(40))}` }],
    ['expired token', { authorization: `Bearer ${tokenFor('dr-lin', NOW - 1)}` }],
  ])('GET /whoami with %s is 401, with one stable body and a WWW-Authenticate challenge', async (_name, headers) => {
    const { app } = await makeApp();
    const response = await app.inject({ url: '/whoami', headers });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: 'unauthenticated' } });
    expect(response.headers['www-authenticate']).toBe('Bearer');
    await app.close();
  });

  it('GET /whoami with a valid token returns the actor and its roles', async () => {
    const { app } = await makeApp();
    const response = await app.inject({ url: '/whoami', headers: bearer(PHYSICIAN.id) });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ actorId: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] });
    await app.close();
  });

  it('a valid token for an actor nobody knows is still authenticated, with no roles', async () => {
    const { app } = await makeApp();
    const response = await app.inject({ url: '/whoami', headers: bearer('stranger') });

    expect(response.json()).toEqual({ actorId: 'stranger', displayName: null, roles: [] });
    await app.close();
  });

  it('the actor comes from the token alone: an actorId in the query or a header is ignored', async () => {
    const { app } = await makeApp();
    const response = await app.inject({
      url: '/whoami?actorId=dr-lin',
      headers: { ...bearer('stranger'), 'x-actor-id': 'dr-lin' },
    });

    expect(response.json().actorId).toBe('stranger');
    await app.close();
  });

  it('the token secret never appears in a response', async () => {
    const { app } = await makeApp();
    const response = await app.inject({ url: '/whoami', headers: { authorization: 'Bearer nope' } });

    expect(response.body).not.toContain(SECRET);
    await app.close();
  });
});
