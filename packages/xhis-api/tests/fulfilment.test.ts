import { describe, expect, it } from 'vitest';
import type { CpoeOrderRecord, ImagingContext, LabOrderRecord, PharmacyContext, StudyRecord } from '@xhis/core/clinical';
import { fulfilmentOf, type Departments, type ImagingView, type LabView, type PharmacyView } from '../src/readModel/fulfilment.js';

// Branded ids have no runtime effect, so plain strings are cast in the fixtures.
const order = (orderId: string, detail: object) =>
  ({ orderId, encounterId: 'e1', detail, placedAt: '2026-07-20T08:50:00.000Z' }) as unknown as CpoeOrderRecord;
const labOrder = (orderId = 'o1') => order(orderId, { orderType: 'lab', testCode: 'CBC' });
const imagingOrder = (orderId = 'o2') => order(orderId, { orderType: 'imaging', modality: 'CT' });
const pharmacyOrder = (orderId = 'o3') => order(orderId, { orderType: 'pharmacy', medicationCode: 'AMOX' });

const labRecord = (extra: Partial<LabOrderRecord> = {}) =>
  ({ orderId: 'o1', encounterId: 'e1', testCode: 'CBC', status: 'ordered', orderedAt: '2026-07-20T08:50:00.000Z', ...extra }) as unknown as LabOrderRecord;
const studyRecord = (extra: object = {}) =>
  ({ studyId: 'o2', encounterId: 'e1', modality: 'CT', status: 'ordered', orderedAt: '2026-07-20T08:50:00.000Z', ...extra }) as unknown as StudyRecord;
const prescriptionRecord = (extra: object = {}) =>
  ({ prescriptionId: 'o3', encounterId: 'e1', medicationCode: 'AMOX', status: 'prescribed', prescribedAt: '2026-07-20T08:50:00.000Z', ...extra }) as unknown as PharmacyContext['prescriptions'][string];

const UNREAD: Departments = { lab: { ok: false }, imaging: { ok: false }, pharmacy: { ok: false } };
const EMPTY: Departments = {
  lab: { ok: true, orders: {} },
  imaging: { ok: true, studies: {} },
  pharmacy: { ok: true, prescriptions: {} },
};
const withLab = (record?: LabOrderRecord, key = 'o1'): Departments => ({ ...EMPTY, lab: { ok: true, orders: record ? { [key]: record } : {} } as LabView });
const withStudy = (record?: StudyRecord, key = 'o2'): Departments => ({ ...EMPTY, imaging: { ok: true, studies: record ? { [key]: record } : {} } as ImagingView });
const withPrescription = (record?: ReturnType<typeof prescriptionRecord>, key = 'o3'): Departments => ({
  ...EMPTY,
  pharmacy: { ok: true, prescriptions: record ? { [key]: record } : {} } as PharmacyView,
});

