import { describe, expect, it } from 'vitest';
import type { OutpatientEffect } from '@xhis/core/clinical';
import {
  EMPTY_IMAGING_CONTEXT,
  EMPTY_PHARMACY_CONTEXT,
  MAX_BATCHES_PER_PASS,
  runImagingRelayPass,
  runPharmacyRelayPass,
  type RelayPass,
  type RelaySource,
} from '../src/departmentRelay.js';

type Detail = Record<string, string>;
const LAB: Detail = { orderType: 'lab', testCode: 'CBC' };
const IMAGING: Detail = { orderType: 'imaging', modality: 'CT' };
const PHARMACY: Detail = { orderType: 'pharmacy', medicationCode: 'AMOX500' };

const placed = (orderId: string, detail: Detail): OutpatientEffect =>
  ({ kind: 'CpoeOrderPlaced', orderId, encounterId: 'e1', detail, placedAt: '2026-07-20T08:50:00.000Z' }) as unknown as OutpatientEffect;

/** A source over an in-memory log, returning at most `batchSize` entries per read. */
function makeSource<TContext, TEffect>(log: OutpatientEffect[][], batchSize = Number.POSITIVE_INFINITY) {
  let position = 0;
  let state: TContext | undefined;
  const commits: (readonly TEffect[])[] = [];
  const source: RelaySource<TContext, TEffect> = {
    readEffectsAfter: (from) => log.slice(from, from + batchSize).map((effects) => ({ effects })),
    batchSize,
    cursor: {
      read: () => position,
      advance: (n) => {
        position = Math.max(position, n);
      },
    },
    shell: {
      readLatest: () => state,
      commit: (context, effects) => {
        state = context;
        commits.push(effects);
      },
    },
  };
  return { source, commits, position: () => position, state: () => state };
}

interface Case {
  readonly name: string;
  readonly mine: Detail;
  readonly key: 'studies' | 'prescriptions';
  readonly failureKind: string;
  // Each case wires its own pass, so the test body is the same for both departments.
  readonly run: (log: OutpatientEffect[][], batchSize?: number, react?: unknown) => Promise<{ pass: RelayPass; t: ReturnType<typeof makeSource<any, any>> }>;
}

const cases: readonly Case[] = [
  {
    name: 'imaging',
    mine: IMAGING,
    key: 'studies',
    failureKind: 'StudyNotFound',
    run: async (log, batchSize, react) => {
      const t = makeSource<any, any>(log, batchSize);
      return { pass: await runImagingRelayPass(t.source, react as never), t };
    },
  },
  {
    name: 'pharmacy',
    mine: PHARMACY,
    key: 'prescriptions',
    failureKind: 'PrescriptionNotFound',
    run: async (log, batchSize, react) => {
      const t = makeSource<any, any>(log, batchSize);
      return { pass: await runPharmacyRelayPass(t.source, react as never), t };
    },
  },
];

describe.each(cases)('the $name relay pass', (c) => {
  it('delivers its orders, skips the other departments\' orders, and moves the cursor past every entry', async () => {
    const { pass, t } = await c.run([[placed('a', c.mine)], [placed('b', LAB)], [placed('c', c.mine)]]);

    expect(pass).toEqual({ entries: 3, ordered: 2, failures: [], caughtUp: true });
    expect(Object.keys((t.state() as Record<string, object>)[c.key]!).sort()).toEqual(['a', 'c']);
    expect(t.position()).toBe(3);
  });

  it('is idempotent: a second pass finds nothing, and replaying from the start commits nothing twice', async () => {
    const log = [[placed('a', c.mine)]];
    const first = makeSource<any, any>(log);
    const run = c.name === 'imaging' ? runImagingRelayPass : runPharmacyRelayPass;
    await run(first.source as never);
    expect(await run(first.source as never)).toEqual({ entries: 0, ordered: 0, failures: [], caughtUp: true });

    // Same department state, cursor lost: the department refuses the repeat, and that is not a failure.
    const replay = makeSource<any, any>(log);
    await replay.source.shell.commit(first.state(), []);
    const committedBefore = replay.commits.length;
    const pass = await run(replay.source as never);

    expect(pass).toEqual({ entries: 1, ordered: 0, failures: [], caughtUp: true });
    expect(replay.commits.length).toBe(committedBefore);
  });

  it('an order the department refuses is reported by id and reason, and the cursor still moves past it', async () => {
    const react = (_engine: unknown, context: unknown, effects: readonly { orderId: string }[]) => {
      const id = effects[0]!.orderId;
      // Branded ids have no runtime effect, so the outcomes are cast.
      const outcomes =
        id === 'a'
          ? [{ kind: 'reaction-failed', studyId: 'a', prescriptionId: 'a', error: { kind: c.failureKind } }]
          : [{ kind: c.name === 'imaging' ? 'ordered' : 'prescribed', studyId: id, prescriptionId: id, encounterId: 'e1' }];
      return { context, effects: [], outcomes };
    };
    const { pass, t } = await c.run([[placed('a', c.mine)], [placed('b', c.mine)]], undefined, react);

    expect(pass).toEqual({ entries: 2, ordered: 1, failures: [{ orderId: 'a', reason: c.failureKind }], caughtUp: true });
    expect(t.position()).toBe(2);
  });

  it('works a long backlog over several batches, but never more than one pass is allowed to', async () => {
    const log = Array.from({ length: MAX_BATCHES_PER_PASS + 3 }, (_, i) => [placed(`o${i}`, c.mine)]);
    const { pass, t } = await c.run(log, 1);

    expect(pass.entries).toBe(MAX_BATCHES_PER_PASS);
    expect(t.position()).toBe(MAX_BATCHES_PER_PASS);
  });

  it('an unreadable source or a failing commit throws and leaves the cursor where it was', async () => {
    const t = makeSource<any, any>([[placed('a', c.mine)]]);
    const run = c.name === 'imaging' ? runImagingRelayPass : runPharmacyRelayPass;
    await expect(run({ ...t.source, readEffectsAfter: () => Promise.reject(new Error('db down')) } as never)).rejects.toThrow('db down');
    await expect(
      run({
        ...t.source,
        shell: {
          readLatest: () => (c.name === 'imaging' ? EMPTY_IMAGING_CONTEXT : EMPTY_PHARMACY_CONTEXT),
          commit: () => {
            throw new Error('version conflict');
          },
        },
      } as never),
    ).rejects.toThrow('version conflict');
    expect(t.position()).toBe(0);
  });
});
