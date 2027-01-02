import { describe, expect, it } from 'vitest';
import type { LabContext, LabEffect, OutpatientEffect } from '@xhis/core/clinical';
import { EMPTY_LAB_CONTEXT, MAX_BATCHES_PER_PASS, runLabRelayPass, type LabRelaySource } from '../src/labRelay.js';

const placed = (orderId: string, orderType: 'lab' | 'imaging' = 'lab'): OutpatientEffect =>
  ({
    kind: 'CpoeOrderPlaced',
    orderId,
    encounterId: 'e1',
    detail: orderType === 'lab' ? { orderType: 'lab', testCode: 'CBC' } : { orderType: 'imaging', modality: 'CT' },
    placedAt: '2026-07-20T08:50:00.000Z',
  }) as unknown as OutpatientEffect;

/** A source over an in-memory log, returning at most `batchSize` entries per read. */
function source(log: OutpatientEffect[][], batchSize = Number.POSITIVE_INFINITY) {
  let position = 0;
  let lab: LabContext | undefined;
  const reads: number[] = [];
  const labCommits: (readonly LabEffect[])[] = [];
  const s: LabRelaySource = {
    readEffectsAfter: (from) => {
      reads.push(from);
      return log.slice(from, from + batchSize).map((effects) => ({ effects }));
    },
    batchSize,
    cursor: {
      read: () => position,
      advance: (n) => {
        position = Math.max(position, n);
      },
    },
    labShell: {
      readLatest: () => lab,
      commit: (context, effects) => {
        lab = context;
        labCommits.push(effects);
      },
    },
  };
  return { s, reads, labCommits, position: () => position, lab: () => lab };
}

describe('runLabRelayPass', () => {
  it('delivers lab orders, skips everything else, and moves the cursor past every entry', async () => {
    const t = source([[placed('a')], [placed('b', 'imaging')], [placed('c')]]);
    const pass = await runLabRelayPass(t.s);

    expect(pass).toEqual({ entries: 3, ordered: 2, failures: [], caughtUp: true });
    expect(Object.keys(t.lab()!.orders).sort()).toEqual(['a', 'c']);
    expect(t.position()).toBe(3);
  });

  it('a second pass over the same log does nothing', async () => {
    const t = source([[placed('a')]]);
    await runLabRelayPass(t.s);
    const again = await runLabRelayPass(t.s);

    expect(again).toEqual({ entries: 0, ordered: 0, failures: [], caughtUp: true });
    expect(t.labCommits).toHaveLength(1);
  });

  it('redelivery after a lost cursor is harmless: the lab refuses the duplicate and it is not a failure', async () => {
    const t = source([[placed('a')]]);
    await runLabRelayPass(t.s);
    // As after a crash between the lab commit and the cursor advance.
    const replay = source([[placed('a')]]);
    await replay.s.labShell.commit(t.lab()!, []);
    const pass = await runLabRelayPass(replay.s);

    expect(pass).toEqual({ entries: 1, ordered: 0, failures: [], caughtUp: true });
  });

  it('keeps reading while a batch comes back full, and stops at the first short one', async () => {
    const log = Array.from({ length: 5 }, (_, i) => [placed(`o${i}`)]);
    const t = source(log, 2);
    const pass = await runLabRelayPass(t.s);

    expect(pass).toMatchObject({ entries: 5, ordered: 5 });
    expect(t.reads).toEqual([0, 2, 4]);
  });

  it('a backlog is capped per pass and finished on the next', async () => {
    const log = Array.from({ length: MAX_BATCHES_PER_PASS + 3 }, (_, i) => [placed(`o${i}`)]);
    const t = source(log, 1);

    const first = await runLabRelayPass(t.s);
    expect(first.entries).toBe(MAX_BATCHES_PER_PASS);
    // It stopped at its limit with more left: the health check must not read this as caught up.
    expect(first.caughtUp).toBe(false);
    const second = await runLabRelayPass(t.s);
    expect(second.entries).toBe(3);
    expect(second.caughtUp).toBe(true);
    expect(Object.keys(t.lab()!.orders)).toHaveLength(MAX_BATCHES_PER_PASS + 3);
  });

  it('reports an order the lab refuses, by id and reason, and still moves past it', async () => {
    const t = source([[placed('a')], [placed('b')]]);
    const pass = await runLabRelayPass(t.s, (_engine, context, effects) => {
      const first = effects[0] as { orderId: string };
      // Branded ids have no runtime effect, so the outcomes are cast.
      const outcomes =
        first.orderId === 'a'
          ? [{ kind: 'reaction-failed', orderId: 'a', error: { kind: 'LabOrderNotFound', orderId: 'a' } }]
          : [{ kind: 'ordered', orderId: first.orderId, encounterId: 'e1' }];
      return { context, effects: [], outcomes } as unknown as ReturnType<NonNullable<Parameters<typeof runLabRelayPass>[1]>>;
    });

    expect(pass).toEqual({ entries: 2, ordered: 1, failures: [{ orderId: 'a', reason: 'LabOrderNotFound' }], caughtUp: true });
    // A delivery guarantee, not a success guarantee: one refused order must not block the ones after it.
    expect(t.position()).toBe(2);
  });

  it('an unreadable source or a failing lab commit throws and leaves the cursor where it was', async () => {
    const t = source([[placed('a')]]);
    await expect(
      runLabRelayPass({ ...t.s, readEffectsAfter: () => Promise.reject(new Error('db down')) }),
    ).rejects.toThrow('db down');
    await expect(
      runLabRelayPass({
        ...t.s,
        labShell: {
          readLatest: () => EMPTY_LAB_CONTEXT,
          commit: () => {
            throw new Error('version conflict');
          },
        },
      }),
    ).rejects.toThrow('version conflict');
    expect(t.position()).toBe(0);
  });
});
