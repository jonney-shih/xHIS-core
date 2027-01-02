import { describe, expect, it } from 'vitest';
import type { AsyncOutboxCursor } from '../../src/core/io/outboxCursor.js';
import type { SourceCommit } from '../../src/core/io/relay.js';
import { pharmacyEngine } from '../../src/instructions/pharmacy/engine.js';
import type { PharmacyContext, PharmacyEffect } from '../../src/instructions/pharmacy/types.js';
import { cpoeOrderId, encounterId, isoTimestamp } from '../../src/instructions/outpatient/ids.js';
import type { OutpatientContext, OutpatientEffect } from '../../src/instructions/outpatient/types.js';
import { relayOutpatientEffectsToPharmacyFrom } from '../../src/integration/outboxRelayOutpatientToPharmacy.js';

function orderPlaced(id: string, medicationCode = 'AMOX500'): SourceCommit<OutpatientContext, OutpatientEffect> {
  return {
    effects: [
      {
        kind: 'CpoeOrderPlaced',
        orderId: cpoeOrderId(id),
        encounterId: encounterId('encounter-1'),
        detail: { orderType: 'pharmacy', medicationCode },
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

function memoryDepartment() {
  let latest: PharmacyContext | undefined;
  const commits: (readonly PharmacyEffect[])[] = [];
  return {
    committer: {
      readLatest: async () => latest,
      commit: async (context: PharmacyContext, effects: readonly PharmacyEffect[]) => {
        latest = context;
        commits.push(effects);
      },
    },
    commits,
    latest: () => latest,
  };
}

describe('relayOutpatientEffectsToPharmacyFrom', () => {
  it('reads through an async reader and cursor, commits the prescription, then advances the cursor', async () => {
    const log = [orderPlaced('order-1'), orderPlaced('order-2', 'PARA500')];
    const reads: number[] = [];
    const { cursor, advances } = asyncCursor();
    const department = memoryDepartment();

    const result = await relayOutpatientEffectsToPharmacyFrom(
      async (from) => {
        reads.push(from);
        return log.slice(from);
      },
      cursor,
      department.committer,
      pharmacyEngine,
      { prescriptions: {} },
    );

    expect(reads).toEqual([0]);
    expect(result.outcomes.map((o) => o.kind)).toEqual(['prescribed', 'prescribed']);
    expect(Object.keys(department.latest()!.prescriptions).sort()).toEqual(['order-1', 'order-2']);
    expect(advances).toEqual([1, 2]);
    expect(result.processedThroughIndex).toBe(2);
  });

  it('is idempotent when the same commits are delivered again', async () => {
    const log = [orderPlaced('order-1')];
    const department = memoryDepartment();

    await relayOutpatientEffectsToPharmacyFrom(async (f) => log.slice(f), asyncCursor().cursor, department.committer, pharmacyEngine, { prescriptions: {} });
    const again = await relayOutpatientEffectsToPharmacyFrom(async (f) => log.slice(f), asyncCursor().cursor, department.committer, pharmacyEngine, { prescriptions: {} });

    expect(again.outcomes.map((o) => o.kind)).toEqual(['already-prescribed']);
    expect(department.commits).toHaveLength(1);
    expect(Object.keys(department.latest()!.prescriptions)).toEqual(['order-1']);
  });

  it('ignores an order of another department, yet still moves the cursor past it', async () => {
    const other: SourceCommit<OutpatientContext, OutpatientEffect> = {
      effects: [
        {
          kind: 'CpoeOrderPlaced',
          orderId: cpoeOrderId('order-other'),
          encounterId: encounterId('encounter-1'),
          detail: { orderType: 'lab', testCode: 'CBC' },
          placedAt: isoTimestamp('2026-10-18T09:15:00.000Z'),
        } as OutpatientEffect,
      ],
    };
    const { cursor, advances } = asyncCursor();
    const department = memoryDepartment();

    const result = await relayOutpatientEffectsToPharmacyFrom(async (f) => [other, orderPlaced('order-1')].slice(f), cursor, department.committer, pharmacyEngine, { prescriptions: {} });

    expect(Object.keys(department.latest()!.prescriptions)).toEqual(['order-1']);
    expect(advances).toEqual([1, 2]);
    expect(result.processedThroughIndex).toBe(2);
  });

  it('resumes from where the cursor left off and does not re-read earlier commits', async () => {
    const log = [orderPlaced('order-1'), orderPlaced('order-2')];
    const { cursor, advances } = asyncCursor(1);
    const reads: number[] = [];

    const result = await relayOutpatientEffectsToPharmacyFrom(
      async (from) => {
        reads.push(from);
        return log.slice(from);
      },
      cursor,
      memoryDepartment().committer,
      pharmacyEngine,
      { prescriptions: {} },
    );

    expect(reads).toEqual([1]);
    expect(result.outcomes).toHaveLength(1);
    expect(advances).toEqual([2]);
  });

  it('leaves the cursor where it was when the pharmacy commit fails, so the entry is redelivered', async () => {
    const log = [orderPlaced('order-1')];
    const { cursor, advances, value } = asyncCursor();

    await expect(
      relayOutpatientEffectsToPharmacyFrom(
        async (f) => log.slice(f),
        cursor,
        {
          readLatest: async () => undefined,
          commit: async () => {
            throw new Error('version conflict');
          },
        },
        pharmacyEngine,
        { prescriptions: {} },
      ),
    ).rejects.toThrow('version conflict');

    expect(advances).toEqual([]);
    expect(value()).toBe(0);
  });

  it('aborts with the reader error and touches nothing when the source cannot be read', async () => {
    const { cursor, advances } = asyncCursor();
    const department = memoryDepartment();

    await expect(
      relayOutpatientEffectsToPharmacyFrom(
        async () => {
          throw new Error('source unavailable');
        },
        cursor,
        department.committer,
        pharmacyEngine,
        { prescriptions: {} },
      ),
    ).rejects.toThrow('source unavailable');

    expect(advances).toEqual([]);
    expect(department.commits).toEqual([]);
  });
});
