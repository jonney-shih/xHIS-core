import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { ensureSchema } from '../src/schema.js';

/**
 * Several server instances starting together each call `ensureSchema`.
 * Without the advisory lock their DDL deadlocks ("deadlock detected"), so
 * one instance would fail to start. And an instance starting while others
 * already serve traffic must neither fail nor make them fail. Same gate as
 * the other integration suites: `XHIS_POSTGRES_TEST_URL`, a non-superuser role.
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

  it('an instance starting while others commit orders neither fails nor deadlocks them', async () => {
    // A commit writes the commits table and then the audit table (the order
    // `commitAndAudit` uses); the schema script used to lock them in the
    // opposite order, so starting an instance under load deadlocked one side.
    const setup = new Pool({ connectionString });
    await ensureSchema(setup);
    const traffic = new Pool({ connectionString, max: 6 });
    const starter = new Pool({ connectionString, max: 1 });
    const run = `schema-under-traffic-${process.pid}-${Date.now()}`;
    let stop = false;
    let committed = 0;
    const errors: string[] = [];

    const writers = Array.from({ length: 6 }, (_, w) =>
      (async () => {
        const tenant = `${run}-${w}`;
        for (let version = 1; !stop; version += 1) {
          const client = await traffic.connect();
          try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
            await client.query(
              'INSERT INTO xhis_shell_commits (tenant_id, version, context, effects) VALUES ($1, $2, $3::jsonb, $4::jsonb)',
              [tenant, version, '{}', '[]'],
            );
            await client.query('INSERT INTO xhis_shell_audit (tenant_id, record) VALUES ($1, $2::jsonb)', [tenant, '{}']);
            await client.query('COMMIT');
            committed += 1;
          } catch (error) {
            errors.push(`writer: ${String(error)}`);
            await client.query('ROLLBACK').catch(() => {});
          } finally {
            client.release();
          }
        }
      })(),
    );

    try {
      for (let i = 0; i < 40; i += 1) {
        try {
          await ensureSchema(starter);
        } catch (error) {
          errors.push(`starter: ${String(error)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally {
      stop = true;
      await Promise.all(writers);
      for (let w = 0; w < 6; w += 1) {
        const client = await setup.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [`${run}-${w}`]);
          await client.query('DELETE FROM xhis_shell_commits');
          await client.query('DELETE FROM xhis_shell_audit');
          await client.query('COMMIT');
        } finally {
          client.release();
        }
      }
      await Promise.all([setup.end(), traffic.end(), starter.end()]);
    }

    expect(errors).toEqual([]);
    // The writers really were running throughout, not idle while the starter ran.
    expect(committed).toBeGreaterThan(100);
  }, 120000);
});
