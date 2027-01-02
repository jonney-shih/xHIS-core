import { describe, expect, it } from 'vitest';
import { describeFulfilment, describeOrder, formatTime } from '../src/format.js';

describe('describeOrder', () => {
  it('names the kind and shows the code the server holds', () => {
    expect(describeOrder({ orderType: 'lab', testCode: 'CBC' })).toBe('檢驗　CBC');
    expect(describeOrder({ orderType: 'imaging', modality: 'CT' })).toBe('影像　CT');
    expect(describeOrder({ orderType: 'pharmacy', medicationCode: 'AMOX500' })).toBe('藥物　AMOX500');
  });

  it('renders markup in a code as text, never as markup', () => {
    // React escapes it; this pins that the formatter does not build HTML itself.
    expect(describeOrder({ orderType: 'imaging', modality: '<img src=x onerror=alert(1)>' })).toBe('影像　<img src=x onerror=alert(1)>');
  });
});

describe('formatTime', () => {
  it('falls back to the raw string for something that is not a time rather than showing "Invalid Date"', () => {
    expect(formatTime('not-a-time')).toBe('not-a-time');
    expect(formatTime('2026-07-20T08:00:00.000Z')).not.toBe('2026-07-20T08:00:00.000Z');
  });
});

describe('describeFulfilment', () => {
  it('says plainly where a lab order stands', () => {
    expect(describeFulfilment({ tracked: true, stage: 'awaiting-lab' })).toBe('已下單，檢驗科尚未收到');
    expect(describeFulfilment({ tracked: true, stage: 'received' })).toBe('檢驗科已收到，尚無報告');
    expect(describeFulfilment({ tracked: true, stage: 'cancelled' })).toBe('已取消');
  });

  it('an unknown status says it is unknown, and is not worded like waiting or like received', () => {
    const text = describeFulfilment({ tracked: true, stage: 'unknown' });
    expect(text).toBe('狀態未知');
    expect(text).not.toContain('尚未收到');
    expect(text).not.toContain('已收到');
  });

  it('a result says when it was produced, and says when it was later corrected', () => {
    const plain = describeFulfilment({ tracked: true, stage: 'resulted', resultedAt: '2026-07-20T10:00:00.000Z' });
    expect(plain).toContain('已出報告');
    expect(plain).not.toContain('更正');
    expect(describeFulfilment({ tracked: true, stage: 'resulted', resultedAt: '2026-07-20T10:00:00.000Z', amended: true })).toContain('報告曾更正');
    expect(describeFulfilment({ tracked: true, stage: 'resulted' })).toBe('已出報告');
  });

  it('an order type that is not followed says so instead of implying nothing happened', () => {
    expect(describeFulfilment({ tracked: false })).toBe('此類醫令尚未追蹤狀態');
  });
});
