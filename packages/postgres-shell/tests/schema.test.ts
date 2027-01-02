import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { ensureSchema, POSTGRES_SHELL_SCHEMA_SQL, SCHEMA_LOCK_KEY } from '../src/schema.js';
import { createFakePgPool } from './support/fakePgPool.js';

describe('ensureSchema', () => {
  it('runs the schema SQL in one transaction, behind an advisory lock taken first', async () => {
    const { pool, queryLog } = createFakePgPool();
    await ensureSchema(pool as unknown as Pool);

    expect(queryLog.map((q) => q.text.trim())).toEqual([
      'BEGIN',
      'SELECT pg_advisory_xact_lock($1::bigint)',
      POSTGRES_SHELL_SCHEMA_SQL.trim(),
      'COMMIT',
    ]);
    expect(queryLog[1]!.params).toEqual([SCHEMA_LOCK_KEY]);
  });

  it('rolls back, releases the connection and rethrows when the script fails', async () => {
    const fake = createFakePgPool();
    const original = fake.pool.connect.bind(fake.pool);
    let released = 0;
    fake.pool.connect = async () => {
      const client = await original();
      const query = client.query.bind(client);
      client.query = async (text, params) => {
        if (text.includes('CREATE TABLE IF NOT EXISTS xhis_shell_commits')) {
          throw new Error('permission denied');
        }
        return query(text, params);
      };
      const release = client.release.bind(client);
      client.release = () => {
        released += 1;
        release();
      };
      return client;
    };

    await expect(ensureSchema(fake.pool as unknown as Pool)).rejects.toThrow('permission denied');
    expect(fake.queryLog.map((q) => q.text.trim()).at(-1)).toBe('ROLLBACK');
    expect(released).toBe(1);
  });
});

describe('POSTGRES_SHELL_SCHEMA_SQL', () => {
  it('creates every table idempotently', () => {
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS xhis_shell_commits');
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS xhis_shell_audit');
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS xhis_relay_cursors');
  });

  it('makes (tenant_id, version) the primary key -- the actual optimistic-concurrency mechanism', () => {
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('PRIMARY KEY (tenant_id, version)');
  });

  it('enables and forces row-level security on every table, not just some of them', () => {
    for (const table of ['xhis_shell_commits', 'xhis_shell_audit', 'xhis_relay_cursors']) {
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
  });

  it('defines a tenant-isolation policy on every table, drop-first for idempotency', () => {
    for (const table of ['xhis_shell_commits', 'xhis_shell_audit', 'xhis_relay_cursors']) {
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`DROP POLICY IF EXISTS ${table}_tenant_isolation ON ${table}`);
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`CREATE POLICY ${table}_tenant_isolation ON ${table}`);
    }
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain("current_setting('app.tenant_id', true)");
  });
});
