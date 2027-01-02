import { describe, expect, it } from 'vitest';
import { parseEncounterDetail, parseFulfilment } from '../../src/api/parse.js';

const UNKNOWN = { tracked: true, department: 'lab', stage: 'unknown' };

describe('parseFulfilment', () => {
  it.each([
    ['lab', ['awaiting', 'received', 'completed', 'cancelled', 'unknown']],
    ['imaging', ['awaiting', 'received', 'performed', 'completed', 'cancelled', 'unknown']],
    ['pharmacy', ['awaiting', 'received', 'completed', 'unknown']],
  ] as const)('reads every stage a %s order can be in', (department, stages) => {
    for (const stage of stages) {
      expect(parseFulfilment({ tracked: true, department, stage }, department)).toEqual({ tracked: true, department, stage });
    }
  });

  it.each([
    ['lab', 'performed'],
    ['pharmacy', 'performed'],
    ['pharmacy', 'cancelled'],
  ] as const)('does not believe a %s order being %s: that department cannot be', (department, stage) => {
    expect(parseFulfilment({ tracked: true, department, stage }, department)).toEqual({ tracked: true, department, stage: 'unknown' });
  });

  it('does not believe a status that names another department than the order\'s own', () => {
    expect(parseFulfilment({ tracked: true, department: 'imaging', stage: 'completed' }, 'lab')).toEqual(UNKNOWN);
    expect(parseFulfilment({ tracked: true, stage: 'completed' }, 'pharmacy')).toEqual({ tracked: true, department: 'pharmacy', stage: 'unknown' });
  });

  it('reads an order that is not followed', () => {
    expect(parseFulfilment({ tracked: false }, 'lab')).toEqual({ tracked: false });
  });

  it('carries when it was completed and whether a report was corrected, and nothing else', () => {
    expect(
      parseFulfilment(
        { tracked: true, department: 'imaging', stage: 'completed', completedAt: '2026-07-20T10:00:00.000Z', amended: true, result: 'Hb 13.1', reportText: 'x', secret: 1 },
        'imaging',
      ),
    ).toEqual({ tracked: true, department: 'imaging', stage: 'completed', completedAt: '2026-07-20T10:00:00.000Z', amended: true });
  });

  it('a medication has no "amended", and a time belongs only to a completed order', () => {
    expect(parseFulfilment({ tracked: true, department: 'pharmacy', stage: 'completed', completedAt: 't', amended: true }, 'pharmacy')).toEqual({
      tracked: true,
      department: 'pharmacy',
      stage: 'completed',
      completedAt: 't',
    });
    expect(parseFulfilment({ tracked: true, department: 'lab', stage: 'received', completedAt: 't', amended: true }, 'lab')).toEqual({
      tracked: true,
      department: 'lab',
      stage: 'received',
    });
  });

  it.each([
    ['missing (an older server)', undefined],
    ['null', null],
    ['a string', 'received'],
    ['an array', []],
    ['tracked of the wrong type', { tracked: 'yes', department: 'lab', stage: 'received' }],
    ['the old lab-only shape, with no department', { tracked: true, stage: 'received' }],
    ['a stage this client does not know', { tracked: true, department: 'lab', stage: 'shipped' }],
    ['the old stage names', { tracked: true, department: 'lab', stage: 'awaiting-lab' }],
    ['a tracked order with no stage', { tracked: true, department: 'lab' }],
    ['a stage of the wrong type', { tracked: true, department: 'lab', stage: 3 }],
  ])('is unknown, never a guess, when the status is %s', (_label, value) => {
    expect(parseFulfilment(value, 'lab')).toEqual(UNKNOWN);
  });

  it('does not treat amended: "true" (a string) as amended', () => {
    expect(parseFulfilment({ tracked: true, department: 'lab', stage: 'completed', amended: 'true' }, 'lab')).toEqual({
      tracked: true,
      department: 'lab',
      stage: 'completed',
    });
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
    const detail = parseEncounterDetail({ encounter, orders: [order({ tracked: true, department: 'lab', stage: 'received' })] });
    expect(detail?.orders[0]?.fulfilment).toEqual({ tracked: true, department: 'lab', stage: 'received' });
  });

  it.each([
    ['imaging', { orderType: 'imaging', modality: 'CT' }, 'performed'],
    ['pharmacy', { orderType: 'pharmacy', medicationCode: 'AMOX500' }, 'received'],
  ] as const)('reads a %s order\'s status as that department\'s, taking the department from what was ordered', (department, detail, stage) => {
    const parsed = parseEncounterDetail({ encounter, orders: [{ ...order({ tracked: true, department, stage }), detail }] });
    expect(parsed?.orders[0]?.fulfilment).toEqual({ tracked: true, department, stage });
  });

  it('an order with no status is still shown, with its status unknown', () => {
    const detail = parseEncounterDetail({ encounter, orders: [order()] });
    expect(detail?.orders).toHaveLength(1);
    expect(detail?.orders[0]?.fulfilment).toEqual(UNKNOWN);
  });

  it('a malformed status does not hide the order or spoil the page', () => {
    const detail = parseEncounterDetail({ encounter, orders: [order({ tracked: true, department: 'lab', stage: 'shipped' }), order({ tracked: false })] });
    expect(detail?.orders.map((o) => o.fulfilment)).toEqual([UNKNOWN, { tracked: false }]);
  });

  it('a malformed ORDER still fails the whole page, as before', () => {
    expect(parseEncounterDetail({ encounter, orders: [{ ...order(), orderId: '' }] })).toBeUndefined();
  });
});
