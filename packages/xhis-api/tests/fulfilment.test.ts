import { describe, expect, it } from 'vitest';
import type { CpoeOrderRecord, LabOrderRecord } from '@xhis/core/clinical';
import { fulfilmentOf, type LabView } from '../src/readModel/fulfilment.js';

// Branded ids have no runtime effect, so plain strings are cast in the fixtures.
const labOrder = (orderId = 'o1') =>
  ({ orderId, encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' }, placedAt: '2026-07-20T08:50:00.000Z' }) as unknown as CpoeOrderRecord;
const imagingOrder = { orderId: 'o2', encounterId: 'e1', detail: { orderType: 'imaging', modality: 'CT' }, placedAt: '2026-07-20T08:51:00.000Z' } as unknown as CpoeOrderRecord;
const pharmacyOrder = { orderId: 'o3', encounterId: 'e1', detail: { orderType: 'pharmacy', medicationCode: 'AMOX' }, placedAt: '2026-07-20T08:52:00.000Z' } as unknown as CpoeOrderRecord;

const labRecord = (extra: Partial<LabOrderRecord> = {}) =>
  ({ orderId: 'o1', encounterId: 'e1', testCode: 'CBC', status: 'ordered', orderedAt: '2026-07-20T08:50:00.000Z', ...extra }) as unknown as LabOrderRecord;
const labWith = (record?: LabOrderRecord): LabView => ({ ok: true, orders: record ? { o1: record } : {} });

describe('fulfilmentOf', () => {
  it('a lab order the lab has not received yet is awaiting the lab', () => {
    expect(fulfilmentOf(labOrder(), labWith())).toEqual({ tracked: true, stage: 'awaiting-lab' });
  });

  it('a lab order the lab holds, with no result, is received', () => {
    expect(fulfilmentOf(labOrder(), labWith(labRecord()))).toEqual({ tracked: true, stage: 'received' });
  });

  it('a resulted order reports when it was resulted, and that it was not amended', () => {
    const record = labRecord({ status: 'resulted', result: 'Hb 13.1', resultedAt: '2026-07-20T10:00:00.000Z' } as Partial<LabOrderRecord>);
    expect(fulfilmentOf(labOrder(), labWith(record))).toEqual({
      tracked: true,
      stage: 'resulted',
      resultedAt: '2026-07-20T10:00:00.000Z',
      amended: false,
    });
  });

  it('a corrected result is reported as amended, with no result text in the answer', () => {
    const record = labRecord({
      status: 'resulted',
      result: 'Hb 12.1',
      resultedAt: '2026-07-20T10:00:00.000Z',
      amendments: [{ previousResult: 'Hb 13.1' }],
    } as unknown as Partial<LabOrderRecord>);
    const answer = fulfilmentOf(labOrder(), labWith(record));

    expect(answer).toMatchObject({ stage: 'resulted', amended: true });
    expect(JSON.stringify(answer)).not.toContain('Hb');
  });

  it('a cancelled lab order is cancelled', () => {
    expect(fulfilmentOf(labOrder(), labWith(labRecord({ status: 'cancelled' })))).toEqual({ tracked: true, stage: 'cancelled' });
  });

  it('when the lab cannot be read the status is unknown, never awaiting', () => {
    expect(fulfilmentOf(labOrder(), { ok: false })).toEqual({ tracked: true, stage: 'unknown' });
  });

  it('looks the lab order up by its own order id, not by position', () => {
    const lab: LabView = { ok: true, orders: { other: labRecord({ status: 'resulted' }) } };
    expect(fulfilmentOf(labOrder('o1'), lab)).toEqual({ tracked: true, stage: 'awaiting-lab' });
  });

  it.each([imagingOrder, pharmacyOrder])('an %j order is not followed, and says so', (order) => {
    expect(fulfilmentOf(order, labWith(labRecord()))).toEqual({ tracked: false });
    expect(fulfilmentOf(order, { ok: false })).toEqual({ tracked: false });
  });
});
