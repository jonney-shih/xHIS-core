import {
  labEngine,
  relayOutpatientEffectsToLabFrom,
  type LabContext,
  type LabEffect,
  type OutpatientEffect,
} from '@xhis/core/clinical';

/** What the lab holds when nothing has been delivered to it yet. */
export const EMPTY_LAB_CONTEXT: LabContext = { orders: {} };

/** One failed delivery: the lab refused the order. It is not retried (the
 * relay moves past it), so it must be seen. */
export interface LabRelayFailure {
  readonly orderId: string;
  readonly reason: string;
}

/** What one pass did. */
export interface LabRelayPass {
  /** Committed outpatient batches examined (most are not lab orders). */
  readonly entries: number;
  /** Lab orders that reached the lab in this pass. */
  readonly ordered: number;
  readonly failures: readonly LabRelayFailure[];
}

/** Where a pass reads from and writes to. */
export interface LabRelaySource {
  /** Effects of the outpatient commits after the first `fromIndex`. May
   * return fewer than exist (a bounded batch): the pass asks again. */
  readonly readEffectsAfter: (
    fromIndex: number,
  ) => readonly { readonly effects: readonly OutpatientEffect[] }[] | Promise<readonly { readonly effects: readonly OutpatientEffect[] }[]>;
  /** How many entries `readEffectsAfter` returns at most; a full batch
   * means there may be more. `Infinity` when it always returns everything. */
  readonly batchSize: number;
  readonly cursor: {
    read(): number | Promise<number>;
    advance(processedThroughIndex: number): void | Promise<void>;
  };
  readonly labShell: {
    readLatest(): LabContext | undefined | Promise<LabContext | undefined>;
    commit(context: LabContext, effects: readonly LabEffect[]): void | Promise<void>;
  };
}

/** A pass never runs longer than this many batches, so a huge backlog is
 * worked off over several ticks and cannot hold one tick forever. */
export const MAX_BATCHES_PER_PASS = 20;

/**
 * One idempotent pass of the outpatient-to-lab delivery: every committed
 * CPOE lab order the lab has not been told about becomes a lab order.
 * Safe to run from several server instances at once and to repeat after a
 * crash: the lab refuses a second order with the same id (reported as
 * already ordered, not as a failure) and the cursor never moves backwards.
 * A lost race on the lab's own version throws; the next pass retries.
 */
export async function runLabRelayPass(
  source: LabRelaySource,
  /** How an outpatient effect becomes a lab order. Only a test replaces it. */
  react?: Parameters<typeof relayOutpatientEffectsToLabFrom>[5],
): Promise<LabRelayPass> {
  let entries = 0;
  let ordered = 0;
  const failures: LabRelayFailure[] = [];

  for (let batch = 0; batch < MAX_BATCHES_PER_PASS; batch += 1) {
    let batchEntries = 0;
    const result = await relayOutpatientEffectsToLabFrom(
      async (fromIndex) => {
        const commits = await source.readEffectsAfter(fromIndex);
        batchEntries = commits.length;
        return commits;
      },
      source.cursor,
      source.labShell,
      labEngine,
      EMPTY_LAB_CONTEXT,
      react,
    );

    entries += batchEntries;
    for (const outcome of result.outcomes) {
      if (outcome.kind === 'ordered') ordered += 1;
      if (outcome.kind === 'reaction-failed') {
        failures.push({ orderId: outcome.orderId, reason: outcome.error.kind });
      }
    }
    if (batchEntries < source.batchSize) break;
  }

  return { entries, ordered, failures };
}