describe('fulfilmentOf: lab', () => {
  it('an order the lab has not received yet is awaiting', () => {
    expect(fulfilmentOf(labOrder(), withLab())).toEqual({ tracked: true, department: 'lab', stage: 'awaiting' });
  });

  it('an order the lab holds, with no result, is received', () => {
    expect(fulfilmentOf(labOrder(), withLab(labRecord()))).toEqual({ tracked: true, department: 'lab', stage: 'received' });
  });

  it('a resulted order reports when it was resulted, and that it was not amended', () => {
    const record = labRecord({ status: 'resulted', result: 'Hb 13.1', resultedAt: '2026-07-20T10:00:00.000Z' } as Partial<LabOrderRecord>);
    expect(fulfilmentOf(labOrder(), withLab(record))).toEqual({
      tracked: true,
      department: 'lab',
      stage: 'completed',
      completedAt: '2026-07-20T10:00:00.000Z',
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
    const answer = fulfilmentOf(labOrder(), withLab(record));

    expect(answer).toMatchObject({ stage: 'completed', amended: true });
    expect(JSON.stringify(answer)).not.toContain('Hb');
  });

  it('a cancelled order is cancelled', () => {
    expect(fulfilmentOf(labOrder(), withLab(labRecord({ status: 'cancelled' })))).toEqual({ tracked: true, department: 'lab', stage: 'cancelled' });
  });

  it('looks the order up by its own order id, not by position', () => {
    expect(fulfilmentOf(labOrder('o1'), withLab(labRecord({ status: 'resulted' }), 'other'))).toEqual({
      tracked: true,
      department: 'lab',
      stage: 'awaiting',
    });
  });
});

describe('fulfilmentOf: imaging', () => {
  it('an order imaging has not received yet is awaiting', () => {
    expect(fulfilmentOf(imagingOrder(), withStudy())).toEqual({ tracked: true, department: 'imaging', stage: 'awaiting' });
  });

  it('a study imaging holds, not yet done, is received', () => {
    expect(fulfilmentOf(imagingOrder(), withStudy(studyRecord()))).toEqual({ tracked: true, department: 'imaging', stage: 'received' });
  });

  it('a study that was done but not reported is performed', () => {
    const record = studyRecord({ status: 'performed', performedAt: '2026-07-20T09:00:00.000Z', storageRef: 'pacs://x' });
    const answer = fulfilmentOf(imagingOrder(), withStudy(record));
    expect(answer).toEqual({ tracked: true, department: 'imaging', stage: 'performed' });
    expect(JSON.stringify(answer)).not.toContain('pacs');
  });

  it('a reported study is completed with the time it was reported, and not amended', () => {
    const record = studyRecord({ status: 'reported', reportText: 'no acute finding', reportedAt: '2026-07-20T11:00:00.000Z' });
    const answer = fulfilmentOf(imagingOrder(), withStudy(record));
    expect(answer).toEqual({ tracked: true, department: 'imaging', stage: 'completed', completedAt: '2026-07-20T11:00:00.000Z', amended: false });
    expect(JSON.stringify(answer)).not.toContain('acute');
  });

  it('a corrected report is amended, and neither report text appears', () => {
    const record = studyRecord({
      status: 'reported',
      reportText: 'small nodule',
      reportedAt: '2026-07-20T11:00:00.000Z',
      reportAmendments: [{ previousReportText: 'no acute finding', amendedAt: '2026-07-20T12:00:00.000Z' }],
    });
    const answer = fulfilmentOf(imagingOrder(), withStudy(record));
    expect(answer).toMatchObject({ stage: 'completed', amended: true });
    expect(JSON.stringify(answer)).not.toContain('nodule');
    expect(JSON.stringify(answer)).not.toContain('acute');
  });

  it('a cancelled study is cancelled', () => {
    expect(fulfilmentOf(imagingOrder(), withStudy(studyRecord({ status: 'cancelled' })))).toEqual({ tracked: true, department: 'imaging', stage: 'cancelled' });
  });

  it('looks the study up by its own order id', () => {
    expect(fulfilmentOf(imagingOrder('o2'), withStudy(studyRecord({ status: 'reported' }), 'other'))).toMatchObject({ stage: 'awaiting' });
  });
});

describe('fulfilmentOf: pharmacy', () => {
  it('an order the pharmacy has not received yet is awaiting', () => {
    expect(fulfilmentOf(pharmacyOrder(), withPrescription())).toEqual({ tracked: true, department: 'pharmacy', stage: 'awaiting' });
  });

  it('a prescription the pharmacy holds is received, not dispensed', () => {
    expect(fulfilmentOf(pharmacyOrder(), withPrescription(prescriptionRecord()))).toEqual({
      tracked: true,
      department: 'pharmacy',
      stage: 'received',
    });
  });

  it('a dispensed prescription is completed with the time it was dispensed, and has no amended flag', () => {
    const record = prescriptionRecord({ status: 'dispensed', dispensedAt: '2026-07-20T13:00:00.000Z' });
    const answer = fulfilmentOf(pharmacyOrder(), withPrescription(record));
    expect(answer).toEqual({ tracked: true, department: 'pharmacy', stage: 'completed', completedAt: '2026-07-20T13:00:00.000Z' });
  });

  it('looks the prescription up by its own order id', () => {
    expect(fulfilmentOf(pharmacyOrder('o3'), withPrescription(prescriptionRecord({ status: 'dispensed' }), 'other'))).toMatchObject({ stage: 'awaiting' });
  });
});

describe('fulfilmentOf: a department that cannot be read', () => {
  it.each([
    ['lab', labOrder()],
    ['imaging', imagingOrder()],
    ['pharmacy', pharmacyOrder()],
  ] as const)('%s status is unknown, never awaiting', (department, o) => {
    expect(fulfilmentOf(o, UNREAD)).toEqual({ tracked: true, department, stage: 'unknown' });
  });

  it('only the unreadable department\'s orders are unknown; the others are answered from their own state', () => {
    const lab: Departments = { ...EMPTY, lab: { ok: false } };
    expect(fulfilmentOf(labOrder(), lab)).toMatchObject({ stage: 'unknown' });
    expect(fulfilmentOf(imagingOrder(), lab)).toMatchObject({ stage: 'awaiting' });
    expect(fulfilmentOf(pharmacyOrder(), lab)).toMatchObject({ stage: 'awaiting' });
  });
});

describe('what the answer never carries', () => {
  it('has no report, result or storage text for any department', () => {
    const everything: Departments = {
      lab: { ok: true, orders: { o1: labRecord({ status: 'resulted', result: 'SECRET-LAB', resultedAt: 't' } as Partial<LabOrderRecord>) } },
      imaging: { ok: true, studies: { o2: studyRecord({ status: 'reported', reportText: 'SECRET-IMG', reportedAt: 't', storageRef: 'SECRET-REF' }) } } as { ok: true; studies: ImagingContext['studies'] },
      pharmacy: { ok: true, prescriptions: { o3: prescriptionRecord({ status: 'dispensed', dispensedAt: 't' }) } },
    };
    for (const o of [labOrder(), imagingOrder(), pharmacyOrder()]) {
      expect(JSON.stringify(fulfilmentOf(o, everything))).not.toMatch(/SECRET/);
    }
  });
});
