import { Pool } from 'pg';
import type { AuditRecord, ImperativeShell, Kinded } from '@xhis/core';
import { PostgresShellConflictError } from './conflictError.js';
import { createPostgresShell } from './postgresShell.js';
import { appendReadAudit, type ReadAuditEntry } from './readAudit.js';
import { ensureSchema } from './schema.js';

/**
 * Owns the `pg` pool for a consumer that must not import `pg` itself
 * (`@xhis/api`'s architecture guard bans database drivers there). The pool
 * is lazy: constructing a handle opens no connection, so a bad connection
 * string surfaces on first use (and `/readyz`), not at construction.
 *
 * The connection string is never logged or included in an error message
 * by this module.
 */
export interface PostgresShellHandle {
  /** A shell for this handle's tenant. Each call shares the one pool. */
  createShell<TCtx, TInstruction extends Kinded, TEffect, TAuditRecord = AuditRecord<TInstruction, TEffect>>(): ImperativeShell<
    TCtx,
    TInstruction,
    TEffect,
    TAuditRecord
  >;
  /** Durably records one read of patient data for this handle's tenant.
   * Rejects if it cannot be written. */
  appendReadAudit(entry: ReadAuditEntry): Promise<void>;
  /** Creates the tables and row-level-security policies if missing. */
  ensureSchema(): Promise<void>;
  /** Drains the pool. Call once, at shutdown. */
  close(): Promise<void>;
}

export function createPostgresShellHandle(options: {
  readonly connectionString: string;
  readonly tenantId: string;
}): PostgresShellHandle {
  const pool = new Pool({ connectionString: options.connectionString });
  return {
    createShell: () => createPostgresShell(pool, options.tenantId),
    appendReadAudit: (entry) => appendReadAudit(pool, options.tenantId, entry),
    ensureSchema: () => ensureSchema(pool),
    close: () => pool.end(),
  };
}

/** True when `error` is a lost optimistic-concurrency race: another writer
 * committed first, so the caller should re-read and retry, not resubmit
 * unchanged. */
export function isPostgresShellConflict(error: unknown): error is PostgresShellConflictError {
  return error instanceof PostgresShellConflictError;
}
