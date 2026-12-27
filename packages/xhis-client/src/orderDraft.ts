import type { PlaceOrderRequest } from './api/types.js';

/**
 * Local input pre-validation (CLAUDE.md guardrail 2): a convenience so an
 * obviously empty form does not cost a round trip. It is never the gate --
 * the server re-validates everything and its answer is the one that counts.
 * The limits below mirror the server's body schema (1-128 characters) only so
 * the message appears sooner; if they ever drift, the server wins.
 */
export const MAX_CODE_LENGTH = 128;

export type DraftCheck =
  | { readonly ok: true; readonly request: PlaceOrderRequest }
  | { readonly ok: false; readonly problem: 'testCode-empty' | 'testCode-too-long' };

export function checkLabDraft(draft: { readonly orderId: string; readonly testCode: string }): DraftCheck {
  const testCode = draft.testCode.trim();
  if (testCode === '') return { ok: false, problem: 'testCode-empty' };
  if (testCode.length > MAX_CODE_LENGTH) return { ok: false, problem: 'testCode-too-long' };
  return { ok: true, request: { orderId: draft.orderId, detail: { orderType: 'lab', testCode } } };
}

/**
 * An order's idempotency key. It is made once per order being composed and
 * kept across retries, so a retry after a lost response lands on the order
 * that may already exist (`already-placed`) instead of creating a second one.
 */
export function newOrderId(): string {
  return `ord-${crypto.randomUUID()}`;
}
