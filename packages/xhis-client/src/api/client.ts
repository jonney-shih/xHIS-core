import { parseEncounterDetail, parseEncounterPage, parseErrorEnvelope, parsePlaceOrderSuccess, parseWhoami } from './parse.js';
import type {
  ApiFailure,
  ApiResult,
  EncounterDetail,
  EncounterPage,
  EncounterStatus,
  PlaceOrderRequest,
  PlaceOrderSuccess,
  Whoami,
} from './types.js';

/**
 * The client's one door to the server. Every HTTP request the browser makes
 * goes through `createApiClient` -- the architecture guard bans `fetch`
 * anywhere else -- so there is exactly one place that decides what a request
 * may carry and one place that interprets a response.
 *
 * What a request may carry: an `Authorization` header with the session token,
 * and for an order, exactly `{ orderId, detail }`. Never an actor id, an
 * encounter id in the body, or a timestamp: the server decides those, and a
 * body that tries is rejected by it (see `routes/orders.ts`).
 */

export interface ApiClient {
  whoami(): Promise<ApiResult<Whoami>>;
  listEncounters(query?: { status?: EncounterStatus; limit?: number; offset?: number }): Promise<ApiResult<EncounterPage>>;
  getEncounter(encounterId: string): Promise<ApiResult<EncounterDetail>>;
  placeOrder(encounterId: string, request: PlaceOrderRequest): Promise<ApiResult<PlaceOrderSuccess>>;
}

export interface ApiClientOptions {
  /** Where the API is mounted; `/api` in the dev server and behind the production reverse proxy. */
  readonly baseUrl: string;
  /** Read on every request, so a token change takes effect without rebuilding the client. */
  readonly getToken: () => string | undefined;
  readonly fetchImpl?: typeof fetch;
  /** A request that has not completed by then is reported as `network` (outcome unknown). */
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function fail<T>(failure: ApiFailure): ApiResult<T> {
  return { ok: false, failure };
}

/** Map an error status + body to a failure. The body's `code` wins; the status is the fallback. */
function toFailure(status: number, body: unknown): ApiFailure {
  const { code, reason, issues } = parseErrorEnvelope(body);
  switch (code) {
    case 'unauthenticated':
      return { kind: 'unauthenticated' };
    case 'forbidden':
      return { kind: 'forbidden' };
    case 'not_found':
      return { kind: 'not_found' };
    case 'bad_request':
      return { kind: 'bad_request', issues };
    case 'order_rejected':
      // A rejection without a reason is not one we can show verbatim; treat it as unexplained.
      return reason !== undefined ? { kind: 'order_rejected', reason } : { kind: 'server_error', status };
    case 'order_id_reused':
      return { kind: 'order_id_reused' };
    case 'conflict':
      return { kind: 'conflict' };
  }
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403) return { kind: 'forbidden' };
  if (status === 404) return { kind: 'not_found' };
  if (status === 400 || status === 413) return { kind: 'bad_request', issues };
  return { kind: 'server_error', status };
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request<T>(
    method: 'GET' | 'POST',
    path: string,
    parse: (body: unknown) => T | undefined,
    body?: unknown,
  ): Promise<ApiResult<T>> {
    const token = options.getToken();
    // No token is a known failure; do not send an unauthenticated request just to be told so.
    if (token === undefined || token === '') return fail({ kind: 'unauthenticated' });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${options.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: controller.signal,
      });

      let json: unknown;
      try {
        json = await response.json();
      } catch {
        json = undefined;
      }

      if (!response.ok) return fail(toFailure(response.status, json));
      const value = parse(json);
      return value === undefined ? fail({ kind: 'malformed_response' }) : { ok: true, value };
    } catch {
      // fetch rejected (offline, DNS, reset) or our own timeout aborted it.
      return fail({ kind: 'network' });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    whoami: () => request('GET', '/whoami', parseWhoami),

    listEncounters: (query = {}) => {
      const params = new URLSearchParams();
      if (query.status !== undefined) params.set('status', query.status);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.offset !== undefined) params.set('offset', String(query.offset));
      const qs = params.toString();
      return request('GET', `/encounters${qs === '' ? '' : `?${qs}`}`, parseEncounterPage);
    },

    getEncounter: (encounterId) => request('GET', `/encounters/${encodeURIComponent(encounterId)}`, parseEncounterDetail),

    placeOrder: (encounterId, { orderId, detail }) =>
      // Rebuilt field by field rather than passing `request` through, so nothing
      // extra a caller attaches to the object can ever reach the wire.
      request('POST', `/encounters/${encodeURIComponent(encounterId)}/orders`, parsePlaceOrderSuccess, { orderId, detail }),
  };
}
