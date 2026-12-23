import { createInMemoryShell, type ImperativeShell } from '@xhis/core';
import type {
  HumanActionAuditRecord,
  OutpatientContext,
  OutpatientEffect,
  OutpatientInstruction,
} from '@xhis/core/clinical';

export type OutpatientShell = ImperativeShell<
  OutpatientContext,
  OutpatientInstruction,
  OutpatientEffect,
  HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
>;

/**
 * What the HTTP layer is allowed to depend on. Handlers receive this
 * interface, never a concrete shell, so swapping the in-memory shell for
 * `@xhis/postgres-shell` is a change to the composition root alone
 * (`CLAUDE.md`: implement against the `ImperativeShell` seam).
 */
export interface ApiServices {
  readonly outpatientShell: OutpatientShell;
}

/** Non-durable: state vanishes with the process. For tests and local runs
 * only -- a real deployment composes `@xhis/postgres-shell` instead. */
export function createInMemoryServices(): ApiServices {
  return {
    outpatientShell: createInMemoryShell<
      OutpatientContext,
      OutpatientInstruction,
      OutpatientEffect,
      HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
    >(),
  };
}
