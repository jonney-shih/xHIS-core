import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../src/api/client.js';
import { labOrder, routeFetch } from '../support.js';

const ORDER = labOrder('ord-1');
const ENC = { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' };
const REQUEST = { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } } as const;

function clientFor(routes: Parameters<typeof routeFetch>[0], options: { token?: string | undefined } = { token: 'tok' }) {
  const { fetchImpl, calls } = routeFetch(routes);
  return { api: createApiClient({ baseUrl: '/api', getToken: () => options.token, fetchImpl, timeoutMs: 200 }), calls };
}

describe('createApiClient requests', () => {
  it('sends the bearer token and nothing in the URL or body that names an actor', async () => {
    const { api, calls } = clientFor({ 'GET /api/whoami': () => ({ status: 200, body: { actorId: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] } }) });
    expect(await api.whoami()).toEqual({ ok: true, value: { actorId: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] } });
    expect(calls[0]!.headers['authorization']).toBe('Bearer tok');
  });

  it('does not send a request at all without a token', async () => {
    const { api, calls } = clientFor({}, { token: undefined });
    expect(await api.whoami()).toEqual({ ok: false, failure: { kind: 'unauthenticated' } });
    expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: false, failure: { kind: 'unauthenticated' } });
    expect(calls).toHaveLength(0);
  });

  it('places an order with exactly { orderId, detail } -- whatever else the caller attaches never reaches the wire', async () => {
    const { api, calls } = clientFor({ 'POST /api/encounters/e1/orders': () => ({ status: 201, body: { outcome: 'placed', order: ORDER } }) });
    const polluted = { ...REQUEST, actorId: 'someone-else', placedAt: '1999-01-01T00:00:00.000Z', encounterId: 'e9' };
    const result = await api.placeOrder('e1', polluted);

    expect(result).toEqual({ ok: true, value: { outcome: 'placed', order: ORDER } });
    expect(calls[0]!.body).toEqual({ orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } });
    expect(Object.keys(calls[0]!.body as object).sort()).toEqual(['detail', 'orderId']);
    expect(calls[0]!.headers['content-type']).toBe('application/json');
  });

  it('places an imaging order with exactly { orderId, detail: { orderType, modality } }', async () => {
    const { api, calls } = clientFor({ 'POST /api/encounters/e1/orders': () => ({ status: 201, body: { outcome: 'placed', order: { ...ORDER, detail: { orderType: 'imaging', modality: 'CT' } } } }) });
    const result = await api.placeOrder('e1', { orderId: 'ord-1', detail: { orderType: 'imaging', modality: 'CT' } });

    expect(result).toMatchObject({ ok: true, value: { outcome: 'placed', order: { detail: { orderType: 'imaging', modality: 'CT' } } } });
    expect(calls[0]!.body).toEqual({ orderId: 'ord-1', detail: { orderType: 'imaging', modality: 'CT' } });
  });

  it('percent-encodes the encounter id so it cannot change the path', async () => {
    const { api, calls } = clientFor({});
    await api.getEncounter('a/b?x=1#frag');
    await api.placeOrder('../orders', REQUEST);
    expect(calls[0]!.url).toBe('/api/encounters/a%2Fb%3Fx%3D1%23frag');
    expect(calls[1]!.url).toBe('/api/encounters/..%2Forders/orders');
  });

  it('builds the list query from the options given and omits the rest', async () => {
    const { api, calls } = clientFor({});
    await api.listEncounters();
    await api.listEncounters({ status: 'checked-in', limit: 50, offset: 100 });
    expect(calls[0]!.url).toBe('/api/encounters');
    expect(calls[1]!.url).toBe('/api/encounters?status=checked-in&limit=50&offset=100');
  });
});

