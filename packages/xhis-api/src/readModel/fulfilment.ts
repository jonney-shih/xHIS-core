import type { CpoeOrderRecord, LabOrderRecord } from '@xhis/core/clinical';

/**
 * What the lab holds, as far as this request could tell. `ok: false` means
 * the lab's state could not be read right now; an order's status is then
 * "unknown", never "awaiting the lab": a guess either way could send a
 * physician to reorder a test that was in fact delivered, or to wait for
 * one that was not.
 */
export type LabView =
  | { readonly ok: true; readonly orders: Readonly<Record<string, LabOrderRecord>> }
  | { readonly ok: false };

export type LabStage =
  /** Placed and saved, but the lab has not received it yet. */
  | 'awaiting-lab'
  /** The lab holds the order; no result yet. */
  | 'received'
  | 'resulted'
  | 'cancelled'
  /** The lab's state could not be read. */
  | 'unknown';

/**
 * Where an order stands after it was placed. Only lab orders are followed
 * today; imaging and pharmacy orders say so rather than pretend.
 */
export type Fulfilment =
  | { readonly tracked: false }
  | {
      readonly tracked: true;
      readonly stage: LabStage;
      /** When the result was first produced. Only for `resulted`. */
      readonly resultedAt?: string;
      /** True when the result was corrected after it was first reported. */
      readonly amended?: boolean;
    };

/**
 * Deliberately no result text: this answers "did the lab get it, is there
 * a result", not "what does the result say". Showing results is its own
 * decision (who may see which patient's results is undecided).
 */
export function fulfilmentOf(order: CpoeOrderRecord, lab: LabView): Fulfilment {
  if (order.detail.orderType !== 'lab') return { tracked: false };
  if (!lab.ok) return { tracked: true, stage: 'unknown' };

  // A lab order carries its CPOE order id.
  const record = lab.orders[order.orderId];
  if (record === undefined) return { tracked: true, stage: 'awaiting-lab' };

  switch (record.status) {
    case 'ordered':
      return { tracked: true, stage: 'received' };
    case 'cancelled':
      return { tracked: true, stage: 'cancelled' };
    case 'resulted':
      return {
        tracked: true,
        stage: 'resulted',
        ...(record.resultedAt !== undefined && { resultedAt: record.resultedAt }),
        amended: (record.amendments?.length ?? 0) > 0,
      };
  }
}
