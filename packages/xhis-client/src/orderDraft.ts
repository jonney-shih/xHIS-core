import type { PlaceOrderRequest } from './api/types.js';

/**
 * Local input pre-validation (CLAUDE.md guardrail 2): a convenience so an
 * obviously empty form does not cost a round trip. It is never the gate --
 * the server re-validates everything and its answer is the one that counts.
 * The limits below mirror the server's body schema (1-128 characters) only so
 * the message appears sooner; if they ever drift, the server wins.
 *
 * Deliberately no list of valid codes or modalities: the server accepts any
 * non-empty string, and which tests / modalities exist is a catalogue the
 * laboratory and radiology own. A list written here would silently disagree
 * with what the server actually accepts.
 */
export const MAX_CODE_LENGTH = 128;

export type OrderKind = 'lab' | 'imaging';

export type DraftCheck =
  | { readonly ok: true; readonly request: PlaceOrderRequest }
  | { readonly ok: false; readonly problem: 'code-empty' | 'code-too-long' };

export function checkOrderDraft(draft: { readonly kind: OrderKind; readonly orderId: string; readonly code: string }): DraftCheck {
  const code = draft.code.trim();
  if (code === '') return { ok: false, problem: 'code-empty' };
  if (code.length > MAX_CODE_LENGTH) return { ok: false, problem: 'code-too-long' };
  return {
    ok: true,
    request: {
      orderId: draft.orderId,
      detail: draft.kind === 'lab' ? { orderType: 'lab', testCode: code } : { orderType: 'imaging', modality: code },
    },
  };
}

/**
 * An order's idempotency key. It is made once per order being composed and
 * kept across retries, so a retry after a lost response lands on the order
 * that may already exist (`already-placed`) instead of creating a second one.
 */
export function newOrderId(): string {
  return `ord-${crypto.randomUUID()}`;
}
