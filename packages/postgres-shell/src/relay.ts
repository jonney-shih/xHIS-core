import type { Pool } from 'pg';
import { withTenantConnection } from './tenantTransaction.js';

/** The default number of commits one `readEffectsAfter` call returns. A
 * relay pass is bounded by it, so a long backlog is worked off over several
 * passes instead of being loaded into memory at once. */
export const DEFAULT_EFFECT_READ_LIMIT = 500;

/** What a relay needs of a committed batch: its effects, in commit order. */
export interface CommittedEffects<TEffect> {
  readonly effects: readonly TEffect[];
}

/**
 * Reads the effects of the commits after the first `fromIndex` ones in
 * this tenant's stream, oldest first. `fromIndex` is a count of commits
 * already processed, which is also the version of the last one: versions
 * run 1, 2, 3 without gaps because each commit is inserted as the version
 * after the one its writer read, and a stale writer loses the primary-key
 * race rather than leaving a hole. The context snapshot a commit carries is
 * deliberately not selected: it is the whole state at that point, and a
 * relay never reads it.
 */
export async function readEffectsAfter<TEffect>(
  pool: Pool,
  tenantId: string,
  fromIndex: number,
  limit: number = DEFAULT_EFFECT_READ_LIMIT,
): Promise<readonly CommittedEffects<TEffect>[]> {
  if (!Number.isInteger(fromIndex) || fromIndex < 0) {
    throw new RangeError('fromIndex must be a non-negative integer');
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError('limit must be a positive integer');
  }
  return withTenantConnection(pool, tenantId, async (client) => {
    const result = await client.query<{ effects: readonly TEffect[] }>(
      'SELECT effects FROM xhis_shell_commits WHERE tenant_id = $1 AND version > $2 ORDER BY version ASC LIMIT $3',
      [tenantId, fromIndex.toString(), limit],
    );
    return result.rows.map((row) => ({ effects: row.effects }));
  });
}

/** A durable, async relay cursor: how many commits of the source stream a
 * named relay has processed. Same contract as the file-backed cursor in
 * `@xhis/core`, with the position in a table instead of a file. */
export interface PostgresRelayCursor {
  read(): Promise<number>;
  advance(processedThroughIndex: number): Promise<void>;
}

/**
 * The cursor for the relay called `name` in this tenant. `advance` never
 * moves the stored position backwards (`GREATEST`), so two server
 * instances finishing the same pass out of order cannot rewind each
 * other. Redelivery after a crash between a downstream commit and the
 * advance is the relay's normal, idempotent case, not an error.
 */
export function createPostgresRelayCursor(pool: Pool, tenantId: string, name: string): PostgresRelayCursor {
  if (name.length === 0) {
    throw new RangeError('a relay cursor needs a non-empty name');
  }
  return {
    async read() {
      return withTenantConnection(pool, tenantId, async (client) => {
        const result = await client.query<{ processed_through: string }>(
          'SELECT processed_through FROM xhis_relay_cursors WHERE tenant_id = $1 AND name = $2',
          [tenantId, name],
        );
        return result.rows.length === 0 ? 0 : Number(result.rows[0]!.processed_through);
      });
    },
    async advance(processedThroughIndex) {
      if (!Number.isInteger(processedThroughIndex) || processedThroughIndex < 0) {
        throw new RangeError('processedThroughIndex must be a non-negative integer');
      }
      await withTenantConnection(pool, tenantId, async (client) => {
        await client.query(
          `INSERT INTO xhis_relay_cursors (tenant_id, name, processed_through) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, name) DO UPDATE
             SET processed_through = GREATEST(xhis_relay_cursors.processed_through, EXCLUDED.processed_through),
                 updated_at = now()`,
          [tenantId, name, processedThroughIndex.toString()],
        );
      });
    },
  };
}
