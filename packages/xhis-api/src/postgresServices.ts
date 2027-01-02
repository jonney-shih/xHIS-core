import {
  type HumanActionAuditRecord,
  type LabContext,
  type LabEffect,
  type LabInstruction,
  type OutpatientContext,
  type OutpatientEffect,
  type OutpatientInstruction,
} from '@xhis/core/clinical';
import { createPostgresShellHandle, isPostgresShellConflict } from '@xhis/postgres-shell';
import type { LoadedApprovalPolicy } from './approvalPolicy.js';
import { DEFAULT_EFFECT_READ_LIMIT } from '@xhis/postgres-shell';
import { EMPTY_LAB_CONTEXT, runLabRelayPass } from './labRelay.js';
import type { ApiServices, IdentitySource } from './services.js';

/**
 * Durable services over a real Postgres cluster, via `@xhis/postgres-shell`
 * (which owns the `pg` pool; this package may not import a driver).
 *
 * Who holds which role comes from `identity` -- a real directory in a
 * deployment (`@xhis/ldap-identity`, composed in `server.ts`). Creates the
 * schema if missing.
 */
export async function createPostgresServices(options: {
  readonly connectionString: string;
  readonly tenantId: string;
  readonly identity: IdentitySource;
  /** Required here, not defaulted: durable data is never governed by the placeholder. */
  readonly approvalPolicy: LoadedApprovalPolicy;
}): Promise<ApiServices> {
  const handle = createPostgresShellHandle({ connectionString: options.connectionString, tenantId: options.tenantId });
  await handle.ensureSchema();

  // The lab's state is its own stream, fed only by the relay below.
  const labShell = () => handle.createStreamShell<LabContext, LabInstruction, LabEffect>('lab');
  const relayCursor = handle.relayCursor('outpatient-to-lab');

  return {
    identityProvider: options.identity.provider,
    identityReady: options.identity.ready,
    relayToLab: () =>
      runLabRelayPass({
        readEffectsAfter: (fromIndex) => handle.readEffectsAfter<OutpatientEffect>(fromIndex),
        batchSize: DEFAULT_EFFECT_READ_LIMIT,
        cursor: relayCursor,
        // A fresh shell per pass, for the same reason as `openShell`.
        labShell: labShell(),
      }),
    readLab: async () => (await labShell().readLatest()) ?? EMPTY_LAB_CONTEXT,
    // A new shell per call, on purpose: see `ApiServices.openShell`.
    openShell: () =>
      handle.createShell<
        OutpatientContext,
        OutpatientInstruction,
        OutpatientEffect,
        HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
      >(),
    outpatientApprovalPolicy: options.approvalPolicy.policy,
    outpatientApprovalPolicyVersion: options.approvalPolicy.version,
    readAudit: { record: (entry) => handle.appendReadAudit(entry) },
    isCommitConflict: isPostgresShellConflict,
    close: () => handle.close(),
  };
}
