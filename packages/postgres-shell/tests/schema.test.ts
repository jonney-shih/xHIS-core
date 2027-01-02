import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { ensureSchema, POSTGRES_SHELL_SCHEMA_SQL, SCHEMA_LOCK_KEY } from '../src/schema.js';
import { createFakePgPool } from './support/fakePgPool.js';

describe('ensureSchema', () => {
  it('on an empty database: takes the advisory lock, checks, then runs the schema SQL, all in one transaction', async () => {
    const { pool, queryLog } = createFakePgPool();
    await ensureSchema(pool as unknown as Pool);

    const texts = queryLog.map((q) => q.text.trim());
    expect(texts[0]).toBe('BEGIN');
    expect(texts[1]).toBe('SELECT pg_advisory_xact_lock($1::bigint)');
    expect(queryLog[1]!.params).toEqual([SCHEMA_LOCK_KEY]);
    expect(texts.at(-2)).toBe(POSTGRES_SHELL_SCHEMA_SQL.trim());
    expect(texts.at(-1)).toBe('COMMIT');
  });

  it('when everything is already in place, runs no DDL at all -- only the catalog check', async () => {
    // Any DDL, even a no-op, locks a table; against a live instance that can deadlock a physician's order.
    const { pool, queryLog, controls } = createFakePgPool();
    controls.schemaState = 'in-place';
    await ensureSchema(pool as unknown as Pool);

    const texts = queryLog.map((q) => q.text.trim());
    expect(texts).not.toContain(POSTGRES_SHELL_SCHEMA_SQL.trim());
    expect(texts.some((t) => /^(CREATE|ALTER|DROP)\b/i.test(t))).toBe(false);
    expect(texts[0]).toBe('BEGIN');
    expect(texts.at(-1)).toBe('COMMIT');
  });

  it('runs the script when a table has lost its forced row-level security, so it is put back', async () => {
    const { pool, queryLog, controls } = createFakePgPool();
    controls.schemaState = 'no-rls';
    await ensureSchema(pool as unknown as Pool);

    expect(queryLog.map((q) => q.text.trim())).toContain(POSTGRES_SHELL_SCHEMA_SQL.trim());
  });

  it('checks for exactly the tables, policies, index and trigger the script creates', async () => {
    const { pool, queryLog, controls } = createFakePgPool();
    controls.schemaState = 'in-place';
    await ensureSchema(pool as unknown as Pool);

    const check = queryLog.find((q) => q.text.includes('FROM unnest('))!;
    expect(check.params[0]).toEqual(['xhis_shell_commits', 'xhis_shell_audit', 'xhis_relay_cursors', 'xhis_read_audit']);
    expect(check.params[1]).toEqual([
      'xhis_shell_commits_tenant_isolation',
      'xhis_shell_audit_tenant_isolation',
      'xhis_relay_cursors_tenant_isolation',
      'xhis_read_audit_tenant_isolation',
    ]);
    for (const policy of check.params[1] as string[]) expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(policy);
    const index = queryLog.find((q) => q.text.startsWith('SELECT to_regclass($1)'))!;
    expect(index.params).toEqual(['xhis_shell_audit_tenant_seq_idx']);
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('xhis_shell_audit_tenant_seq_idx');
    const trigger = queryLog.find((q) => q.text.includes('FROM pg_trigger'))!;
    expect(trigger.params).toEqual(['xhis_read_audit_no_rewrite']);
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('CREATE TRIGGER xhis_read_audit_no_rewrite');
  });

  it('runs the script when the read audit exists but has lost its append-only trigger', async () => {
    const { pool, queryLog, controls } = createFakePgPool();
    controls.schemaState = 'in-place'; // tables, policies and index are all present
    const original = pool.connect.bind(pool);
    pool.connect = async () => {
      const client = await original();
      const query = client.query.bind(client);
      client.query = async (text: string, params?: readonly unknown[]) =>
        text.includes('FROM pg_trigger') ? { rows: [{ present: false }] } : query(text, params);
      return client;
    };
    await ensureSchema(pool as unknown as Pool);
    expect(queryLog.map((q) => q.text.trim())).toContain(POSTGRES_SHELL_SCHEMA_SQL.trim());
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
    for (const table of ['xhis_shell_commits', 'xhis_shell_audit', 'xhis_relay_cursors', 'xhis_read_audit']) {
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
  });

  it('defines a tenant-isolation policy on every table, drop-first for idempotency', () => {
    for (const table of ['xhis_shell_commits', 'xhis_shell_audit', 'xhis_relay_cursors', 'xhis_read_audit']) {
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`DROP POLICY IF EXISTS ${table}_tenant_isolation ON ${table}`);
      expect(POSTGRES_SHELL_SCHEMA_SQL).toContain(`CREATE POLICY ${table}_tenant_isolation ON ${table}`);
    }
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain("current_setting('app.tenant_id', true)");
  });

  it('keeps the read audit append-only: a trigger refuses UPDATE and DELETE', () => {
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS xhis_read_audit');
    expect(POSTGRES_SHELL_SCHEMA_SQL).toContain('DROP TRIGGER IF EXISTS xhis_read_audit_no_rewrite ON xhis_read_audit');
    expect(POSTGRES_SHELL_SCHEMA_SQL).toMatch(/BEFORE UPDATE OR DELETE ON xhis_read_audit/);
  });
});
