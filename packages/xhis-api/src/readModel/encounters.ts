import type {
  CpoeOrderRecord,
  OutpatientContext,
  OutpatientEncounterRecord,
  SoapNoteRecord,
} from '@xhis/core/clinical';
import { fulfilmentOf, type Departments, type Fulfilment } from './fulfilment.js';

/**
 * Pure projections of `OutpatientContext` for the HTTP layer. No I/O, no
 * clock, no authorization: the routes decide who may call these, and
 * these only decide what the data looks like. Everything is derived from
 * the latest committed context, so a read never shows state the system of
 * record does not hold.
 */

export const EMPTY_OUTPATIENT_CONTEXT: OutpatientContext = { encounters: {}, soapNotes: {}, cpoeOrders: {} };

export interface EncounterQuery {
  readonly status?: OutpatientEncounterRecord['status'];
  readonly limit: number;
  readonly offset: number;
}

export interface EncounterPage {
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly items: readonly OutpatientEncounterRecord[];
}

/** An order as placed, with where it stands now. */
export type OrderView = CpoeOrderRecord & { readonly fulfilment: Fulfilment };

export interface EncounterDetail {
  readonly encounter: OutpatientEncounterRecord;
  readonly soapNotes: readonly SoapNoteRecord[];
  readonly orders: readonly OrderView[];
}

/** Newest check-in first; the encounter id breaks ties so paging is stable. */
function byCheckInDescending(a: OutpatientEncounterRecord, b: OutpatientEncounterRecord): number {
  if (a.checkedInAt !== b.checkedInAt) return a.checkedInAt < b.checkedInAt ? 1 : -1;
  return a.encounterId < b.encounterId ? -1 : a.encounterId > b.encounterId ? 1 : 0;
}

export function listEncounters(context: OutpatientContext, query: EncounterQuery): EncounterPage {
  const matching = Object.values(context.encounters)
    .filter((encounter) => query.status === undefined || encounter.status === query.status)
    .sort(byCheckInDescending);

  return {
    total: matching.length,
    limit: query.limit,
    offset: query.offset,
    items: matching.slice(query.offset, query.offset + query.limit),
  };
}

/**
 * `viewerId` is the authenticated actor. A finalized note is part of the
 * legal record and is shown to anyone allowed to read; a DRAFT is not yet
 * authoritative and is shown only to its author. The comparison is
 * `authorStaffId === viewerId` (the staff id a note carries is the same
 * identifier the identity provider knows the author by); if the two ever
 * differ, drafts are hidden from everyone -- the safe way to be wrong.
 */
export function getEncounterDetail(
  context: OutpatientContext,
  id: string,
  viewerId: string,
  departments: Departments,
): EncounterDetail | undefined {
  const encounter = context.encounters[id];
  if (!encounter) return undefined;

  return {
    encounter,
    soapNotes: Object.values(context.soapNotes)
      .filter((note) => note.encounterId === id)
      .filter((note) => note.status === 'finalized' || note.authorStaffId === viewerId)
      .sort((a, b) => (a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : 0)),
    orders: Object.values(context.cpoeOrders)
      .filter((order) => order.encounterId === id)
      .sort((a, b) => (a.placedAt < b.placedAt ? -1 : a.placedAt > b.placedAt ? 1 : 0))
      .map((order) => ({ ...order, fulfilment: fulfilmentOf(order, departments) })),
  };
}
