import { describe, expect, it } from 'vitest';
import { parseEncounterDetail, parseFulfilment } from '../../src/api/parse.js';

const UNKNOWN = { tracked: true, stage: 'unknown' };

describe('parseFulfilment', () => {
  it.each(['awaiting-lab', 'received', 'resulted', 'cancelled', 'unknown'])('reads the stage %s', (stage) => {
    expect(parseFulfilment({ tracked: true, stage })).toEqual({ tracked: true, stage });
  });

  it('reads an order that is not followed', () => {
    expect(parseFulfilment({ tracked: false })).toEqual({ tracked: false });
  });

  it('carries when a result was produced and whether it was corrected, and nothing else', () => {
    expect(
      parseFulfilment({ tracked: true, stage: 'resulted', resultedAt: '2026-07-20T10:00:00.000Z', amended: true, result: 'Hb 13.1', secret: 1 }),
    ).toEqual({ tracked: true, stage: 'resulted', resultedAt: '2026-07-20T10:00:00.000Z', amended: true });
  });

  it.each([
    ['missing (an older server)', undefined],
    ['null', null],
    ['a string', 'received'],
    ['an array', []],
    ['tracked of the wrong type', { tracked: 'yes', stage: 'received' }],
    ['a stage this client does not know', { tracked: true, stage: 'shipped' }],
    ['a tracked order with no stage', { tracked: true }],
    ['a stage of the wrong type', { tracked: true, stage: 3 }],
  ])('is unknown, never a guess, when the status is %s', (_label, value) => {
    expect(parseFulfilment(value)).toEqual(UNKNOWN);
  });

  it('does not treat amended: "true" (a string) as amended', () => {
    expect(parseFulfilment({ tracked: true, stage: 'resulted', amended: 'true' })).toEqual({ tracked: true, stage: 'resulted' });
  });
});

describe('parseEncounterDetail with statuses', () => {
  const encounter = { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' };
  const order = (fulfilment?: unknown) => ({
    orderId: 'o1',
    encounterId: 'e1',
    detail: { orderType: 'lab', testCode: 'CBC' },
    placedAt: '2026-07-20T08:50:00.000Z',
    ...(fulfilment !== undefined && { fulfilment }),
  });

  it('attaches each order\'s status', () => {
    const detail = parseEncounterDetail({ encounter, orders: [order({ tracked: true, stage: 'received' })] });
    expect(detail?.orders[0]?.fulfilment).toEqual({ tracked: true, stage: 'received' });
  });

  it('an order with no status is still shown, with its status unknown', () => {
    const detail = parseEncounterDetail({ encounter, orders: [order()] });
    expect(detail?.orders).toHaveLength(1);
    expect(detail?.orders[0]?.fulfilment).toEqual(UNKNOWN);
  });

  it('a malformed status does not hide the order or spoil the page', () => {
    const detail = parseEncounterDetail({ encounter, orders: [order({ tracked: true, stage: 'shipped' }), order({ tracked: false })] });
    expect(detail?.orders.map((o) => o.fulfilment)).toEqual([UNKNOWN, { tracked: false }]);
  });

  it('a malformed ORDER still fails the whole page, as before', () => {
    expect(parseEncounterDetail({ encounter, orders: [{ ...order(), orderId: '' }] })).toBeUndefined();
  });
});
