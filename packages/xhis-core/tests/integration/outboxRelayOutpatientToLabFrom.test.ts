import { describe, expect, it } from 'vitest';
import type { AsyncOutboxCursor } from '../../src/core/io/outboxCursor.js';
import type { SourceCommit } from '../../src/core/io/relay.js';
import { labEngine } from '../../src/instructions/lab/engine.js';
import type { LabContext, LabEffect } from '../../src/instructions/lab/types.js';
import { cpoeOrderId, encounterId, isoTimestamp } from '../../src/instructions/outpatient/ids.js';
import type { OutpatientContext, OutpatientEffect } from '../../src/instructions/outpatient/types.js';
import { relayOutpatientEffectsToLabFrom } from '../../src/integration/outboxRelayOutpatientToLab.js';

function labOrderPlaced(id: string, testCode = 'CBC'): SourceCommit<OutpatientContext, OutpatientEffect> {
  return {
    effects: [
      {
        kind: 'CpoeOrderPlaced',
        orderId: cpoeOrderId(id),
        encounterId: encounterId('encounter-1'),
        detail: { orderType: 'lab', testCode },
        placedAt: isoTimestamp('2026-10-18T09:15:00.000Z'),
      } as OutpatientEffect,
    ],
  };
}

/** Everything awaits a tick, as a database would. */
function asyncCursor(start = 0) {
  let value = start;
  const advances: number[] = [];
  const cursor: AsyncOutboxCursor = {
    read: async () => {
      await Promise.resolve();
      return value;
    },
    advance: async (n) => {
      await Promise.resolve();
      advances.push(n);
      value = n;
    },
  };
  return { cursor, advances, value: () => value };
}

function memoryLab() {
  let latest: LabContext | undefined;
  const commits: (readonly LabEffect[])[] = [];
  return {
    committer: {
      readLatest: async () => latest,
      commit: async (context: LabContext, effects: readonly LabEffect[]) => {
        latest = context;
        commits.push(effects);
      },
    },
    commits,
    latest: () => latest,
  };
}

describe('relayOutpatientEffectsToLabFrom', () => {
  it('reads through an async reader and cursor, commits the lab order, then advances the cursor', async () => {
    const log = [labOrderPlaced('order-1'), labOrderPlaced('order-2', 'CRP')];
    const reads: number[] = [];
    const { cursor, advances } = asyncCursor();
    const lab = memoryLab();

    const result = await relayOutpatientEffectsToLabFrom(
      async (from) => {
        reads.push(from);
        return log.slice(from);
      },
      cursor,
      lab.committer,
      labEngine,
      { orders: {} },
    );

    expect(reads).toEqual([0]);
    expect(result.outcomes.map((o) => o.kind)).toEqual(['ordered', 'ordered']);
    expect(Object.keys(lab.latest()!.orders).sort()).toEqual(['order-1', 'order-2']);
    expect(advances).toEqual([1, 2]);
    expect(result.processedThroughIndex).toBe(2);
  });

  it('is idempotent when the same commits are delivered again', async () => {
    const log = [labOrderPlaced('order-1')];
    const lab = memoryLab();

    await relayOutpatientEffectsToLabFrom(async (f) => log.slice(f), asyncCursor().cursor, lab.committer, labEngine, { orders: {} });
    const again = await relayOutpatientEffectsToLabFrom(async (f) => log.slice(f), asyncCursor().cursor, lab.committer, labEngine, {
      orders: {},
    });

    expect(again.outcomes.map((o) => o.kind)).toEqual(['already-ordered']);
    expect(lab.commits).toHaveLength(1);
    expect(Object.keys(lab.latest()!.orders)).toEqual(['order-1']);
  });

  it('resumes from where the cursor left off and does not re-read earlier commits', async () => {
    const log = [labOrderPlaced('order-1'), labOrderPlaced('order-2')];
    const { cursor, advances } = asyncCursor(1);
    const reads: number[] = [];

    const result = await relayOutpatientEffectsToLabFrom(
      async (from) => {
        reads.push(from);
        return log.slice(from);
      },
      cursor,
      memoryLab().committer,
      labEngine,
      { orders: {} },
    );

    expect(reads).toEqual([1]);
    expect(result.outcomes).toHaveLength(1);
    expect(advances).toEqual([2]);
  });

  it('leaves the cursor where it was when the lab commit fails, so the entry is redelivered', async () => {
    const log = [labOrderPlaced('order-1')];
    const { cursor, advances, value } = asyncCursor();

    await expect(
      relayOutpatientEffectsToLabFrom(
        async (f) => log.slice(f),
        cursor,
        {
          readLatest: async () => undefined,
          commit: async () => {
            throw new Error('version conflict');
          },
        },
        labEngine,
        { orders: {} },
      ),
    ).rejects.toThrow('version conflict');

    expect(advances).toEqual([]);
    expect(value()).toBe(0);
  });

  it('aborts with the reader error and touches nothing when the source cannot be read', async () => {
    const { cursor, advances } = asyncCursor();
    const lab = memoryLab();

    await expect(
      relayOutpatientEffectsToLabFrom(
        async () => {
          throw new Error('source unavailable');
        },
        cursor,
        lab.committer,
        labEngine,
        { orders: {} },
      ),
    ).rejects.toThrow('source unavailable');

    expect(advances).toEqual([]);
    expect(lab.commits).toEqual([]);
  });
});
