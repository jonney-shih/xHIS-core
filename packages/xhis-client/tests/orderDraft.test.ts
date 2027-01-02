import { describe, expect, it } from 'vitest';
import { checkOrderDraft, MAX_CODE_LENGTH, newOrderId } from '../src/orderDraft.js';

describe('checkOrderDraft', () => {
  it('builds exactly the request the API takes for a lab order, with the code trimmed', () => {
    expect(checkOrderDraft({ kind: 'lab', orderId: 'ord-1', code: '  CBC \n' })).toEqual({
      ok: true,
      request: { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } },
    });
  });

  it('builds the imaging request with the code as the modality', () => {
    expect(checkOrderDraft({ kind: 'imaging', orderId: 'ord-2', code: ' CT ' })).toEqual({
      ok: true,
      request: { orderId: 'ord-2', detail: { orderType: 'imaging', modality: 'CT' } },
    });
  });

  it('builds the pharmacy request with the code as the medication code, and nothing else about the drug', () => {
    const check = checkOrderDraft({ kind: 'pharmacy', orderId: 'ord-3', code: ' AMOX500 ' });
    expect(check).toEqual({
      ok: true,
      request: { orderId: 'ord-3', detail: { orderType: 'pharmacy', medicationCode: 'AMOX500' } },
    });
    // No dose, route, frequency or duration: the server accepts none, and the pharmacy department owns that definition.
    if (check.ok) expect(Object.keys(check.request.detail).sort()).toEqual(['medicationCode', 'orderType']);
  });

  it.each(['lab', 'imaging', 'pharmacy'] as const)('%s: refuses an empty or whitespace-only code', (kind) => {
    expect(checkOrderDraft({ kind, orderId: 'o', code: '' })).toEqual({ ok: false, problem: 'code-empty' });
    expect(checkOrderDraft({ kind, orderId: 'o', code: ' \t ' })).toEqual({ ok: false, problem: 'code-empty' });
  });

  it.each(['lab', 'imaging', 'pharmacy'] as const)('%s: accepts the longest code the server accepts and refuses one more', (kind) => {
    expect(checkOrderDraft({ kind, orderId: 'o', code: 'x'.repeat(MAX_CODE_LENGTH) }).ok).toBe(true);
    expect(checkOrderDraft({ kind, orderId: 'o', code: 'x'.repeat(MAX_CODE_LENGTH + 1) })).toEqual({ ok: false, problem: 'code-too-long' });
  });

  it('does not judge which codes or modalities exist -- that catalogue is the server\'s and the departments\'', () => {
    for (const code of ['CBC', 'zzz', '不存在的檢查', 'DOES-NOT-EXIST']) {
      for (const kind of ['lab', 'imaging', 'pharmacy'] as const) {
        expect(checkOrderDraft({ kind, orderId: 'o', code }).ok).toBe(true);
      }
    }
  });
});

describe('newOrderId', () => {
  it('is unique per call and within the server limit of 128 characters', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newOrderId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(128);
  });
});
