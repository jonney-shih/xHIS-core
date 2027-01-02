import { describe, expect, it } from 'vitest';
import { describeFulfilment, describeOrder, formatTime, RECEIVED_NOTE } from '../src/format.js';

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
  const f = (department: 'lab' | 'imaging' | 'pharmacy', stage: string, extra: object = {}) =>
    ({ tracked: true, department, stage, ...extra }) as Parameters<typeof describeFulfilment>[0];

  it('says plainly where a lab order stands', () => {
    expect(describeFulfilment(f('lab', 'awaiting'))).toBe('已下單，檢驗科尚未收到');
    expect(describeFulfilment(f('lab', 'received'))).toBe('檢驗科已收到，尚無報告');
    expect(describeFulfilment(f('lab', 'cancelled'))).toBe('已取消');
  });

  it('says plainly where an imaging order stands, including that the study was done but has no report', () => {
    expect(describeFulfilment(f('imaging', 'awaiting'))).toBe('已下單，放射科尚未收到');
    expect(describeFulfilment(f('imaging', 'received'))).toBe('放射科已收到，尚未檢查');
    expect(describeFulfilment(f('imaging', 'performed'))).toBe('已完成檢查，尚無報告');
    expect(describeFulfilment(f('imaging', 'cancelled'))).toBe('已取消');
  });

  it('says plainly where a pharmacy order stands, and never says a medication was dispensed before it was', () => {
    expect(describeFulfilment(f('pharmacy', 'awaiting'))).toBe('已開立，藥局尚未收到');
    expect(describeFulfilment(f('pharmacy', 'received'))).toBe('藥局已收到，尚未調劑');
    expect(describeFulfilment(f('pharmacy', 'received'))).not.toContain('已調劑');
  });

  it.each(['lab', 'imaging', 'pharmacy'] as const)('an unknown %s status says it is unknown, and is not worded like waiting or like received', (department) => {
    const text = describeFulfilment(f(department, 'unknown'));
    expect(text).toBe('狀態未知');
    expect(text).not.toContain('尚未收到');
    expect(text).not.toContain('已收到');
  });

  it('a report says when it was produced, and says when it was later corrected', () => {
    for (const department of ['lab', 'imaging'] as const) {
      const plain = describeFulfilment(f(department, 'completed', { completedAt: '2026-07-20T10:00:00.000Z' }));
      expect(plain).toContain('已出報告');
      expect(plain).not.toContain('更正');
      expect(describeFulfilment(f(department, 'completed', { completedAt: '2026-07-20T10:00:00.000Z', amended: true }))).toContain('報告曾更正');
      expect(describeFulfilment(f(department, 'completed'))).toBe('已出報告');
    }
  });

  it('a dispensed medication says it was dispensed, and when', () => {
    expect(describeFulfilment(f('pharmacy', 'completed'))).toBe('已調劑');
    expect(describeFulfilment(f('pharmacy', 'completed', { completedAt: '2026-07-20T10:00:00.000Z' }))).toMatch(/^已調劑（.+）$/);
  });

  it('a stage a department cannot have is shown as unknown, not as something it did', () => {
    expect(describeFulfilment(f('pharmacy', 'cancelled'))).toBe('狀態未知');
    expect(describeFulfilment(f('lab', 'performed'))).toBe('狀態未知');
  });

  it('an order type that is not followed says so instead of implying nothing happened', () => {
    expect(describeFulfilment({ tracked: false })).toBe('此類醫令尚未追蹤狀態');
  });

  it('the note beside the list says that "received" is not "seen by someone"', () => {
    expect(RECEIVED_NOTE).toContain('只表示該科的系統裡已有這筆醫令');
    expect(RECEIVED_NOTE).toContain('還沒有作業畫面');
    expect(RECEIVED_NOTE).toContain('不代表有人已經看到或處理');
  });
});
