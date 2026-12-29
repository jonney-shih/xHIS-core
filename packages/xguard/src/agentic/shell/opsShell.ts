import type { AuditRecord, ImperativeShell } from '@xhis/core';
import type { ContainerRestarter } from '../../cluster/containerRestarter.js';
import type { DeploymentScaler } from '../../cluster/deploymentScaler.js';
import type { NodeCordoner } from '../../cluster/nodeCordoner.js';
import type { OpsContext, OpsEffect, OpsInstruction } from '../../instructions/types.js';
import type { SandboxProvisioner } from '../../sandbox/provisioner.js';

export interface OpsCommittedBatch {
  readonly context: OpsContext;
  readonly effects: readonly OpsEffect[];
}

/**
 * Every real, K8s-backed action `commit()` can forward an effect to —
 * each one optional, independently, so a caller that only has (say) a
 * real `NodeCordoner` but no real `DeploymentScaler` yet doesn't need
 * to fake the other two. Omitting all three keeps `commit()`'s
 * behavior exactly what it was before this existed: every effect
 * still gets recorded in `commits`, just never forwarded anywhere —
 * see every pre-existing integration test under `tests/integration/`,
 * none of which passes this parameter at all.
 */
/**
 * A batch whose forwarding to a real action threw part-way through.
 * `commit()` cannot make several independent cluster calls atomic (a
 * K8s API call, once made, is not rolled back here), so instead of
 * silently leaving a half-applied batch with no trace, it records
 * exactly how far forwarding got before rethrowing: `appliedEffects`
 * took effect, `failedEffect` threw `error`, and `notAttemptedEffects`
 * were never tried. A failed batch is never added to `commits`, so
 * `readLatest()` does not advance past state that was not fully applied.
 */
export interface OpsFailedCommit {
  readonly context: OpsContext;
  readonly appliedEffects: readonly OpsEffect[];
  readonly failedEffect: OpsEffect;
  readonly notAttemptedEffects: readonly OpsEffect[];
  readonly error: unknown;
}

export interface OpsClusterActions {
  readonly nodeCordoner?: NodeCordoner;
  readonly containerRestarter?: ContainerRestarter;
  readonly deploymentScaler?: DeploymentScaler;
}

/**
 * The one real (if in-memory-backed, for `SandboxReprovisioned`)
 * `ImperativeShell` implementation in this package — see `@xhis/core`'s
 * `ImperativeShell` doc comment for the seam this fills, and
 * `agentic/shell/inMemoryShell.ts` there for the in-memory-store half
 * of this pattern, which `commit`/`recordAudit`/`readLatest` below
 * otherwise mirror exactly.
 *
 * `commit()` forwards every effect kind to a real action now, each
 * independently optional via `clusterActions`:
 * `SandboxReprovisioned` always reaches the (for now, in-memory)
 * `SandboxProvisioner`, as before; `NodeCordoned`/`ContainerRestarted`/
 * `DeploymentScaled` reach `clusterActions`' matching K8s-backed
 * action when one is supplied (see `cluster/kubernetes*.ts`), and are
 * otherwise only recorded, exactly as they always were — see
 * `instructions/handlers/cordonNode.ts` and its siblings for why those
 * handlers themselves still have nothing to check against (no real
 * K8s-sourced node/container/deployment state tracked in `OpsContext`
 * yet, same as always; this slice is the forwarding action, not a
 * `Check`-time K8s read).
 *
 * `commit()` is `async` (the interface already allowed `void |
 * Promise<void>` — see `@xhis/core`'s `ImperativeShell` doc comment on
 * why) because a real cluster action is a network call; `act()` always
 * `await`s it, so nothing upstream needed to change for this.
 */
export function createOpsShell(
  provisioner: SandboxProvisioner,
  clusterActions: OpsClusterActions = {},
): ImperativeShell<OpsContext, OpsInstruction, OpsEffect> & {
  readonly commits: readonly OpsCommittedBatch[];
  readonly auditLog: readonly AuditRecord<OpsInstruction, OpsEffect>[];
  readonly failedCommits: readonly OpsFailedCommit[];
} {
  const commits: OpsCommittedBatch[] = [];
  const auditLog: AuditRecord<OpsInstruction, OpsEffect>[] = [];
  const failedCommits: OpsFailedCommit[] = [];

  return {
    commits,
    auditLog,
    failedCommits,
    async commit(context, effects) {
      // Effects are forwarded in order and stop at the first failure.
      // The batch is only recorded in `commits` once every effect was
      // applied; a partial failure is recorded in `failedCommits`
      // (what was applied, what failed, what was never attempted) and
      // rethrown, so a half-applied batch is never silent and never
      // looks committed.
      for (const [index, effect] of effects.entries()) {
        try {
          if (effect.kind === 'SandboxReprovisioned') {
            provisioner.reprovision(effect.sandboxId);
          } else if (effect.kind === 'NodeCordoned' && clusterActions.nodeCordoner) {
            await clusterActions.nodeCordoner.cordon(effect.nodeId);
          } else if (effect.kind === 'ContainerRestarted' && clusterActions.containerRestarter) {
            await clusterActions.containerRestarter.restart(effect.containerId);
          } else if (effect.kind === 'DeploymentScaled' && clusterActions.deploymentScaler) {
            await clusterActions.deploymentScaler.scale(effect.deploymentId, effect.replicas);
          }
        } catch (error) {
          failedCommits.push({
            context,
            appliedEffects: effects.slice(0, index),
            failedEffect: effect,
            notAttemptedEffects: effects.slice(index + 1),
            error,
          });
          throw error;
        }
      }
      commits.push({ context, effects });
    },
    recordAudit(record) {
      auditLog.push(record);
    },
    readLatest() {
      return commits.length > 0 ? commits[commits.length - 1]!.context : undefined;
    },
  };
}
