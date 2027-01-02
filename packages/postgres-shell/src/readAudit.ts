import type { Pool } from 'pg';
import { withTenantConnection } from './tenantTransaction.js';

/**
 * One access to patient data. `outcome` is `'allowed'` (the data was
 * returned), `'denied'` (a known caller was refused), `'unauthenticated'` (no
 * valid token) or `'rate_limited'`. `patientIds` are
 * the patients whose records the response contained -- the point of a
 * read audit is being able to answer "who looked at patient X".
 */
export interface ReadAuditEntry {
  readonly occurredAt: string;
  /** Empty only for `unauthenticated`: no actor could be verified. */
  readonly actorId: string;
  readonly outcome: 'allowed' | 'denied' | 'unauthenticated' | 'rate_limited';
  readonly resource: 'encounters' | 'encounter';
  readonly encounterId?: string;
  readonly patientIds: readonly string[];
}

/** Appends one row to `xhis_read_audit`, inside the tenant-scoped
 * transaction. Throws if it cannot be written: the caller decides what
 * that means (the API refuses to return the data). */
export async function appendReadAudit(pool: Pool, tenantId: string, entry: ReadAuditEntry): Promise<void> {
  await withTenantConnection(pool, tenantId, async (client) => {
    await client.query(
      `INSERT INTO xhis_read_audit (tenant_id, occurred_at, actor_id, outcome, resource, encounter_id, patient_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenantId, entry.occurredAt, entry.actorId, entry.outcome, entry.resource, entry.encounterId ?? null, [...entry.patientIds]],
    );
  });
}
