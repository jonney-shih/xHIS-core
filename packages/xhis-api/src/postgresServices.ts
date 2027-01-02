import {
  type HumanActionAuditRecord,
  type OutpatientContext,
  type OutpatientEffect,
  type OutpatientInstruction,
} from '@xhis/core/clinical';
import { createPostgresShellHandle, isPostgresShellConflict } from '@xhis/postgres-shell';
import type { LoadedApprovalPolicy } from './approvalPolicy.js';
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

  return {
    identityProvider: options.identity.provider,
    identityReady: options.identity.ready,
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
