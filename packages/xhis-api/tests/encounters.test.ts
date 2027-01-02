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
      expect(response.json().error.code).toBe('bad_request');
      await app.close();
    },
  );

  it('reflects the latest committed state, not a cached copy', async () => {
    const { app, shell } = await makeApp({ context });
    expect((await app.inject({ url: '/encounters', headers: asPhysician })).json().total).toBe(2);

    await shell.commit({ ...context, encounters: {} }, []);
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

describe('order status after an order is placed', () => {
  const seed = {
    encounters: { e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' } },
    soapNotes: {},
    cpoeOrders: {},
  } as unknown as OutpatientContext;

  const place = (app: Awaited<ReturnType<typeof makeApp>>['app'], orderId: string, detail: object) =>
    app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: asPhysician, payload: { orderId, detail } });
  const statusOf = async (app: Awaited<ReturnType<typeof makeApp>>['app'], orderId: string) => {
    const response = await app.inject({ url: '/encounters/e1', headers: asPhysician });
    expect(response.statusCode).toBe(200);
    return (response.json().orders as { orderId: string; fulfilment: unknown }[]).find((o) => o.orderId === orderId)?.fulfilment;
  };

  it('a lab order is awaiting the lab until the relay has delivered it, then received', async () => {
    const { app, services } = await makeApp({ context: seed });
    expect((await place(app, 'lab-1', { orderType: 'lab', testCode: 'CBC' })).statusCode).toBe(201);

    expect(await statusOf(app, 'lab-1')).toEqual({ tracked: true, department: 'lab', stage: 'awaiting' });

    expect(await services.relayToLab()).toMatchObject({ ordered: 1 });
    expect(await statusOf(app, 'lab-1')).toEqual({ tracked: true, department: 'lab', stage: 'received' });

    // Delivered once: another pass finds nothing to do and the status is unchanged.
    expect(await services.relayToLab()).toMatchObject({ entries: 0, ordered: 0 });
    expect(await statusOf(app, 'lab-1')).toEqual({ tracked: true, department: 'lab', stage: 'received' });
    await app.close();
  });

  it('an imaging order is awaiting imaging until its own relay has delivered it, then received', async () => {
    const { app, services } = await makeApp({ context: seed });
    expect((await place(app, 'img-1', { orderType: 'imaging', modality: 'CT' })).statusCode).toBe(201);

    expect(await statusOf(app, 'img-1')).toEqual({ tracked: true, department: 'imaging', stage: 'awaiting' });

    // The lab's relay does not deliver an imaging order.
    await services.relayToLab();
    expect(await statusOf(app, 'img-1')).toEqual({ tracked: true, department: 'imaging', stage: 'awaiting' });

    expect(await services.relayToImaging()).toMatchObject({ ordered: 1 });
    expect(await statusOf(app, 'img-1')).toEqual({ tracked: true, department: 'imaging', stage: 'received' });
    expect(await services.relayToImaging()).toMatchObject({ entries: 0, ordered: 0 });
    await app.close();
  });

  it('a pharmacy order is awaiting the pharmacy until its own relay has delivered it, then received (not dispensed)', async () => {
    const { app, services } = await makeApp({ context: seed });
    expect((await place(app, 'rx-1', { orderType: 'pharmacy', medicationCode: 'AMOX500' })).statusCode).toBe(201);

    expect(await statusOf(app, 'rx-1')).toEqual({ tracked: true, department: 'pharmacy', stage: 'awaiting' });

    await services.relayToLab();
    await services.relayToImaging();
    expect(await statusOf(app, 'rx-1')).toEqual({ tracked: true, department: 'pharmacy', stage: 'awaiting' });

    expect(await services.relayToPharmacy()).toMatchObject({ ordered: 1 });
    expect(await statusOf(app, 'rx-1')).toEqual({ tracked: true, department: 'pharmacy', stage: 'received' });
    await app.close();
  });

  it('each department is told of its own orders only, and each order reaches exactly one', async () => {
    const { app, services } = await makeApp({ context: seed });
    await place(app, 'lab-1', { orderType: 'lab', testCode: 'CBC' });
    await place(app, 'img-1', { orderType: 'imaging', modality: 'CT' });
    await place(app, 'rx-1', { orderType: 'pharmacy', medicationCode: 'AMOX500' });

    expect((await services.relayToLab()).ordered).toBe(1);
    expect((await services.relayToImaging()).ordered).toBe(1);
    expect((await services.relayToPharmacy()).ordered).toBe(1);

    expect(Object.keys((await services.readLab()).orders)).toEqual(['lab-1']);
    expect(Object.keys((await services.readImaging()).studies)).toEqual(['img-1']);
    expect(Object.keys((await services.readPharmacy()).prescriptions)).toEqual(['rx-1']);
    await app.close();
  });

  it.each([
    ['lab', 'readLab'],
    ['imaging', 'readImaging'],
    ['pharmacy', 'readPharmacy'],
  ] as const)(
    'when %s cannot be read the encounter is still served and only its orders are unknown, not awaiting',
    async (department, reader) => {
      const { app, services } = await makeApp({
        context: seed,
        overrides: { [reader]: () => Promise.reject(new Error('store down')) },
      });
      await place(app, 'lab-1', { orderType: 'lab', testCode: 'CBC' });
      await place(app, 'img-1', { orderType: 'imaging', modality: 'CT' });
      await place(app, 'rx-1', { orderType: 'pharmacy', medicationCode: 'AMOX500' });
      await services.relayToLab();
      await services.relayToImaging();
      await services.relayToPharmacy();

      const ids = { lab: 'lab-1', imaging: 'img-1', pharmacy: 'rx-1' } as const;
      expect(await statusOf(app, ids[department])).toEqual({ tracked: true, department, stage: 'unknown' });
      for (const other of (['lab', 'imaging', 'pharmacy'] as const).filter((d) => d !== department)) {
        expect(await statusOf(app, ids[other])).toEqual({ tracked: true, department: other, stage: 'received' });
      }
      await app.close();
    },
  );

  it('the status carries no result or report text and no patient details beyond what the order already held', async () => {
    const { app, services } = await makeApp({ context: seed });
    await place(app, 'lab-1', { orderType: 'lab', testCode: 'CBC' });
    await place(app, 'img-1', { orderType: 'imaging', modality: 'CT' });
    await place(app, 'rx-1', { orderType: 'pharmacy', medicationCode: 'AMOX500' });
    await services.relayToLab();
    await services.relayToImaging();
    await services.relayToPharmacy();

    for (const id of ['lab-1', 'img-1', 'rx-1']) {
      const fulfilment = await statusOf(app, id);
      expect(Object.keys(fulfilment as object).sort()).toEqual(['department', 'stage', 'tracked']);
    }
    await app.close();
  });
});
