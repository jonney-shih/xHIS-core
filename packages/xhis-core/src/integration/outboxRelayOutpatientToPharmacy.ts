import { readCommits } from '../core/io/commitLog.js';
import type { AsyncOutboxCursor, OutboxCursor } from '../core/io/outboxCursor.js';
import { relayEffects } from '../core/io/relay.js';
import type { SourceCommit } from '../core/io/relay.js';
import type { OutpatientContext, OutpatientEffect } from '../instructions/outpatient/types.js';
import type { PharmacyContext, PharmacyEffect } from '../instructions/pharmacy/types.js';
import type {
  OutpatientPharmacyReactionOutcome,
  PharmacyEngineLike,
  ReactToOutpatientEffectsForPharmacyResult,
} from './outpatientToPharmacy.js';
import { reactToOutpatientEffectsForPharmacy } from './outpatientToPharmacy.js';

export type OutpatientPharmacyReactor = (
  pharmacyEngine: PharmacyEngineLike,
  pharmacyContext: PharmacyContext,
  outpatientEffects: readonly OutpatientEffect[],
) => ReactToOutpatientEffectsForPharmacyResult;

/** Mirrors `outboxRelayOutpatientToLab.ts`'s `LabCommitter` — the first
 * `*Committer` shape for `pharmacy`, since no existing relay touches it
 * (see `outpatientToPharmacy.ts`'s own doc comment). */
export interface PharmacyCommitter {
  commit(context: PharmacyContext, effects: readonly PharmacyEffect[]): void | Promise<void>;
  readLatest(): PharmacyContext | undefined | Promise<PharmacyContext | undefined>;
}

export interface RelayOutpatientEffectsToPharmacyResult {
  readonly context: PharmacyContext;
  readonly outcomes: readonly OutpatientPharmacyReactionOutcome[];
  readonly processedThroughIndex: number;
}

/**
 * The CPOE-to-pharmacy counterpart to `outboxRelayOutpatientToLab.ts`,
 * mirroring it exactly.
 */
export async function relayOutpatientEffectsToPharmacy(
  outpatientCommitsFile: string,
  cursor: OutboxCursor,
  pharmacyCommitter: PharmacyCommitter,
  pharmacyEngine: PharmacyEngineLike,
  pharmacyContext: PharmacyContext,
  react: OutpatientPharmacyReactor = reactToOutpatientEffectsForPharmacy,
): Promise<RelayOutpatientEffectsToPharmacyResult> {
  return relayOutpatientEffectsToPharmacyFrom(
    (fromIndex) => readCommits<OutpatientContext, OutpatientEffect>(outpatientCommitsFile).slice(fromIndex),
    cursor,
    pharmacyCommitter,
    pharmacyEngine,
    pharmacyContext,
    react,
  );
}

/**
 * The same delivery over any source of committed outpatient effects and any
 * cursor, each of which may be asynchronous -- a database, not a file. This
 * is what a server that keeps its commits in a database runs; the file
 * variant above is this one over a local log. Same guarantees as the lab's:
 * a failed pharmacy commit leaves the cursor where it was, and delivering a
 * prescription twice is reported as `already-prescribed`, not committed
 * twice.
 */
export async function relayOutpatientEffectsToPharmacyFrom(
  readNewCommits: (
    fromIndex: number,
  ) =>
    | readonly SourceCommit<OutpatientContext, OutpatientEffect>[]
    | Promise<readonly SourceCommit<OutpatientContext, OutpatientEffect>[]>,
  cursor: AsyncOutboxCursor,
  pharmacyCommitter: PharmacyCommitter,
  pharmacyEngine: PharmacyEngineLike,
  pharmacyContext: PharmacyContext,
  react: OutpatientPharmacyReactor = reactToOutpatientEffectsForPharmacy,
): Promise<RelayOutpatientEffectsToPharmacyResult> {
  return relayEffects<OutpatientContext, OutpatientEffect, PharmacyContext, OutpatientPharmacyReactionOutcome, PharmacyEffect>(
    readNewCommits,
    cursor,
    pharmacyCommitter,
    pharmacyContext,
    (context, effects) => react(pharmacyEngine, context, effects),
  );
}
