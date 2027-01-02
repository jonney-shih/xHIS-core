import { readCommits } from '../core/io/commitLog.js';
import type { AsyncOutboxCursor, OutboxCursor } from '../core/io/outboxCursor.js';
import { relayEffects } from '../core/io/relay.js';
import type { SourceCommit } from '../core/io/relay.js';
import type { ImagingContext, ImagingEffect } from '../instructions/imaging/types.js';
import type { OutpatientContext, OutpatientEffect } from '../instructions/outpatient/types.js';
import type {
  ImagingEngineLike,
  OutpatientImagingReactionOutcome,
  ReactToOutpatientEffectsForImagingResult,
} from './outpatientToImaging.js';
import { reactToOutpatientEffectsForImaging } from './outpatientToImaging.js';

export type OutpatientImagingReactor = (
  imagingEngine: ImagingEngineLike,
  imagingContext: ImagingContext,
  outpatientEffects: readonly OutpatientEffect[],
) => ReactToOutpatientEffectsForImagingResult;

/** Mirrors `outboxRelayImaging.ts`'s `ImagingCommitter` — see
 * `outboxRelayOutpatientToLab.ts`'s own `LabCommitter` doc comment for
 * why a second, independent relay writing into the same target domain
 * needs no coordination with the existing patient-discharge one. */
export interface ImagingCommitter {
  commit(context: ImagingContext, effects: readonly ImagingEffect[]): void | Promise<void>;
  readLatest(): ImagingContext | undefined | Promise<ImagingContext | undefined>;
}

export interface RelayOutpatientEffectsToImagingResult {
  readonly context: ImagingContext;
  readonly outcomes: readonly OutpatientImagingReactionOutcome[];
  readonly processedThroughIndex: number;
}

/**
 * The CPOE-to-imaging counterpart to `outboxRelayOutpatientToLab.ts`,
 * mirroring it exactly.
 */
export async function relayOutpatientEffectsToImaging(
  outpatientCommitsFile: string,
  cursor: OutboxCursor,
  imagingCommitter: ImagingCommitter,
  imagingEngine: ImagingEngineLike,
  imagingContext: ImagingContext,
  react: OutpatientImagingReactor = reactToOutpatientEffectsForImaging,
): Promise<RelayOutpatientEffectsToImagingResult> {
  return relayOutpatientEffectsToImagingFrom(
    (fromIndex) => readCommits<OutpatientContext, OutpatientEffect>(outpatientCommitsFile).slice(fromIndex),
    cursor,
    imagingCommitter,
    imagingEngine,
    imagingContext,
    react,
  );
}

/**
 * The same delivery over any source of committed outpatient effects and any
 * cursor, each of which may be asynchronous -- a database, not a file. This
 * is what a server that keeps its commits in a database runs; the file
 * variant above is this one over a local log. Same guarantees as the lab's:
 * a failed imaging commit leaves the cursor where it was, and delivering an
 * order twice is reported as `already-ordered`, not committed twice.
 */
export async function relayOutpatientEffectsToImagingFrom(
  readNewCommits: (
    fromIndex: number,
  ) =>
    | readonly SourceCommit<OutpatientContext, OutpatientEffect>[]
    | Promise<readonly SourceCommit<OutpatientContext, OutpatientEffect>[]>,
  cursor: AsyncOutboxCursor,
  imagingCommitter: ImagingCommitter,
  imagingEngine: ImagingEngineLike,
  imagingContext: ImagingContext,
  react: OutpatientImagingReactor = reactToOutpatientEffectsForImaging,
): Promise<RelayOutpatientEffectsToImagingResult> {
  return relayEffects<OutpatientContext, OutpatientEffect, ImagingContext, OutpatientImagingReactionOutcome, ImagingEffect>(
    readNewCommits,
    cursor,
    imagingCommitter,
    imagingContext,
    (context, effects) => react(imagingEngine, context, effects),
  );
}
