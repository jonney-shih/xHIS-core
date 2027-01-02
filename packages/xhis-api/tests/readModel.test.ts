import { describe, expect, it } from 'vitest';
import type { OutpatientContext } from '@xhis/core/clinical';
import { getEncounterDetail, listEncounters } from '../src/readModel/encounters.js';
import type { Departments } from '../src/readModel/fulfilment.js';

const UNREAD: Departments = { lab: { ok: false }, imaging: { ok: false }, pharmacy: { ok: false } };

// Branded id types have no runtime effect, so plain strings are cast in the fixture.
const ctx = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
    e2: { encounterId: 'e2', patientId: 'p2', status: 'completed', checkedInAt: '2026-07-20T09:00:00.000Z', completedAt: '2026-07-20T10:00:00.000Z' },
    e3: { encounterId: 'e3', patientId: 'p3', status: 'checked-in', checkedInAt: '2026-07-20T09:00:00.000Z' },
  },
  soapNotes: {
    n2: { noteId: 'n2', encounterId: 'e1', authorStaffId: 's1', subjective: 's', objective: 'o', assessment: 'a', plan: 'p', status: 'finalized', recordedAt: '2026-07-20T08:30:00.000Z', finalizedAt: '2026-07-20T08:40:00.000Z' },
    n1: { noteId: 'n1', encounterId: 'e1', authorStaffId: 's1', subjective: 's', objective: 'o', assessment: 'a', plan: 'p', status: 'draft', recordedAt: '2026-07-20T08:10:00.000Z' },
    n3: { noteId: 'n3', encounterId: 'e2', authorStaffId: 's1', subjective: 's', objective: 'o', assessment: 'a', plan: 'p', status: 'draft', recordedAt: '2026-07-20T09:10:00.000Z' },
  },
  cpoeOrders: {
    o1: { orderId: 'o1', encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' }, placedAt: '2026-07-20T08:50:00.000Z' },
    o2: { orderId: 'o2', encounterId: 'e2', detail: { orderType: 'imaging', modality: 'CT' }, placedAt: '2026-07-20T09:20:00.000Z' },
  },
} as unknown as OutpatientContext;

const ids = (page: { items: readonly { encounterId: string }[] }) => page.items.map((item) => item.encounterId);

describe('listEncounters', () => {
  it('lists newest check-in first, breaking ties by encounter id', () => {
    expect(ids(listEncounters(ctx, { limit: 50, offset: 0 }))).toEqual(['e2', 'e3', 'e1']);
  });

  it('filters by status and reports the filtered total', () => {
    const page = listEncounters(ctx, { status: 'checked-in', limit: 50, offset: 0 });
    expect(ids(page)).toEqual(['e3', 'e1']);
    expect(page.total).toBe(2);
  });

  it('pages without overlap or gaps, and reports the full total on every page', () => {
    const first = listEncounters(ctx, { limit: 2, offset: 0 });
    const second = listEncounters(ctx, { limit: 2, offset: 2 });
    expect([...ids(first), ...ids(second)]).toEqual(['e2', 'e3', 'e1']);
    expect([first.total, second.total]).toEqual([3, 3]);
  });

  it('an offset past the end is an empty page, not an error', () => {
    expect(listEncounters(ctx, { limit: 10, offset: 99 })).toMatchObject({ total: 3, items: [] });
  });
});

describe('getEncounterDetail', () => {
  it('returns only that encounter\'s notes and orders, oldest first', () => {
    const detail = getEncounterDetail(ctx, 'e1', 's1', UNREAD)!;
    expect(detail.encounter.encounterId).toBe('e1');
    expect(detail.soapNotes.map((n) => n.noteId)).toEqual(['n1', 'n2']);
    expect(detail.orders.map((o) => o.orderId)).toEqual(['o1']);
  });

  it('shows a draft note only to its author; a finalized note to any viewer', () => {
    expect(getEncounterDetail(ctx, 'e1', 's1', UNREAD)!.soapNotes.map((n) => n.noteId)).toEqual(['n1', 'n2']);
    // Someone else sees the finalized note n2 but not the author's draft n1.
    expect(getEncounterDetail(ctx, 'e1', 's2', UNREAD)!.soapNotes.map((n) => n.noteId)).toEqual(['n2']);
  });

  it('is undefined for an unknown encounter', () => {
    expect(getEncounterDetail(ctx, 'nope', 's1', UNREAD)).toBeUndefined();
  });
});
