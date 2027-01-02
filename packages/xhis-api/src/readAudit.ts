/**
 * The read audit: a durable answer to "who looked at this patient's
 * record, and when". Every read of patient data that is allowed -- and
 * every refusal of a KNOWN caller -- goes through a `ReadAuditSink`
 * before the response leaves.
 *
 * Fail closed: if the sink cannot record an allowed read, the read is
 * refused (503), because patient data must not leave the system with no
 * trace. A refusal (403) is still sent if its audit entry cannot be
 * written -- nothing was disclosed -- but the failure is logged.
 *
 * Two more refusals are recorded, with limits (see `readAccess.ts`):
 * a request with no valid token (`unauthenticated`: no actor is
 * attributed, `actorId` is empty) and one refused by the read rate limit
 * (`rate_limited`). Both are attacker-triggerable, so neither writes a
 * row per request: unauthenticated rows are capped per minute, and a
 * rate-limited actor gets one row per minute, not one per refused call.
 * Requests that reach no patient data and name no read (404, a 403 for an
 * identity the directory does not know) are logged, not audited.
 *
 * The entry shape mirrors `@xhis/postgres-shell`'s `ReadAuditEntry`; it
 * is restated here because only the composition modules may import that
 * package.
 */
export interface ReadAuditEntry {
  /** ISO time, from the API's own clock -- never from the request. */
  readonly occurredAt: string;
  /** The verified actor; empty only for `unauthenticated`, where none exists. */
  readonly actorId: string;
  readonly outcome: 'allowed' | 'denied' | 'unauthenticated' | 'rate_limited';
  readonly resource: 'encounters' | 'encounter';
  readonly encounterId?: string;
  /** Patients whose records the response contained (none when denied). */
  readonly patientIds: readonly string[];
}

export interface ReadAuditSink {
  /** Rejects when the entry could not be durably recorded. */
  record(entry: ReadAuditEntry): Promise<void>;
}

/** Non-durable, for tests and local runs: entries vanish with the process. */
export function createInMemoryReadAudit(): ReadAuditSink & { readonly entries: readonly ReadAuditEntry[] } {
  const entries: ReadAuditEntry[] = [];
  return {
    entries,
    record: async (entry) => {
      entries.push(entry);
    },
  };
}
