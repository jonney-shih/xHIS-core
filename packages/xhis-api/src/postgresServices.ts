import {
  type HumanActionAuditRecord,
  type ImagingContext,
  type ImagingEffect,
  type ImagingInstruction,
  type LabContext,
  type LabEffect,
  type LabInstruction,
  type OutpatientContext,
  type OutpatientEffect,
  type OutpatientInstruction,
  type PharmacyContext,
  type PharmacyEffect,
  type PharmacyInstruction,
} from '@xhis/core/clinical';
import { createPostgresShellHandle, isPostgresShellConflict } from '@xhis/postgres-shell';
import type { LoadedApprovalPolicy } from './approvalPolicy.js';
import { DEFAULT_EFFECT_READ_LIMIT } from '@xhis/postgres-shell';
import {
  EMPTY_IMAGING_CONTEXT,
  EMPTY_LAB_CONTEXT,
  EMPTY_PHARMACY_CONTEXT,
  runImagingRelayPass,
  runLabRelayPass,
  runPharmacyRelayPass,
} from './departmentRelay.js';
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

  // Each department's state is its own stream, fed only by its relay below.
  const labShell = () => handle.createStreamShell<LabContext, LabInstruction, LabEffect>('lab');
  const imagingShell = () => handle.createStreamShell<ImagingContext, ImagingInstruction, ImagingEffect>('imaging');
  const pharmacyShell = () => handle.createStreamShell<PharmacyContext, PharmacyInstruction, PharmacyEffect>('pharmacy');
  const labCursor = handle.relayCursor('outpatient-to-lab');
  const imagingCursor = handle.relayCursor('outpatient-to-imaging');
  const pharmacyCursor = handle.relayCursor('outpatient-to-pharmacy');

  return {
    identityProvider: options.identity.provider,
    identityReady: options.identity.ready,
    relayToLab: () =>
      runLabRelayPass({
        readEffectsAfter: (fromIndex) => handle.readEffectsAfter<OutpatientEffect>(fromIndex),
        batchSize: DEFAULT_EFFECT_READ_LIMIT,
        cursor: labCursor,
        // A fresh shell per pass, for the same reason as `openShell`.
        shell: labShell(),
      }),
    relayToImaging: () =>
      runImagingRelayPass({
        readEffectsAfter: (fromIndex) => handle.readEffectsAfter<OutpatientEffect>(fromIndex),
        batchSize: DEFAULT_EFFECT_READ_LIMIT,
        cursor: imagingCursor,
        shell: imagingShell(),
      }),
    relayToPharmacy: () =>
      runPharmacyRelayPass({
        readEffectsAfter: (fromIndex) => handle.readEffectsAfter<OutpatientEffect>(fromIndex),
        batchSize: DEFAULT_EFFECT_READ_LIMIT,
        cursor: pharmacyCursor,
        shell: pharmacyShell(),
      }),
    readLab: async () => (await labShell().readLatest()) ?? EMPTY_LAB_CONTEXT,
    readImaging: async () => (await imagingShell().readLatest()) ?? EMPTY_IMAGING_CONTEXT,
    readPharmacy: async () => (await pharmacyShell().readLatest()) ?? EMPTY_PHARMACY_CONTEXT,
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