describe('createApiClient responses', () => {
  it('reads an encounter list and an encounter with its orders', async () => {
    const { api } = clientFor({
      'GET /api/encounters': () => ({ status: 200, body: { total: 1, limit: 50, offset: 0, items: [ENC] } }),
      'GET /api/encounters/e1': () => ({
        status: 200,
        body: { encounter: ENC, soapNotes: [], orders: [{ ...ORDER, fulfilment: { tracked: true, department: 'lab', stage: 'received' } }] },
      }),
    });
    expect(await api.listEncounters()).toMatchObject({ ok: true, value: { total: 1, items: [ENC] } });
    expect(await api.getEncounter('e1')).toEqual({
      ok: true,
      value: { encounter: ENC, orders: [{ ...ORDER, fulfilment: { tracked: true, department: 'lab', stage: 'received' } }] },
    });
  });

  it('a 200 already-placed is a success the caller can tell apart from placed', async () => {
    const { api } = clientFor({ 'POST /api/encounters/e1/orders': () => ({ status: 200, body: { outcome: 'already-placed', order: ORDER } }) });
    expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: true, value: { outcome: 'already-placed', order: ORDER } });
  });

  it.each([
    ['401 unauthenticated', 401, { error: { code: 'unauthenticated' } }, { kind: 'unauthenticated' }],
    ['403 forbidden', 403, { error: { code: 'forbidden' } }, { kind: 'forbidden' }],
    ['404 not_found', 404, { error: { code: 'not_found' } }, { kind: 'not_found' }],
    ['404 domain rejection keeps the reason verbatim', 404, { error: { code: 'order_rejected', reason: 'EncounterNotFound' } }, { kind: 'order_rejected', reason: 'EncounterNotFound' }],
    ['409 domain rejection keeps the reason verbatim', 409, { error: { code: 'order_rejected', reason: 'EncounterNotCheckedIn' } }, { kind: 'order_rejected', reason: 'EncounterNotCheckedIn' }],
    ['422 domain rejection with an unlisted reason is still shown as the server said it', 422, { error: { code: 'order_rejected', reason: 'SomethingNew' } }, { kind: 'order_rejected', reason: 'SomethingNew' }],
    ['409 order_id_reused', 409, { error: { code: 'order_id_reused' } }, { kind: 'order_id_reused' }],
    ['409 conflict', 409, { error: { code: 'conflict' } }, { kind: 'conflict' }],
    ['400 with issues', 400, { error: { code: 'bad_request', issues: [{ path: '', message: 'must NOT have additional properties' }] } }, { kind: 'bad_request', issues: [{ path: '', message: 'must NOT have additional properties' }] }],
    ['413 without a body', 413, undefined, { kind: 'bad_request', issues: [] }],
    ['500', 500, { error: { code: 'internal_error' } }, { kind: 'server_error', status: 500 }],
    ['503 with an HTML error page', 503, '<html>bad gateway</html>', { kind: 'server_error', status: 503 }],
    ['a rejection with no reason cannot be shown verbatim', 409, { error: { code: 'order_rejected' } }, { kind: 'server_error', status: 409 }],
  ])('%s', async (_name, status, body, failure) => {
    const { api } = clientFor({ 'POST /api/encounters/e1/orders': () => ({ status, body }) });
    expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: false, failure });
  });

  it('a success status with a body that does not match the contract is malformed_response, never a success', async () => {
    for (const body of [{}, { outcome: 'placed' }, { outcome: 'placed', order: { orderId: 'x' } }, { outcome: 'maybe', order: ORDER }, 'ok', null]) {
      const { api } = clientFor({ 'POST /api/encounters/e1/orders': () => ({ status: 201, body }) });
      expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: false, failure: { kind: 'malformed_response' } });
    }
  });

  it('one malformed record spoils a list instead of being silently dropped', async () => {
    const { api } = clientFor({ 'GET /api/encounters': () => ({ status: 200, body: { total: 2, limit: 50, offset: 0, items: [ENC, { encounterId: 'e2' }] } }) });
    expect(await api.listEncounters()).toEqual({ ok: false, failure: { kind: 'malformed_response' } });
  });

  it('a rejected fetch is network', async () => {
    const api = createApiClient({ baseUrl: '/api', getToken: () => 'tok', fetchImpl: (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch });
    expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: false, failure: { kind: 'network' } });
  });

  it('a request that never completes is network after the timeout', async () => {
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as unknown as typeof fetch;
    const api = createApiClient({ baseUrl: '/api', getToken: () => 'tok', fetchImpl: hang, timeoutMs: 20 });
    expect(await api.placeOrder('e1', REQUEST)).toEqual({ ok: false, failure: { kind: 'network' } });
  });
});
