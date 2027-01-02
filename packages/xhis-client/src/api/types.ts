/**
 * The wire contract with `@xhis/api`, written out by hand on purpose.
 *
 * The client may not import `@xhis/core` (or any `@xhis/*`) -- not even
 * types: it would make the browser bundle depend on server internals, and
 * the server's records are not the client's to re-interpret. So these are
 * the shapes of the JSON on the wire, mirrored from `packages/xhis-api`
 * (`readModel/encounters.ts`, `routes/orders.ts`). If the API changes
 * shape, the response parsers in `parse.ts` fail closed (a
 * `malformed_response`) instead of showing something half-right.
 *
 * Only what the screens use is declared; extra fields are ignored.
 */

export type EncounterStatus = 'checked-in' | 'completed';

export interface Whoami {
  readonly actorId: string;
  readonly displayName: string | null;
  readonly roles: readonly string[];
}

export interface Encounter {
  readonly encounterId: string;
  readonly patientId: string;
  readonly status: EncounterStatus;
  readonly checkedInAt: string;
  readonly completedAt?: string;
}

export interface EncounterPage {
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly items: readonly Encounter[];
}

export type OrderDetail =
  | { readonly orderType: 'lab'; readonly testCode: string }
  | { readonly orderType: 'imaging'; readonly modality: string }
  | { readonly orderType: 'pharmacy'; readonly medicationCode: string };

export interface Order {
  readonly orderId: string;
  readonly encounterId: string;
  readonly detail: OrderDetail;
  readonly placedAt: string;
}

/** The department that fills an order. Mirrors `@xhis/api`'s `readModel/fulfilment.ts`. */
export type Department = 'lab' | 'imaging' | 'pharmacy';

/**
 * Where an order stands in its department. `received` means the order is in
 * that department's record in the system -- not that anyone there has seen
 * it. `performed` is imaging only; `cancelled` is lab and imaging only.
 */
export type Stage = 'awaiting' | 'received' | 'performed' | 'completed' | 'cancelled' | 'unknown';

/**
 * Where an order stands after it was placed, as the server reports it.
 * `tracked: false` means "not followed", which is not the same as
 * "nothing happened".
 */
export type Fulfilment =
  | { readonly tracked: false }
  | {
      readonly tracked: true;
      readonly department: Department;
      readonly stage: Stage;
      /** When the result was first reported, or the medication dispensed. Only for `completed`. */
      readonly completedAt?: string;
      /** True when the report was corrected after it was first reported. Lab and imaging. */
      readonly amended?: boolean;
    };

/** An order as the encounter read returns it: the order and where it stands. */
export interface OrderView extends Order {
  readonly fulfilment: Fulfilment;
}

export interface EncounterDetail {
  readonly encounter: Encounter;
  readonly orders: readonly OrderView[];
}

/**
 * The only thing a client says when placing an order. Who is ordering, which
 * encounter (it is in the path) and when are decided by the server, so none
 * of them can be put here.
 */
export interface PlaceOrderRequest {
  readonly orderId: string;
  readonly detail: OrderDetail;
}

export interface PlaceOrderSuccess {
  /** `already-placed` is a safe retry landing on an order that was already committed. */
  readonly outcome: 'placed' | 'already-placed';
  readonly order: Order;
}

/** Everything that can go wrong, as data. Nothing in the API layer throws on an HTTP error. */
export type ApiFailure =
  | { readonly kind: 'unauthenticated' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'bad_request'; readonly issues: readonly { readonly path: string; readonly message: string }[] }
  /** The domain refused the order. `reason` is the server's own code, shown verbatim. */
  | { readonly kind: 'order_rejected'; readonly reason: string }
  | { readonly kind: 'order_id_reused' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'server_error'; readonly status: number }
  /** fetch failed or timed out: the request may or may not have reached the server. */
  | { readonly kind: 'network' }
  /** A success status with a body that is not what the contract says. */
  | { readonly kind: 'malformed_response' };

export type ApiResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ApiFailure };
