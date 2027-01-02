import type { CommittedBatch } from './commitLog.js';
import type { AsyncOutboxCursor } from './outboxCursor.js';

export interface RelayResult<TTargetCtx, TOutcome> {
  readonly context: TTargetCtx;
  readonly outcomes: readonly TOutcome[];
  readonly processedThroughIndex: number;
}

export interface ReactionResult<TTargetCtx, TOutcome, TTargetEffect> {
  readonly context: TTargetCtx;
  readonly outcomes: readonly TOutcome[];
  readonly effects: readonly TTargetEffect[];
}

/**
 * The minimal shape a relay needs to durably persist whatever a `react`
 * call produces, *and* to re-derive that result against reality
 * immediately before each commit — a `createFileShell<TTargetCtx, ...>(...)`
 * or `createInMemoryShell<TTargetCtx, ...>()` already satisfies this
 * structurally, since both gained `readLatest()` when `act()`/`actHuman()`
 * were fixed for the identical underlying reason. `readLatest()` used to
 * not be required here at all — see
 * `docs/DETERMINISTIC_CORE_PATTERN.md`'s "Resolved: the outbox relay
 * re-validates against reality before each commit" for the gap that
 * left open and what closing it required.
 *
 * Both methods may return their plain value or a `Promise` of one,
 * the identical widening `agentic/shell/shell.ts`'s `ImperativeShell`
 * documents for the identical reason — a real client-server database
 * can only ever expose these asynchronously.
 */
export interface EffectCommitter<TTargetCtx, TTargetEffect> {
  commit(context: TTargetCtx, effects: readonly TTargetEffect[]): void | Promise<void>;
  readLatest(): TTargetCtx | undefined | Promise<TTargetCtx | undefined>;
}

/**
 * What the relay needs of a source commit: its effects. The source's full
 * context snapshot is carried by `CommittedBatch` but never read here, so
 * a reader backed by a database can leave it out instead of loading a
 * whole-state snapshot per commit. A `CommittedBatch` is assignable.
 */
export type SourceCommit<TSourceCtx, TSourceEffect> = Pick<CommittedBatch<TSourceCtx, TSourceEffect>, 'effects'>;

/**
 * The domain-agnostic outbox relay, extracted once a second real
 * choreography (`integration/outboxRelayLab.ts`, alongside the original
 * `integration/outboxRelay.ts` for bed) needed the exact same loop —
 * same "extract once two real consumers prove the shape, not before"
 * precedent as `core/temporal.ts`'s `IsoTimestamp`. The loop itself never
 * had any bed-specific (or lab-specific) shape in it; `BedSelectionStrategy`
 * only ever looked like part of the relay because bed's `react` closure
 * happened to need it — it's now just a value the caller closes over.
 *
 * `readNewCommits(fromIndex)` — not a file path — supplies whatever
 * commits exist from `fromIndex` onward, as absolute-indexed entries
 * (the first returned entry corresponds to global index `fromIndex`,
 * not 0). Originally this took `sourceCommitsFile: string` directly and
 * called `readCommits` itself; generalized once `core/io/segmentedCommitLog.ts`
 * needed a second, genuinely different way to answer "give me what's
 * new" — one that never has to read a source's *entire* history to do
 * it (see docs/DETERMINISTIC_CORE_PATTERN.md's "Resolved: log rotation
 * for remote care data volume"). `outboxRelay.ts`/`outboxRelayLab.ts`
 * wrap `readCommits(file).slice(fromIndex)` in a one-line closure to
 * preserve their exact prior behavior; nothing about the loop below
 * changed.
 *
 * Tracks a durable `cursor` remembering how far it's gotten, and for
 * every unprocessed entry: re-derives `react`'s result against
 * `targetCommitter.readLatest() ?? context` — the domain's actual
 * latest committed state, not the context threaded forward in memory
 * from the previous iteration — then durably commits whatever effects
 * that produced via `targetCommitter` *before* advancing the cursor
 * past that entry. A crash between those two writes means the entry
 * looks unprocessed on the next run and gets redelivered — never
 * silently skipped, which is why every `react` passed in here must
 * itself be safe to call twice for the same entry.
 *
 * The `readLatest()` re-check on every iteration is what closes the
 * gap `tests/integration/outboxRelayStaleCommitRace.test.ts` proved:
 * this relay used to trust `context` — threaded purely in memory
 * across however many entries one call processes — all the way through
 * to `commit()`, with nothing to notice if some *other* writer (a
 * direct instruction through `act()`/`actHuman()` into the same
 * target domain) had committed in between. Re-reading immediately
 * before each `react` call, the same "recompute against reality at the
 * moment that matters" move `act()`'s `reexecute` already makes, closes
 * it the same way, for the same single-process reason: no `await`
 * between `readLatest()` and `commit()`, so nothing else can interleave.
 *
 * The cursor advances once an entry has been *attempted*, regardless of
 * whether every reaction inside it succeeded — a delivery guarantee, not
 * a success guarantee, so one stuck entry can't block every later one.
 *
 * `async`, for the identical reason `act()` is — see that function's
 * own doc comment in `agentic/shell/act.ts`. Processes entries strictly
 * one at a time, `await`ing each `readLatest()`/`commit()` pair before
 * moving to the next, never concurrently — the same reasoning
 * `runScheduler`'s own doc comment gives for not running its own loop
 * concurrently either.
 */
export async function relayEffects<TSourceCtx, TSourceEffect, TTargetCtx, TOutcome, TTargetEffect>(
  readNewCommits: (
    fromIndex: number,
  ) => readonly SourceCommit<TSourceCtx, TSourceEffect>[] | Promise<readonly SourceCommit<TSourceCtx, TSourceEffect>[]>,
  cursor: AsyncOutboxCursor,
  targetCommitter: EffectCommitter<TTargetCtx, TTargetEffect>,
  targetContext: TTargetCtx,
  react: (
    context: TTargetCtx,
    sourceEffects: readonly TSourceEffect[],
  ) => ReactionResult<TTargetCtx, TOutcome, TTargetEffect>,
): Promise<RelayResult<TTargetCtx, TOutcome>> {
  const startIndex = await cursor.read();
  const newCommits = await readNewCommits(startIndex);

  let context = targetContext;
  const outcomes: TOutcome[] = [];
  let processedThroughIndex = startIndex;

  for (let offset = 0; offset < newCommits.length; offset += 1) {
    const commit = newCommits[offset]!;
    const latest = (await targetCommitter.readLatest()) ?? context;
    const result = react(latest, commit.effects);

    context = result.context;
    outcomes.push(...result.outcomes);

    if (result.effects.length > 0) {
      await targetCommitter.commit(result.context, result.effects);
    }

    processedThroughIndex = startIndex + offset + 1;
    await cursor.advance(processedThroughIndex);
  }

  return { context, outcomes, processedThroughIndex };
}
