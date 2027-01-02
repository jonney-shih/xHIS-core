import { createInMemoryReadAudit, type ReadAuditSink } from './readAudit.js';
import {
  createInMemoryIdentityProvider,
  createInMemoryShell,
  type ApprovalPolicy,
  type Identity,
  type IdentityProvider,
  type ImperativeShell,
} from '@xhis/core';
import { EXAMPLE_POLICY_VERSION, type LoadedApprovalPolicy } from './approvalPolicy.js';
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
 * Where role lookups come from, and whether that source can answer right
 * now. A source that cannot (a directory snapshot gone stale) is reported
 * by `/readyz`, so an orchestrator stops sending it traffic.
 */
export interface IdentitySource {
  readonly provider: IdentityProvider;
  readonly ready: () => boolean;
}

/** DEV ONLY: a fixed list held in memory, always ready. */
export function createDevIdentitySource(identities: readonly Identity[]): IdentitySource {
  return { provider: createInMemoryIdentityProvider(identities), ready: () => true };
}

/**
 * What the HTTP layer is allowed to depend on. Handlers receive this
 * interface, never a concrete shell, so swapping the in-memory shell for
 * `@xhis/postgres-shell` is a change to the composition root alone
 * (`CLAUDE.md`: implement against the `ImperativeShell` seam).
 */
export interface ApiServices {
  /**
   * A shell for ONE request -- call it once per request and use that one
   * shell for the whole read-then-commit. Never keep the result, never
   * share it between requests.
   *
   * Why: the Postgres shell remembers the version its last `readLatest()`
   * saw and commits the next one. Share one shell between overlapping
   * requests and the second request's commit is numbered from the first
   * request's newer read: it silently overwrites the first order with a
   * state computed before that order existed, and the first caller has
   * already been told "placed". Found by `postgres.integration.test.ts`.
   * With a shell per request the second commit is numbered from its own
   * read, collides on the version, and the caller is told to retry (409).
   * The in-memory shell holds all of its state itself, so it hands back the
   * same one every time.
   */
  readonly openShell: () => OutpatientShell;
  /** Who holds which roles. Authentication says who the caller is; this
   * says what they may be. */
  readonly identityProvider: IdentityProvider;
  /** False while `identityProvider` cannot be trusted to answer (see
   * `IdentitySource`); `/readyz` turns this into a 503. */
  readonly identityReady: () => boolean;
  /**
   * Which roles may issue which risk tier of outpatient instruction.
   * In-memory dev runs default to the core's `EXAMPLE_` policy, a
   * documented placeholder and NOT a clinical decision (it lets a
   * charge-nurse place orders). A durable (Postgres) deployment cannot
   * start without a policy file its institution has approved
   * (`docs/APPROVAL_POLICY.md`).
   */
  readonly outpatientApprovalPolicy: ApprovalPolicy;
  /** Which version of that policy this is; written to every audit record
   * it decides, so a past decision can be read against the rules then. */
  readonly outpatientApprovalPolicyVersion: string;
  /** Where reads of patient data are recorded; see `readAudit.ts`. */
  readonly readAudit: ReadAuditSink;
  /** True when a failed commit lost an optimistic-concurrency race (so the
   * caller should re-read and retry) rather than failing outright. */
  readonly isCommitConflict: (error: unknown) => boolean;
  /** Releases resources (a connection pool). Called once at shutdown. */
  readonly close: () => Promise<void>;
}

/** Non-durable: state vanishes with the process. For tests and local runs
 * only -- a real deployment composes `@xhis/postgres-shell` instead. */
export function createInMemoryServices(
  identities: readonly Identity[] = [],
  approvalPolicy?: LoadedApprovalPolicy,
  /** Overrides `identities` when given (e.g. a real directory). */
  identity?: IdentitySource,
): ApiServices {
  const source = identity ?? createDevIdentitySource(identities);
  const shell = createInMemoryShell<
    OutpatientContext,
    OutpatientInstruction,
    OutpatientEffect,
    HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
  >();
  return {
    identityProvider: source.provider,
    identityReady: source.ready,
    openShell: () => shell,
    outpatientApprovalPolicy: approvalPolicy?.policy ?? EXAMPLE_outpatientApprovalPolicy,
    outpatientApprovalPolicyVersion: approvalPolicy?.version ?? EXAMPLE_POLICY_VERSION,
    readAudit: createInMemoryReadAudit(),
    isCommitConflict: () => false,
    close: () => Promise.resolve(),
  };
}
