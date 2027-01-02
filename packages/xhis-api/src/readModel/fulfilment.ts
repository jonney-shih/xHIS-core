import type { CpoeOrderRecord, ImagingContext, LabContext, PharmacyContext } from '@xhis/core/clinical';

/**
 * What one department holds, as far as this request could tell. `ok: false`
 * means its state could not be read right now; an order's status is then
 * "unknown", never "awaiting": a guess either way could send a physician to
 * reorder something that was in fact delivered, or to wait for something
 * that was not.
 */
export type DepartmentView<TRecords> = ({ readonly ok: true } & TRecords) | { readonly ok: false };

export type LabView = DepartmentView<{ readonly orders: LabContext['orders'] }>;
export type ImagingView = DepartmentView<{ readonly studies: ImagingContext['studies'] }>;
export type PharmacyView = DepartmentView<{ readonly prescriptions: PharmacyContext['prescriptions'] }>;

/** Each department's state is read separately, so one being unreadable does not make the others unknown. */
export interface Departments {
  readonly lab: LabView;
  readonly imaging: ImagingView;
  readonly pharmacy: PharmacyView;
}

export type Department = 'lab' | 'imaging' | 'pharmacy';

/**
 * Where an order stands in the department that fills it.
 *
 * - `awaiting`: placed and saved, but the department has not received it yet.
 * - `received`: the department's record holds it; nothing has happened to it.
 * - `performed`: imaging only -- the study was done, no report yet.
 * - `completed`: the result was reported (lab, imaging) or the medication dispensed (pharmacy).
 * - `cancelled`: lab and imaging only; a prescription cannot be cancelled today.
 * - `unknown`: the department's state could not be read.
 *
 * `received` means the order is in that department's record in THIS system.
 * No department has a working screen yet, so it does not mean anyone there
 * has seen it; the client says so next to the list.
 */
export type Stage = 'awaiting' | 'received' | 'performed' | 'completed' | 'cancelled' | 'unknown';

export type Fulfilment =
  | { readonly tracked: false }
  | {
      readonly tracked: true;
      readonly department: Department;
      readonly stage: Stage;
      /** When the result was first reported, or the medication dispensed. Only for `completed`. */
      readonly completedAt?: string;
      /** True when the report was corrected after it was first reported. Lab and imaging, `completed` only. */
      readonly amended?: boolean;
    };

/**
 * Deliberately no result or report text: this answers "did the department
 * get it, is there an outcome", not "what does the outcome say". Showing
 * results is its own decision (who may see which patient's results is
 * undecided).
 */
export function fulfilmentOf(order: CpoeOrderRecord, departments: Departments): Fulfilment {
  // A department's record carries its CPOE order id (a lab order, a study and a prescription each reuse it).
  switch (order.detail.orderType) {
    case 'lab': {
      const { lab } = departments;
      if (!lab.ok) return { tracked: true, department: 'lab', stage: 'unknown' };
      const record = lab.orders[order.orderId];
      if (record === undefined) return { tracked: true, department: 'lab', stage: 'awaiting' };
      switch (record.status) {
        case 'ordered':
          return { tracked: true, department: 'lab', stage: 'received' };
        case 'cancelled':
          return { tracked: true, department: 'lab', stage: 'cancelled' };
        case 'resulted':
          return {
            tracked: true,
            department: 'lab',
            stage: 'completed',
            ...(record.resultedAt !== undefined && { completedAt: record.resultedAt }),
            amended: (record.amendments?.length ?? 0) > 0,
          };
      }
      return { tracked: true, department: 'lab', stage: 'unknown' };
    }
    case 'imaging': {
      const { imaging } = departments;
      if (!imaging.ok) return { tracked: true, department: 'imaging', stage: 'unknown' };
      const record = imaging.studies[order.orderId];
      if (record === undefined) return { tracked: true, department: 'imaging', stage: 'awaiting' };
      switch (record.status) {
        case 'ordered':
          return { tracked: true, department: 'imaging', stage: 'received' };
        case 'performed':
          return { tracked: true, department: 'imaging', stage: 'performed' };
        case 'cancelled':
          return { tracked: true, department: 'imaging', stage: 'cancelled' };
        case 'reported':
          return {
            tracked: true,
            department: 'imaging',
            stage: 'completed',
            ...(record.reportedAt !== undefined && { completedAt: record.reportedAt }),
            amended: (record.reportAmendments?.length ?? 0) > 0,
          };
      }
      return { tracked: true, department: 'imaging', stage: 'unknown' };
    }
    case 'pharmacy': {
      const { pharmacy } = departments;
      if (!pharmacy.ok) return { tracked: true, department: 'pharmacy', stage: 'unknown' };
      const record = pharmacy.prescriptions[order.orderId];
      if (record === undefined) return { tracked: true, department: 'pharmacy', stage: 'awaiting' };
      switch (record.status) {
        case 'prescribed':
          return { tracked: true, department: 'pharmacy', stage: 'received' };
        case 'dispensed':
          return {
            tracked: true,
            department: 'pharmacy',
            stage: 'completed',
            ...(record.dispensedAt !== undefined && { completedAt: record.dispensedAt }),
          };
      }
      return { tracked: true, department: 'pharmacy', stage: 'unknown' };
    }
  }
  return { tracked: false };
}
