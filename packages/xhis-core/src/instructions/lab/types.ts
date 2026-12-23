import type { EncounterId, IsoTimestamp, LabOrderId } from './ids.js';

/**
 * A test code is kept as a plain string, not a controlled vocabulary
 * (LOINC or similar) — inventing a real code system before there's a
 * real requirement to validate against one would be guessing, the same
 * reasoning `EXAMPLE_patientApprovalPolicy` documents for role names.
 */
export interface LabOrderRecord {
  readonly orderId: LabOrderId;
  readonly encounterId: EncounterId;
  readonly testCode: string;
  readonly status: 'ordered' | 'resulted' | 'cancelled';
  readonly orderedAt: IsoTimestamp;
  /** The *current* result — after an amendment, the amended text. */
  readonly result?: string;
  /** When the result was originally produced; an amendment never changes it. */
  readonly resultedAt?: IsoTimestamp;
  /**
   * One entry per `AmendLabResult`, oldest first, each preserving the
   * result text it replaced. Absent until the first amendment. A
   * clinical record is never silently overwritten: every value a
   * clinician could have acted on stays recoverable.
   */
  readonly amendments?: readonly LabResultAmendmentRecord[];
  readonly cancelledAt?: IsoTimestamp;
}

export interface LabResultAmendmentRecord {
  /** The result text this amendment replaced. */
  readonly previousResult: string;
  readonly amendedAt: IsoTimestamp;
}

/** Plain, JSON-serializable state — see `PatientContext`'s doc comment
 * for why that matters. */
export interface LabContext {
  readonly orders: Readonly<Record<string, LabOrderRecord>>;
}

/**
 * Four instructions. Specimen collection/receipt tracking and
 * panel/reflex ordering are real parts of a lab order's lifecycle in a
 * real LIS and remain deliberately out of scope here, same restraint
 * docs/ARCHITECTURE.md applies elsewhere. `AmendLabResult` is not: a
 * laboratory re-issuing a corrected result is routine, and a system that
 * can only accept the first result for an order would have to either
 * reject the correction or overwrite history. `CancelLabOrder` exists
 * specifically because `src/integration/patientToLab.ts` needs a real
 * instruction to react with — see that module for why.
 */
export type LabInstruction =
  | {
      readonly kind: 'OrderLabTest';
      readonly orderId: LabOrderId;
      readonly encounterId: EncounterId;
      readonly testCode: string;
      readonly orderedAt: IsoTimestamp;
    }
  | {
      readonly kind: 'ReportLabResult';
      readonly orderId: LabOrderId;
      readonly result: string;
      readonly resultedAt: IsoTimestamp;
    }
  | {
      /**
       * Replaces an already-reported result with a corrected one, keeping
       * the replaced text in `amendments`. Only valid on a `resulted`
       * order: amending a pending order would be inventing a first
       * result under the name of a correction.
       */
      readonly kind: 'AmendLabResult';
      readonly orderId: LabOrderId;
      readonly result: string;
      readonly amendedAt: IsoTimestamp;
    }
  | {
      readonly kind: 'CancelLabOrder';
      readonly orderId: LabOrderId;
      readonly cancelledAt: IsoTimestamp;
    };

export type LabEffect =
  | {
      readonly kind: 'LabTestOrdered';
      readonly orderId: LabOrderId;
      readonly encounterId: EncounterId;
      readonly testCode: string;
      readonly orderedAt: IsoTimestamp;
    }
  | {
      readonly kind: 'LabResultReported';
      readonly orderId: LabOrderId;
      readonly encounterId: EncounterId;
      readonly result: string;
      readonly resultedAt: IsoTimestamp;
    }
  | {
      readonly kind: 'LabResultAmended';
      readonly orderId: LabOrderId;
      readonly encounterId: EncounterId;
      readonly result: string;
      readonly previousResult: string;
      readonly amendedAt: IsoTimestamp;
    }
  | {
      readonly kind: 'LabOrderCancelled';
      readonly orderId: LabOrderId;
      readonly encounterId: EncounterId;
      readonly cancelledAt: IsoTimestamp;
    };

export type LabError =
  | { readonly kind: 'LabOrderAlreadyExists'; readonly orderId: LabOrderId }
  | { readonly kind: 'LabOrderNotFound'; readonly orderId: LabOrderId }
  | { readonly kind: 'LabOrderNotPending'; readonly orderId: LabOrderId }
  /** `AmendLabResult` on an order with no result to amend (still
   * `ordered`, or `cancelled`). */
  | { readonly kind: 'LabOrderNotResulted'; readonly orderId: LabOrderId }
  /** `AmendLabResult` whose text equals the current result. Never a real
   * correction, and exactly what a redelivered amendment looks like once
   * the first delivery has committed. */
  | { readonly kind: 'LabResultUnchanged'; readonly orderId: LabOrderId };
