import { describe, expect, it } from 'vitest';
import { actHuman } from '../../src/human/actHuman.js';
import { createInMemoryShell } from '../../src/agentic/shell/inMemoryShell.js';
import type { ImperativeShell } from '../../src/agentic/shell/shell.js';
import type { HumanActionAuditRecord } from '../../src/human/humanActionAuditRecord.js';
import type { ApprovalResolution } from '../../src/agentic/identity/resolveApproval.js';
import { patientEngine } from '../../src/instructions/patient/engine.js';
import { encounterId, isoTimestamp, patientId } from '../../src/instructions/patient/ids.js';
import type { PatientContext, PatientEffect, PatientInstruction } from '../../src/instructions/patient/types.js';

/**
 * A shell that offers `commitAndAudit` (the state write and its audit
 * record together, or not at all) must be used for an outcome that
 * commits, and the two-step `commit` + `recordAudit` must not be: that
 * pair is the window in which a crash leaves a committed change with no
 * audit record. A shell without it keeps the two-step behaviour (the
 * existing `actHuman.test.ts` covers that).
 */
type Audit = HumanActionAuditRecord<PatientInstruction, PatientEffect>;

const emptyContext: PatientContext = { encounters: {} };
const admit: PatientInstruction = {
  kind: 'AdmitPatient',
  patientId: patientId('patient-1'),
  encounterId: encounterId('encounter-1'),
  admittedAt: isoTimestamp('2026-07-18T00:00:00.000Z'),
};
const reexecute = (ctx: PatientContext) => patientEngine.executeSequence(ctx, [admit]);
const authorized: ApprovalResolution = {
  kind: 'resolved',
  approval: { approverId: 'nurse-wu', approverRole: 'charge-nurse', approved: true, decidedAt: '2026-07-18T00:00:01.000Z' },
};
const unauthorized: ApprovalResolution = { kind: 'unresolved', reason: 'no sufficient role' };

function atomicShell(options: { failWith?: Error } = {}) {
  const inner = createInMemoryShell<PatientContext, PatientInstruction, PatientEffect, Audit>();
  const calls: string[] = [];
  const atomic: Array<{ context: PatientContext; audit: Audit }> = [];
  const shell: ImperativeShell<PatientContext, PatientInstruction, PatientEffect, Audit> = {
    readLatest: () => inner.readLatest(),
    commit: (context, effects) => {
      calls.push('commit');
      return inner.commit(context, effects);
    },
    recordAudit: (record) => {
      calls.push('recordAudit');
      return inner.recordAudit(record);
    },
    commitAndAudit: (context, _effects, record) => {
      calls.push('commitAndAudit');
      if (options.failWith) throw options.failWith;
      atomic.push({ context, audit: record });
    },
  };
  return { shell, calls, atomic, inner };
}

const run = (shell: ImperativeShell<PatientContext, PatientInstruction, PatientEffect, Audit>, authorization: ApprovalResolution) =>
  actHuman(shell, {
    instructions: [admit],
    baselineContext: emptyContext,
    reexecute,
    authorization,
    policyVersion: 'p-1',
    recordedAt: '2026-07-18T00:00:02.000Z',
  });

describe('actHuman with a shell that can commit and audit together', () => {
  it('uses commitAndAudit alone for a commit: never the separate commit + recordAudit', async () => {
    const { shell, calls, atomic } = atomicShell();

    expect(await run(shell, authorized)).toBe('committed');

    expect(calls).toEqual(['commitAndAudit']);
    expect(atomic).toHaveLength(1);
    expect(atomic[0]!.context.encounters['encounter-1']).toMatchObject({ status: 'admitted' });
    expect(atomic[0]!.audit).toMatchObject({
      outcome: 'committed',
      policyVersion: 'p-1',
      actor: { approverId: 'nurse-wu', approverRole: 'charge-nurse' },
    });
    expect(atomic[0]!.audit.effects).toHaveLength(1);
  });

  it('records an unauthorized attempt with recordAudit alone: there is no state to write with it', async () => {
    const { shell, calls } = atomicShell();

    expect(await run(shell, unauthorized)).toBe('unauthorized');

    expect(calls).toEqual(['recordAudit']);
  });

  it('records a rejected sequence with recordAudit alone', async () => {
    const { shell, calls } = atomicShell();
    // Admitting the same encounter twice is refused by the domain.
    const twice = await actHuman(shell, {
      instructions: [admit],
      baselineContext: { encounters: { 'encounter-1': { status: 'admitted' } } } as unknown as PatientContext,
      reexecute: (ctx) => patientEngine.executeSequence(ctx, [admit]),
      authorization: authorized,
      recordedAt: '2026-07-18T00:00:02.000Z',
    });

    expect(twice).toBe('rejected');
    expect(calls).toEqual(['recordAudit']);
  });

  it('lets a failing commitAndAudit propagate and writes no separate audit: a lost race or a failed write is not papered over', async () => {
    const boom = new Error('version conflict');
    const { shell, calls } = atomicShell({ failWith: boom });

    await expect(run(shell, authorized)).rejects.toBe(boom);

    // Nothing fell back to the two-step path after the failure.
    expect(calls).toEqual(['commitAndAudit']);
  });

  it('still uses commit then recordAudit for a shell without commitAndAudit', async () => {
    const shell = createInMemoryShell<PatientContext, PatientInstruction, PatientEffect, Audit>();

    expect(await run(shell, authorized)).toBe('committed');

    expect(shell.commits).toHaveLength(1);
    expect(shell.auditLog).toHaveLength(1);
  });
});
