import { describe, expect, it } from 'vitest';
import { describeOrder, formatTime } from '../src/format.js';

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
