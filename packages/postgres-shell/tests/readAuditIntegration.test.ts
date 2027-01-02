import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { appendReadAudit } from '../src/readAudit.js';
import { ensureSchema } from '../src/schema.js';
import { withTenantConnection } from '../src/tenantTransaction.js';

/**
 * `xhis_read_audit` against a REAL Postgres: that the append-only trigger
 * really refuses UPDATE and DELETE, that the row-level-security policy
 * really isolates tenants, and that `ensureSchema` can run twice. The fake
 * pool in `readAudit.test.ts` can prove none of that. Gated on
 * `XHIS_POSTGRES_TEST_URL`, which must name a NON-superuser role (a
 * superuser bypasses RLS). Rows written here cannot be deleted -- that is
 * the point -- so use a disposable database.
 */
const connectionString = process.env['XHIS_POSTGRES_TEST_URL'];

const entry = {
  occurredAt: '2026-07-20T08:00:00.000Z',
  actorId: 'dr-lin',
  outcome: 'allowed',
  resource: 'encounter',
  encounterId: 'e1',
  patientIds: ['p1', 'p2'],
} as const;

const rowsOf = (pool: Pool, tenantId: string) =>
  withTenantConnection(pool, tenantId, async (c) =>
    (await c.query('SELECT actor_id, outcome, resource, encounter_id, patient_ids FROM xhis_read_audit ORDER BY seq')).rows,
  );

describe.skipIf(!connectionString)('xhis_read_audit against a real Postgres instance', () => {
  it('stores who read which patients, and only the writing tenant can see it', async () => {
    const pool = new Pool({ connectionString });
    try {
      await ensureSchema(pool);
      await ensureSchema(pool); // idempotent: safe on every startup
      const tenantA = `test-${randomUUID()}`;
      const tenantB = `test-${randomUUID()}`;
      await appendReadAudit(pool, tenantA, entry);

      expect(await rowsOf(pool, tenantA)).toEqual([
        { actor_id: 'dr-lin', outcome: 'allowed', resource: 'encounter', encounter_id: 'e1', patient_ids: ['p1', 'p2'] },
      ]);
      expect(await rowsOf(pool, tenantB)).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  it('refuses to rewrite or delete history', async () => {
    const pool = new Pool({ connectionString });
    try {
      await ensureSchema(pool);
      const tenantId = `test-${randomUUID()}`;
      await appendReadAudit(pool, tenantId, entry);

      await expect(
        withTenantConnection(pool, tenantId, (c) => c.query("UPDATE xhis_read_audit SET actor_id = 'someone-else'")),
      ).rejects.toThrow(/append-only/);
      await expect(withTenantConnection(pool, tenantId, (c) => c.query('DELETE FROM xhis_read_audit'))).rejects.toThrow(/append-only/);
      expect(await rowsOf(pool, tenantId)).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });

  it('cannot write without a tenant scope: the row is refused, not stored for everyone', async () => {
    const pool = new Pool({ connectionString });
    try {
      await ensureSchema(pool);
      await expect(
        pool.query(
          "INSERT INTO xhis_read_audit (tenant_id, occurred_at, actor_id, outcome, resource) VALUES ('t', now(), 'a', 'allowed', 'encounters')",
        ),
      ).rejects.toThrow();
    } finally {
      await pool.end();
    }
  });
});
