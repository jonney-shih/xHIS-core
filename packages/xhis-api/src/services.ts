import {
  createInMemoryIdentityProvider,
  createInMemoryShell,
  type ApprovalPolicy,
  type Identity,
  type IdentityProvider,
  type ImperativeShell,
} from '@xhis/core';
import {
  EXAMPLE_outpatientApprovalPolicy,
  type HumanActionAuditRecord,
  type OutpatientContext,
  type OutpatientEffect,
  type OutpatientInstruction,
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
  /** Who holds which roles. Authentication says who the caller is; this
   * says what they may be. */
  readonly identityProvider: IdentityProvider;
  /**
   * Which roles may issue which risk tier of outpatient instruction.
   * Defaults to the core's `EXAMPLE_` policy, which is a documented
   * placeholder and NOT a clinical decision (e.g. it lets a charge-nurse
   * place orders): a real deployment must supply one its institution has
   * approved (`docs/GO_LIVE_GAP_ASSESSMENT.md` A4).
   */
  readonly outpatientApprovalPolicy: ApprovalPolicy;
  /** True when a failed commit lost an optimistic-concurrency race (so the
   * caller should re-read and retry) rather than failing outright. */
  readonly isCommitConflict: (error: unknown) => boolean;
  /** Releases resources (a connection pool). Called once at shutdown. */
  readonly close: () => Promise<void>;
}

/** Non-durable: state vanishes with the process. For tests and local runs
 * only -- a real deployment composes `@xhis/postgres-shell` instead. */
export function createInMemoryServices(identities: readonly Identity[] = []): ApiServices {
  return {
    identityProvider: createInMemoryIdentityProvider(identities),
    outpatientShell: createInMemoryShell<
      OutpatientContext,
      OutpatientInstruction,
      OutpatientEffect,
      HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
    >(),
    outpatientApprovalPolicy: EXAMPLE_outpatientApprovalPolicy,
    isCommitConflict: () => false,
    close: () => Promise.resolve(),
  };
}
