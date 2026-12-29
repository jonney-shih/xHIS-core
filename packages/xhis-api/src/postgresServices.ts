import { createInMemoryIdentityProvider, type Identity } from '@xhis/core';
import {
  type HumanActionAuditRecord,
  type OutpatientContext,
  type OutpatientEffect,
  type OutpatientInstruction,
} from '@xhis/core/clinical';
import { createPostgresShellHandle, isPostgresShellConflict } from '@xhis/postgres-shell';
import type { LoadedApprovalPolicy } from './approvalPolicy.js';
import type { ApiServices } from './services.js';

/**
 * Durable services over a real Postgres cluster, via `@xhis/postgres-shell`
 * (which owns the `pg` pool; this package may not import a driver).
 *
 * Identities are still the dev in-memory provider: wiring
 * `@xhis/ldap-identity` is a separate step. Creates the schema if missing.
 */
export async function createPostgresServices(options: {
  readonly connectionString: string;
  readonly tenantId: string;
  readonly identities: readonly Identity[];
  /** Required here, not defaulted: durable data is never governed by the placeholder. */
  readonly approvalPolicy: LoadedApprovalPolicy;
}): Promise<ApiServices> {
  const handle = createPostgresShellHandle({ connectionString: options.connectionString, tenantId: options.tenantId });
  await handle.ensureSchema();

  return {
    identityProvider: createInMemoryIdentityProvider(options.identities),
    outpatientShell: handle.createShell<
      OutpatientContext,
      OutpatientInstruction,
      OutpatientEffect,
      HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
    >(),
    outpatientApprovalPolicy: options.approvalPolicy.policy,
    outpatientApprovalPolicyVersion: options.approvalPolicy.version,
    isCommitConflict: isPostgresShellConflict,
    close: () => handle.close(),
  };
}
