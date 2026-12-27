import { describe, expect, it } from 'vitest';
import { checkLabDraft, MAX_CODE_LENGTH, newOrderId } from '../src/orderDraft.js';

describe('checkLabDraft', () => {
  it('builds exactly the request the API takes, with the code trimmed', () => {
    expect(checkLabDraft({ orderId: 'ord-1', testCode: '  CBC \n' })).toEqual({
      ok: true,
      request: { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } },
    });
  });

  it('refuses an empty or whitespace-only code', () => {
    expect(checkLabDraft({ orderId: 'o', testCode: '' })).toEqual({ ok: false, problem: 'testCode-empty' });
    expect(checkLabDraft({ orderId: 'o', testCode: ' \t ' })).toEqual({ ok: false, problem: 'testCode-empty' });
  });

  it('accepts the longest code the server accepts and refuses one more', () => {
    expect(checkLabDraft({ orderId: 'o', testCode: 'x'.repeat(MAX_CODE_LENGTH) }).ok).toBe(true);
    expect(checkLabDraft({ orderId: 'o', testCode: 'x'.repeat(MAX_CODE_LENGTH + 1) })).toEqual({ ok: false, problem: 'testCode-too-long' });
  });
});

describe('newOrderId', () => {
  it('is unique per call and within the server limit of 128 characters', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newOrderId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(128);
  });
});
