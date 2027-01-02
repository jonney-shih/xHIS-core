import { Pool } from 'pg';
import type { AuditRecord, ImperativeShell, Kinded } from '@xhis/core';
import { PostgresShellConflictError } from './conflictError.js';
import { createPostgresShell } from './postgresShell.js';
import { appendReadAudit, type ReadAuditEntry } from './readAudit.js';
import { createPostgresRelayCursor, readEffectsAfter, type CommittedEffects, type PostgresRelayCursor } from './relay.js';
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
  /**
   * A shell for a second, derived stream of this tenant, such as the lab's
   * own state fed by a relay from the clinical stream. It is stored under
   * its own row-level-security key (`<tenant>#<stream>`), so it is isolated
   * from the main stream and from every other tenant, and it has its own
   * version sequence.
   */
  createStreamShell<TCtx, TInstruction extends Kinded, TEffect, TAuditRecord = AuditRecord<TInstruction, TEffect>>(
    stream: string,
  ): ImperativeShell<TCtx, TInstruction, TEffect, TAuditRecord>;
  /** The effects of this tenant's main-stream commits after the first
   * `fromIndex` ones, oldest first, at most `limit` of them. */
  readEffectsAfter<TEffect>(fromIndex: number, limit?: number): Promise<readonly CommittedEffects<TEffect>[]>;
  /** The durable position of the relay called `name` in this tenant. */
  relayCursor(name: string): PostgresRelayCursor;
  /** Creates the tables and row-level-security policies if missing. */
  ensureSchema(): Promise<void>;
  /** Drains the pool. Call once, at shutdown. */
  close(): Promise<void>;
}

const STREAM_NAME = /^[a-z][a-z0-9-]*$/;

export function createPostgresShellHandle(options: {
  readonly connectionString: string;
  readonly tenantId: string;
}): PostgresShellHandle {
  // `#` joins a tenant to one of its streams; a tenant id containing it could
  // name another tenant's stream and read it.
  if (options.tenantId.includes('#')) {
    throw new RangeError("a tenant id must not contain '#'");
  }
  const pool = new Pool({ connectionString: options.connectionString });
  return {
    createShell: () => createPostgresShell(pool, options.tenantId),
    appendReadAudit: (entry) => appendReadAudit(pool, options.tenantId, entry),
    createStreamShell: (stream) => {
      if (!STREAM_NAME.test(stream)) {
        throw new RangeError('a stream name must be lower-case letters, digits and hyphens, starting with a letter');
      }
      return createPostgresShell(pool, `${options.tenantId}#${stream}`);
    },
    readEffectsAfter: (fromIndex, limit) => readEffectsAfter(pool, options.tenantId, fromIndex, limit),
    relayCursor: (name) => createPostgresRelayCursor(pool, options.tenantId, name),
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
