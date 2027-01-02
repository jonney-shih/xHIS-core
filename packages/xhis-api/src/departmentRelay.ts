import {
  imagingEngine,
  labEngine,
  pharmacyEngine,
  relayOutpatientEffectsToImagingFrom,
  relayOutpatientEffectsToLabFrom,
  relayOutpatientEffectsToPharmacyFrom,
  type ImagingContext,
  type ImagingEffect,
  type LabContext,
  type LabEffect,
  type OutpatientEffect,
  type PharmacyContext,
  type PharmacyEffect,
} from '@xhis/core/clinical';

/** What each department holds when nothing has been delivered to it yet. */
export const EMPTY_LAB_CONTEXT: LabContext = { orders: {} };
export const EMPTY_IMAGING_CONTEXT: ImagingContext = { studies: {} };
export const EMPTY_PHARMACY_CONTEXT: PharmacyContext = { prescriptions: {} };

/** One failed delivery: the department refused the order. It is not retried
 * (the relay moves past it), so it must be seen. */
export interface RelayFailure {
  readonly orderId: string;
  readonly reason: string;
}

/** What one pass did. */
export interface RelayPass {
  /** Committed outpatient batches examined (most are not orders for this department). */
  readonly entries: number;
  /** Orders that reached the department in this pass. */
  readonly ordered: number;
  readonly failures: readonly RelayFailure[];
  /** False when the pass stopped at `MAX_BATCHES_PER_PASS` with more commits
   * still to read (a backlog after downtime); the next pass carries on. */
  readonly caughtUp: boolean;
}

type SourceCommits = readonly { readonly effects: readonly OutpatientEffect[] }[];

/** Where a pass reads from and writes to. */
export interface RelaySource<TContext, TEffect> {
  /** Effects of the outpatient commits after the first `fromIndex`. May
   * return fewer than exist (a bounded batch): the pass asks again. */
  readonly readEffectsAfter: (fromIndex: number) => SourceCommits | Promise<SourceCommits>;
  /** How many entries `readEffectsAfter` returns at most; a full batch
   * means there may be more. `Infinity` when it always returns everything. */
  readonly batchSize: number;
  readonly cursor: {
    read(): number | Promise<number>;
    advance(processedThroughIndex: number): void | Promise<void>;
  };
  /** The department's own state stream. */
  readonly shell: {
    readLatest(): TContext | undefined | Promise<TContext | undefined>;
    commit(context: TContext, effects: readonly TEffect[]): void | Promise<void>;
  };
}

/** A pass never runs longer than this many batches, so a huge backlog is
 * worked off over several ticks and cannot hold one tick forever. */
export const MAX_BATCHES_PER_PASS = 20;

/** What one relayed order came to, in terms every department shares. */
interface OrderOutcome {
  readonly delivered: boolean;
  readonly failure?: RelayFailure;
}

type Cursor = RelaySource<unknown, unknown>['cursor'];

/**
 * The idempotent pass every department's delivery shares: relay batch after
 * batch until a short batch says the source is drained. Safe to run from
 * several server instances at once and to repeat after a crash: the
 * department refuses a second order with the same id (reported as already
 * delivered, not as a failure) and the cursor never moves backwards. A lost
 * race on the department's own version throws; the next pass retries.
 */
async function runPass<TContext, TEffect>(
  source: RelaySource<TContext, TEffect>,
  deliver: (
    readNew: (fromIndex: number) => Promise<SourceCommits>,
    cursor: Cursor,
    shell: RelaySource<TContext, TEffect>['shell'],
  ) => Promise<readonly OrderOutcome[]>,
): Promise<RelayPass> {
  let entries = 0;
  let ordered = 0;
  const failures: RelayFailure[] = [];
  let caughtUp = false;

  for (let batch = 0; batch < MAX_BATCHES_PER_PASS; batch += 1) {
    let batchEntries = 0;
    const outcomes = await deliver(
      async (fromIndex) => {
        const commits = await source.readEffectsAfter(fromIndex);
        batchEntries = commits.length;
        return commits;
      },
      source.cursor,
      source.shell,
    );

    entries += batchEntries;
    for (const outcome of outcomes) {
      if (outcome.delivered) ordered += 1;
      if (outcome.failure !== undefined) failures.push(outcome.failure);
    }
    if (batchEntries < source.batchSize) {
      caughtUp = true;
      break;
    }
  }

  return { entries, ordered, failures, caughtUp };
}

/** The outpatient-to-lab delivery: every committed CPOE lab order becomes a lab order. */
export function runLabRelayPass(
  source: RelaySource<LabContext, LabEffect>,
  /** How an outpatient effect becomes a lab order. Only a test replaces it. */
  react?: Parameters<typeof relayOutpatientEffectsToLabFrom>[5],
): Promise<RelayPass> {
  return runPass(source, async (readNew, cursor, shell) => {
    const result = await relayOutpatientEffectsToLabFrom(readNew, cursor, shell, labEngine, EMPTY_LAB_CONTEXT, react);
    return result.outcomes.map((outcome) => ({
      delivered: outcome.kind === 'ordered',
      ...(outcome.kind === 'reaction-failed' && { failure: { orderId: outcome.orderId, reason: outcome.error.kind } }),
    }));
  });
}

/** The outpatient-to-imaging delivery: every committed CPOE imaging order becomes a study. */
export function runImagingRelayPass(
  source: RelaySource<ImagingContext, ImagingEffect>,
  react?: Parameters<typeof relayOutpatientEffectsToImagingFrom>[5],
): Promise<RelayPass> {
  return runPass(source, async (readNew, cursor, shell) => {
    const result = await relayOutpatientEffectsToImagingFrom(readNew, cursor, shell, imagingEngine, EMPTY_IMAGING_CONTEXT, react);
    return result.outcomes.map((outcome) => ({
      delivered: outcome.kind === 'ordered',
      ...(outcome.kind === 'reaction-failed' && { failure: { orderId: outcome.studyId, reason: outcome.error.kind } }),
    }));
  });
}

/** The outpatient-to-pharmacy delivery: every committed CPOE pharmacy order becomes a prescription. */
export function runPharmacyRelayPass(
  source: RelaySource<PharmacyContext, PharmacyEffect>,
  react?: Parameters<typeof relayOutpatientEffectsToPharmacyFrom>[5],
): Promise<RelayPass> {
  return runPass(source, async (readNew, cursor, shell) => {
    const result = await relayOutpatientEffectsToPharmacyFrom(readNew, cursor, shell, pharmacyEngine, EMPTY_PHARMACY_CONTEXT, react);
    return result.outcomes.map((outcome) => ({
      delivered: outcome.kind === 'prescribed',
      ...(outcome.kind === 'reaction-failed' && { failure: { orderId: outcome.prescriptionId, reason: outcome.error.kind } }),
    }));
  });
}
