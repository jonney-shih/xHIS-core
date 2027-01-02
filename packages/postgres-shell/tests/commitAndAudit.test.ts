import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createPostgresShell } from '../src/postgresShell.js';
import { PostgresShellConflictError } from '../src/conflictError.js';
import { createFakePgPool } from './support/fakePgPool.js';

/**
 * `commitAndAudit` writes the state and its audit record in ONE
 * transaction. Against the hand-rolled fake pool these prove the
 * transaction structure and the rollback behaviour; that a real
 * database really rolls back is `postgresShellIntegration.test.ts`'s
 * job (env-gated).
 */
interface Ctx {
  readonly count: number;
}

function shellFor(pool: unknown, tenantId: string) {
  return createPostgresShell<Ctx, { kind: string }, { kind: string }>(pool as Pool, tenantId);
}

const audit = { outcome: 'committed', reasons: [], effects: [], recordedAt: '2026-10-16T00:00:00.000Z' };

describe('createPostgresShell commitAndAudit', () => {
  it('stores the state and the audit record, in a single transaction', async () => {
    const { pool, commits, auditRows, queryLog } = createFakePgPool();
    const shell = shellFor(pool, 'hospital-a');
    await shell.readLatest();
    const before = queryLog.length;

    await shell.commitAndAudit!({ count: 1 }, [], audit as never);

    expect(commits).toHaveLength(1);
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]!.record).toEqual(audit);
    const statements = queryLog.slice(before).map((entry) => entry.text.trim().split(/\s+/).slice(0, 3).join(' '));
    // Exactly one BEGIN ... COMMIT around both inserts.
    expect(statements.filter((s) => s === 'BEGIN')).toHaveLength(1);
    expect(statements.filter((s) => s === 'COMMIT')).toHaveLength(1);
    const begin = statements.indexOf('BEGIN');
    const end = statements.indexOf('COMMIT');
    expect(statements.slice(begin, end)).toEqual(expect.arrayContaining(['INSERT INTO xhis_shell_commits', 'INSERT INTO xhis_shell_audit']));
  });

  it('advances the version: the next commit on the same instance builds on it', async () => {
    const { pool, commits } = createFakePgPool();
    const shell = shellFor(pool, 'hospital-a');
    await shell.readLatest();

    await shell.commitAndAudit!({ count: 1 }, [], audit as never);
    await shell.commit({ count: 2 }, []);

    expect(commits.map((row) => row.version)).toEqual([1n, 2n]);
  });

  it('writes NEITHER when the audit insert fails: a committed change never exists without its audit record', async () => {
    const { pool, commits, auditRows, controls } = createFakePgPool();
    const shell = shellFor(pool, 'hospital-a');
    await shell.readLatest();
    controls.failAuditInsert = true;

    await expect(shell.commitAndAudit!({ count: 1 }, [], audit as never)).rejects.toThrow('audit record could not be stored');

    expect(commits).toHaveLength(0);
    expect(auditRows).toHaveLength(0);
  });

  it('does not advance the version when it fails, so a retry uses the same version', async () => {
    const { pool, commits, controls } = createFakePgPool();
    const shell = shellFor(pool, 'hospital-a');
    await shell.readLatest();
    controls.failAuditInsert = true;
    await expect(shell.commitAndAudit!({ count: 1 }, [], audit as never)).rejects.toThrow();

    controls.failAuditInsert = false;
    await shell.commitAndAudit!({ count: 1 }, [], audit as never);

    expect(commits.map((row) => row.version)).toEqual([1n]);
  });

  it('a lost race throws the conflict error and writes neither the state nor the audit record', async () => {
    const { pool, commits, auditRows } = createFakePgPool();
    const a = shellFor(pool, 'hospital-a');
    const b = shellFor(pool, 'hospital-a');
    await a.readLatest();
    await b.readLatest();
    await a.commitAndAudit!({ count: 1 }, [], audit as never);

    await expect(b.commitAndAudit!({ count: 99 }, [], audit as never)).rejects.toThrow(PostgresShellConflictError);

    expect(commits).toHaveLength(1);
    expect(auditRows).toHaveLength(1);
  });

  it('is scoped to its tenant', async () => {
    const { pool, commits, auditRows } = createFakePgPool();
    await shellFor(pool, 'hospital-a').commitAndAudit!({ count: 1 }, [], audit as never);

    expect(commits.map((row) => row.tenant_id)).toEqual(['hospital-a']);
    expect(auditRows.map((row) => row.tenant_id)).toEqual(['hospital-a']);
  });
});
