import type { LabContext, LabEffect } from '@xhis/core/clinical';
import { runLabRelayPass as runPass, type RelayFailure, type RelayPass, type RelaySource } from './departmentRelay.js';

/**
 * The lab's name for what every department's delivery shares
 * (`departmentRelay.ts`). Kept so the lab's callers and tests read as before.
 */
export { EMPTY_LAB_CONTEXT, MAX_BATCHES_PER_PASS } from './departmentRelay.js';
export type LabRelayFailure = RelayFailure;
export type LabRelayPass = RelayPass;

/** Where a pass reads from and writes to; the lab's state is `labShell`. */
export interface LabRelaySource extends Omit<RelaySource<LabContext, LabEffect>, 'shell'> {
  readonly labShell: RelaySource<LabContext, LabEffect>['shell'];
}

/** One idempotent pass of the outpatient-to-lab delivery (see `departmentRelay.ts`). */
export function runLabRelayPass(source: LabRelaySource, react?: Parameters<typeof runPass>[1]): Promise<LabRelayPass> {
  const { labShell, ...rest } = source;
  return runPass({ ...rest, shell: labShell }, react);
}
