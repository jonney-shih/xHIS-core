import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { appendReadAudit } from '../src/readAudit.js';

/** A minimal pool double: records statements, and can make the INSERT fail. */
function fakePool(options: { failInsert?: boolean } = {}) {
  const log: { text: string; params: readonly unknown[] }[] = [];
  const client = {
    async query(text: string, params: readonly unknown[] = []) {
      log.push({ text: text.trim(), params });
      if (options.failInsert && text.includes('INSERT INTO xhis_read_audit')) throw new Error('disk full');
      return { rows: [] };
    },
    release() {},
  };
  return { pool: { connect: async () => client } as unknown as Pool, log };
}

const entry = {
  occurredAt: '2026-07-20T08:00:00.000Z',
  actorId: 'dr-lin',
  outcome: 'allowed',
  resource: 'encounters',
  patientIds: ['p1', 'p2'],
} as const;

describe('appendReadAudit', () => {
  it('inserts one row, scoped to the tenant, inside a committed transaction', async () => {
    const { pool, log } = fakePool();
    await appendReadAudit(pool, 'tenant-a', entry);

    expect(log.map((q) => q.text.split(/\s+/)[0])).toEqual(['BEGIN', 'SELECT', 'INSERT', 'COMMIT']);
    expect(log[1]!.params).toEqual(['tenant-a']);
    expect(log[2]!.params).toEqual(['tenant-a', entry.occurredAt, 'dr-lin', 'allowed', 'encounters', null, ['p1', 'p2']]);
  });

  it('rolls back and rejects when the row cannot be written, so the caller can refuse the read', async () => {
    const { pool, log } = fakePool({ failInsert: true });
    await expect(appendReadAudit(pool, 'tenant-a', entry)).rejects.toThrow('disk full');
    expect(log.at(-1)!.text).toBe('ROLLBACK');
  });
});
