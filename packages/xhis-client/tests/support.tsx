import { vi } from 'vitest';
import type { ApiClient } from '../src/api/client.js';
import type { ApiResult, Encounter, EncounterDetail, Fulfilment, Order, OrderView } from '../src/api/types.js';

export const ENCOUNTER: Encounter = { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' };
export const COMPLETED: Encounter = { ...ENCOUNTER, encounterId: 'e2', status: 'completed', completedAt: '2026-07-20T10:00:00.000Z' };

export function labOrder(orderId: string, testCode = 'CBC', encounterId = 'e1'): Order {
  return { orderId, encounterId, detail: { orderType: 'lab', testCode }, placedAt: '2026-07-20T09:00:00.000Z' };
}

export function imagingOrder(orderId: string, modality = 'CT', encounterId = 'e1'): Order {
  return { orderId, encounterId, detail: { orderType: 'imaging', modality }, placedAt: '2026-07-20T09:00:00.000Z' };
}

export function pharmacyOrder(orderId: string, medicationCode = 'AMOX500', encounterId = 'e1'): Order {
  return { orderId, encounterId, detail: { orderType: 'pharmacy', medicationCode }, placedAt: '2026-07-20T09:00:00.000Z' };
}

export const ok = <T,>(value: T): ApiResult<T> => ({ ok: true, value });
export const bad = <T = never,>(failure: Extract<ApiResult<T>, { ok: false }>['failure']): ApiResult<T> => ({ ok: false, failure });

/** A fake `ApiClient`. Every method fails loudly unless the test supplies it. */
export function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  const unexpected = (name: string) => vi.fn(() => Promise.reject(new Error(`unexpected call to ${name}`)));
  return {
    whoami: unexpected('whoami'),
    listEncounters: unexpected('listEncounters'),
    getEncounter: unexpected('getEncounter'),
    placeOrder: unexpected('placeOrder'),
    ...overrides,
  };
}

/** An order as the encounter read returns it. Not followed unless a test says otherwise. */
export function viewOf(order: Order, fulfilment: Fulfilment = { tracked: false }): OrderView {
  return { ...order, fulfilment };
}

export function detailOf(encounter: Encounter, orders: (Order | OrderView)[] = []): EncounterDetail {
  return { encounter, orders: orders.map((order) => ('fulfilment' in order ? order : viewOf(order))) };
}

/** A promise settled by hand, to hold a request "in flight" while the test looks at the screen. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A fake `fetch` that records calls and answers from a route table. */
export interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export function routeFetch(routes: Record<string, () => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>>) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method, url, headers, body });
    const handler = routes[`${method} ${url}`];
    if (handler === undefined) return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 });
    const { status, body: responseBody } = await handler();
    return new Response(JSON.stringify(responseBody), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}
