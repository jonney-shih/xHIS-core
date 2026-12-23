import { describe, expect, it } from 'vitest';
import { amendLabResultHandler } from '../../../src/instructions/lab/handlers/amendLabResult.js';
import { labOrderId } from '../../../src/instructions/lab/ids.js';
import { labEngine } from '../../../src/instructions/lab/engine.js';
import { encounterId, isoTimestamp } from '../../../src/instructions/patient/ids.js';
import type { LabContext, LabOrderRecord } from '../../../src/instructions/lab/types.js';

const base: LabOrderRecord = {
  orderId: labOrderId('order-1'),
  encounterId: encounterId('encounter-1'),
  testCode: 'K',
  status: 'resulted',
  orderedAt: isoTimestamp('2026-07-18T00:00:00.000Z'),
  result: 'K 6.1',
  resultedAt: isoTimestamp('2026-07-19T00:00:00.000Z'),
};

const resulted: LabContext = { orders: { 'order-1': base } };

function amend(result: string, amendedAt = '2026-07-19T06:00:00.000Z') {
  return { kind: 'AmendLabResult' as const, orderId: labOrderId('order-1'), result, amendedAt: isoTimestamp(amendedAt) };
}

describe('amendLabResultHandler', () => {
  it('replaces the result, keeps the replaced text and the original resultedAt, and emits LabResultAmended', () => {
    const result = amendLabResultHandler(resulted, amend('K 4.1 (hemolyzed sample, redrawn)'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.context.orders['order-1']).toEqual({
      ...base,
      result: 'K 4.1 (hemolyzed sample, redrawn)',
      amendments: [{ previousResult: 'K 6.1', amendedAt: '2026-07-19T06:00:00.000Z' }],
    });
    expect(result.value.effects).toEqual([
      {
        kind: 'LabResultAmended',
        orderId: 'order-1',
        encounterId: 'encounter-1',
        result: 'K 4.1 (hemolyzed sample, redrawn)',
        previousResult: 'K 6.1',
        amendedAt: '2026-07-19T06:00:00.000Z',
      },
    ]);
  });

  it('keeps every earlier value across repeated amendments, oldest first', () => {
    const first = amendLabResultHandler(resulted, amend('K 4.1', '2026-07-19T06:00:00.000Z'));
    if (!first.ok) throw new Error('expected ok');
    const second = amendLabResultHandler(first.value.context, amend('K 4.3', '2026-07-19T09:00:00.000Z'));
    if (!second.ok) throw new Error('expected ok');

    const order = second.value.context.orders['order-1']!;
    expect(order.result).toBe('K 4.3');
    expect(order.amendments).toEqual([
      { previousResult: 'K 6.1', amendedAt: '2026-07-19T06:00:00.000Z' },
      { previousResult: 'K 4.1', amendedAt: '2026-07-19T09:00:00.000Z' },
    ]);
  });

  it('does not mutate the context it was given', () => {
    amendLabResultHandler(resulted, amend('K 4.1'));
    expect(resulted.orders['order-1']).toEqual(base);
  });

  it('rejects an order that does not exist', () => {
    expect(amendLabResultHandler({ orders: {} }, amend('K 4.1'))).toEqual({
      ok: false,
      error: { kind: 'LabOrderNotFound', orderId: 'order-1' },
    });
  });

  it('rejects an order that has no result yet -- an amendment must not stand in for a first result', () => {
    const pending: LabContext = { orders: { 'order-1': { ...base, status: 'ordered', result: undefined, resultedAt: undefined } } };
    expect(amendLabResultHandler(pending, amend('K 4.1'))).toEqual({
      ok: false,
      error: { kind: 'LabOrderNotResulted', orderId: 'order-1' },
    });
  });

  it('rejects a cancelled order', () => {
    const cancelled: LabContext = { orders: { 'order-1': { ...base, status: 'cancelled', result: undefined, resultedAt: undefined } } };
    expect(amendLabResultHandler(cancelled, amend('K 4.1'))).toEqual({
      ok: false,
      error: { kind: 'LabOrderNotResulted', orderId: 'order-1' },
    });
  });

  it('rejects an amendment identical to the current result, so a redelivery cannot add a duplicate history entry', () => {
    expect(amendLabResultHandler(resulted, amend('K 6.1'))).toEqual({
      ok: false,
      error: { kind: 'LabResultUnchanged', orderId: 'order-1' },
    });
  });

  it('is dispatched by the lab engine, and ReportLabResult still refuses an already-resulted order', () => {
    const viaEngine = labEngine.execute(resulted, amend('K 4.1'));
    expect(viaEngine.ok).toBe(true);

    const report = labEngine.execute(resulted, {
      kind: 'ReportLabResult',
      orderId: labOrderId('order-1'),
      result: 'K 4.1',
      resultedAt: isoTimestamp('2026-07-19T06:00:00.000Z'),
    });
    expect(report).toEqual({ ok: false, error: { kind: 'LabOrderNotPending', orderId: 'order-1' } });
  });
});
