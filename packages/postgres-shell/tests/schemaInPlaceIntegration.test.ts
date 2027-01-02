import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { ensureSchema, schemaIsInPlace } from '../src/schema.js';

/**
 * `ensureSchema` skips its DDL when `schemaIsInPlace` says nothing is
 * missing. The unit tests use a fake pool that does not run that SQL, so
 * these run it against real catalogs: that the real schema counts as in
 * place, that a missing piece (a table, forced row-level security, a
 * policy, the index, the read audit's trigger) does not, and that, when it is in place, starting an
 * instance does not wait on a lock a running transaction holds.
 *
 * The drifted states are built from TEMP tables: they live in this
 * connection's own `pg_temp` schema, shadow the real names for it alone,
 * and take no lock anyone else can feel -- so the shared tables the other
 * integration suites use are never altered. Same gate as the other suites:
 * `XHIS_POSTGRES_TEST_URL`, a non-superuser role.
 */
const connectionString = process.env.XHIS_POSTGRES_TEST_URL;

describe.skipIf(!connectionString)('schemaIsInPlace against real catalogs', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString, max: 4 });
    await ensureSchema(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  async function withSession<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      // Temp tables die with the session; drop them anyway so a pooled connection is left clean.
      return await fn(client);
    } finally {
      await client.query('DROP TABLE IF EXISTS pg_temp.xhis_shell_commits, pg_temp.xhis_shell_audit, pg_temp.xhis_relay_cursors, pg_temp.xhis_read_audit');
      await client.query('RESET search_path');
      client.release();
    }
  }

  const COLUMNS: Record<string, string> = {
    xhis_shell_commits: 'tenant_id TEXT NOT NULL, version BIGINT NOT NULL',
    xhis_shell_audit: 'tenant_id TEXT NOT NULL, seq BIGSERIAL',
    xhis_relay_cursors: 'tenant_id TEXT NOT NULL, name TEXT NOT NULL',
    xhis_read_audit: 'tenant_id TEXT NOT NULL, seq BIGSERIAL',
  };

  /** Temp copies of all three tables, each fully set up unless told otherwise. The session then sees only its own
   * temp schema, so a piece left out is genuinely missing rather than falling through to the real one. */
  async function buildTempSchema(
    client: PoolClient,
    opts: { skipTable?: string; noForce?: string; noPolicy?: string; noIndex?: boolean; noTrigger?: boolean } = {},
  ): Promise<void> {
    // The real guard function, schema-qualified before the search path is narrowed to pg_temp.
    const fn = await client.query<{ name: string }>(
      `SELECT quote_ident(n.nspname) || '.' || quote_ident(p.proname) AS name
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'xhis_read_audit_append_only'`,
    );
    await client.query('SET search_path TO pg_temp');
    for (const [table, columns] of Object.entries(COLUMNS)) {
      if (table === opts.skipTable) continue;
      await client.query(`CREATE TEMP TABLE ${table} (${columns})`);
      await client.query(`ALTER TABLE pg_temp.${table} ENABLE ROW LEVEL SECURITY`);
      if (table !== opts.noForce) await client.query(`ALTER TABLE pg_temp.${table} FORCE ROW LEVEL SECURITY`);
      if (table !== opts.noPolicy) {
        await client.query(
          `CREATE POLICY ${table}_tenant_isolation ON pg_temp.${table} USING (tenant_id = current_setting('app.tenant_id', true))`,
        );
      }
    }
    if (!opts.noTrigger && opts.skipTable !== 'xhis_read_audit') {
      await client.query(
        `CREATE TRIGGER xhis_read_audit_no_rewrite BEFORE UPDATE OR DELETE ON pg_temp.xhis_read_audit
           FOR EACH ROW EXECUTE FUNCTION ${fn.rows[0]!.name}()`,
      );
    }
    if (!opts.noIndex && opts.skipTable !== 'xhis_shell_audit') {
      await client.query('CREATE INDEX xhis_shell_audit_tenant_seq_idx ON pg_temp.xhis_shell_audit (tenant_id, seq)');
    }
  }

  it('counts the real schema as in place once ensureSchema has run', async () => {
    await withSession(async (client) => {
      expect(await schemaIsInPlace(client)).toBe(true);
    });
  });

  it('counts a complete temp copy as in place (so the cases below differ in exactly one thing)', async () => {
    await withSession(async (client) => {
      await buildTempSchema(client);
      expect(await schemaIsInPlace(client)).toBe(true);
    });
  });

  it.each([
    ['a table is missing', { skipTable: 'xhis_relay_cursors' }],
    ['row-level security is not forced on one table', { noForce: 'xhis_shell_audit' }],
    ['a table has lost its isolation policy', { noPolicy: 'xhis_shell_commits' }],
    ['the audit index is missing', { noIndex: true }],
    ['the read audit has lost its append-only trigger', { noTrigger: true }],
    ['the read audit table is missing', { skipTable: 'xhis_read_audit' }],
  ])('does not count the schema as in place when %s', async (_label, opts) => {
    await withSession(async (client) => {
      await buildTempSchema(client, opts);
      expect(await schemaIsInPlace(client)).toBe(false);
    });
  });

  it('starting an instance does not wait on a lock a running transaction holds', async () => {
    // An open transaction that has inserted into the commits table holds a lock that the schema
    // script's ALTER TABLE would have to wait for; the check must not.
    const tenant = `in-place-lock-${process.pid}-${Date.now()}`;
    const live = await pool.connect();
    try {
      await live.query('BEGIN');
      await live.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      await live.query(
        'INSERT INTO xhis_shell_commits (tenant_id, version, context, effects) VALUES ($1, 1, $2::jsonb, $3::jsonb)',
        [tenant, '{}', '[]'],
      );
      const outcome = await Promise.race([
        ensureSchema(pool).then(() => 'finished' as const),
        new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 3000)),
      ]);
      expect(outcome).toBe('finished');
    } finally {
      await live.query('ROLLBACK');
      live.release();
    }
  }, 30000);
});
