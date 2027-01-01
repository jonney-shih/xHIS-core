import { describe, expect, it } from 'vitest';
import { PostgresShellConflictError } from '../src/conflictError.js';
import { createPostgresShellHandle, isPostgresShellConflict } from '../src/connection.js';

describe('createPostgresShellHandle', () => {
  it('opens no connection until used, hands out shells, and closes cleanly', async () => {
    // Port 1 is never listening: if construction tried to connect this would hang or fail.
    const handle = createPostgresShellHandle({
      connectionString: 'postgres://user:pw@127.0.0.1:1/none',
      tenantId: 'hospital-a',
    });

    const shell = handle.createShell();
    expect(typeof shell.readLatest).toBe('function');
    expect(typeof shell.commit).toBe('function');
    expect(typeof shell.recordAudit).toBe('function');
    await expect(handle.close()).resolves.toBeUndefined();
  });

  it('does not echo the connection string when a query fails', async () => {
    const handle = createPostgresShellHandle({
      connectionString: 'postgres://user:hunter2@127.0.0.1:1/none',
      tenantId: 'hospital-a',
    });

    const shell = handle.createShell<{ n: number }, { kind: string }, { kind: string }>();
    let failure: Error | undefined;
    try {
      await shell.readLatest();
    } catch (error) {
      failure = error as Error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure?.message)).not.toContain('hunter2');
    await handle.close();
  });
});

describe('isPostgresShellConflict', () => {
  it('recognises only the shell conflict error', () => {
    expect(isPostgresShellConflict(new PostgresShellConflictError('t', 3n))).toBe(true);
    expect(isPostgresShellConflict(new Error('boom'))).toBe(false);
    expect(isPostgresShellConflict(undefined)).toBe(false);
  });
});
