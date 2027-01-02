import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { ensureSchema } from '../src/schema.js';

/**
 * Several server instances starting together each call `ensureSchema`.
 * Without the advisory lock their DDL deadlocks ("deadlock detected"), so
 * one instance would fail to start. Same gate as the other integration
 * suites: `XHIS_POSTGRES_TEST_URL`, a non-superuser role.
 */
const connectionString = process.env.XHIS_POSTGRES_TEST_URL;

describe.skipIf(!connectionString)('ensureSchema against a real Postgres instance', () => {
  it('eight instances creating the schema at the same moment all succeed', async () => {
    const pools = Array.from({ length: 8 }, () => new Pool({ connectionString }));
    try {
      const results = await Promise.allSettled(pools.map((pool) => ensureSchema(pool)));
      const failures = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => String(r.reason));
      expect(failures).toEqual([]);
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });
});
