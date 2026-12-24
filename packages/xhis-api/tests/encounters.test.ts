import { describe, expect, it } from 'vitest';
import type { OutpatientContext } from '@xhis/core/clinical';
import { NO_ROLES, PHYSICIAN, bearer, makeApp } from './support.js';

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
    e2: { encounterId: 'e2', patientId: 'p2', status: 'completed', checkedInAt: '2026-07-20T09:00:00.000Z', completedAt: '2026-07-20T10:00:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {
    o1: { orderId: 'o1', encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' }, placedAt: '2026-07-20T08:50:00.000Z' },
  },
} as unknown as OutpatientContext;

const asPhysician = bearer(PHYSICIAN.id);

describe('GET /encounters', () => {
  it('requires authentication', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters' });
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('p1');
    await app.close();
  });

  it('forbids an authenticated actor the identity provider does not know', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters', headers: bearer('stranger') });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: 'forbidden' } });
    expect(response.body).not.toContain('p1');
    await app.close();
  });

  it('forbids a known actor who holds no roles', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters', headers: bearer(NO_ROLES.id) });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('a forbidden caller learns nothing from validation errors either', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters?limit=99999', headers: bearer('stranger') });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('lists encounters for a known role-holder', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters', headers: asPhysician });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.total).toBe(2);
    expect(body.items.map((i: { encounterId: string }) => i.encounterId)).toEqual(['e2', 'e1']);
    await app.close();
  });

  it('is an empty page, not an error, before anything has ever been committed', async () => {
    const { app } = await makeApp();
    const response = await app.inject({ url: '/encounters', headers: asPhysician });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ total: 0, limit: 50, offset: 0, items: [] });
    await app.close();
  });

  it('filters by status and honours limit and offset', async () => {
    const { app } = await makeApp({ context });
    const filtered = await app.inject({ url: '/encounters?status=checked-in', headers: asPhysician });
    expect(filtered.json().items).toHaveLength(1);

    const paged = await app.inject({ url: '/encounters?limit=1&offset=1', headers: asPhysician });
    expect(paged.json().items.map((i: { encounterId: string }) => i.encounterId)).toEqual(['e1']);
    await app.close();
  });

  it.each(['status=bogus', 'limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'unknown=1'])(
    'rejects the query %j with a stable 400',
    async (query) => {
      const { app } = await makeApp({ context });
      const response = await app.inject({ url: `/encounters?${query}`, headers: asPhysician });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: { code: 'bad_request' } });
      await app.close();
    },
  );

  it('reflects the latest committed state, not a cached copy', async () => {
    const { app, services } = await makeApp({ context });
    expect((await app.inject({ url: '/encounters', headers: asPhysician })).json().total).toBe(2);

    await services.outpatientShell.commit({ ...context, encounters: {} }, []);
    expect((await app.inject({ url: '/encounters', headers: asPhysician })).json().total).toBe(0);
    await app.close();
  });
});

describe('GET /encounters/:id', () => {
  it('requires authentication and a known role-holder', async () => {
    const { app } = await makeApp({ context });
    expect((await app.inject({ url: '/encounters/e1' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/encounters/e1', headers: bearer('stranger') })).statusCode).toBe(403);
    await app.close();
  });

  it('returns the encounter with its notes and orders', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters/e1', headers: asPhysician });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.encounter.encounterId).toBe('e1');
    expect(body.orders.map((o: { orderId: string }) => o.orderId)).toEqual(['o1']);
    expect(body.soapNotes).toEqual([]);
    await app.close();
  });

  it('is a stable 404 for an unknown encounter', async () => {
    const { app } = await makeApp({ context });
    const response = await app.inject({ url: '/encounters/nope', headers: asPhysician });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'not_found' } });
    await app.close();
  });
});
