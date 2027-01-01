import { describe, expect, it } from 'vitest';
import { act } from '../../../src/agentic/shell/act.js';
import { createInMemoryShell } from '../../../src/agentic/shell/inMemoryShell.js';
import type { ImperativeShell } from '../../../src/agentic/shell/shell.js';
import type { AuditRecord } from '../../../src/agentic/shell/auditRecord.js';
import type { PlanProposal } from '../../../src/agentic/planning/proposal.js';
import { patientEngine } from '../../../src/instructions/patient/engine.js';
import { encounterId, isoTimestamp, patientId } from '../../../src/instructions/patient/ids.js';
import type { PatientContext, PatientEffect, PatientInstruction } from '../../../src/instructions/patient/types.js';

/** `act()`'s counterpart to `actHumanAtomicCommit.test.ts`: the same optional capability, the same rule. */
type Audit = AuditRecord<PatientInstruction, PatientEffect>;

const emptyContext: PatientContext = { encounters: {} };
const admit: PatientInstruction = {
  kind: 'AdmitPatient',
  patientId: patientId('patient-1'),
  encounterId: encounterId('encounter-1'),
  admittedAt: isoTimestamp('2026-07-18T00:00:00.000Z'),
};
const proposal: PlanProposal<PatientInstruction> = {
  instructions: [admit],
  rationale: 'test proposal',
  modelVersion: 'stub-v0',
  promptVersion: 'stub-v0',
  proposedAt: '2026-07-19T00:00:00.000Z',
};
const reexecute = (ctx: PatientContext) => patientEngine.executeSequence(ctx, proposal.instructions);

function atomicShell(failWith?: Error) {
  const inner = createInMemoryShell<PatientContext, PatientInstruction, PatientEffect>();
  const calls: string[] = [];
  const shell: ImperativeShell<PatientContext, PatientInstruction, PatientEffect, Audit> = {
    readLatest: () => inner.readLatest(),
    commit: (c, e) => {
      calls.push('commit');
      return inner.commit(c, e);
    },
    recordAudit: (r) => {
      calls.push('recordAudit');
      return inner.recordAudit(r);
    },
    commitAndAudit: () => {
      calls.push('commitAndAudit');
      if (failWith) throw failWith;
    },
  };
  return { shell, calls };
}

const input = (decision: { kind: 'accept' } | { kind: 'reject'; reasons: readonly string[] }) => ({
  proposal,
  doOutcome: patientEngine.executeSequence(emptyContext, proposal.instructions),
  decision,
  baselineContext: emptyContext,
  reexecute,
  recordedAt: '2026-07-19T00:00:01.000Z',
});

describe('act with a shell that can commit and audit together', () => {
  it('uses commitAndAudit alone when Check accepts', async () => {
    const { shell, calls } = atomicShell();
    expect(await act(shell, input({ kind: 'accept' }))).toBe('committed');
    expect(calls).toEqual(['commitAndAudit']);
  });

  it('records a rejection with recordAudit alone', async () => {
    const { shell, calls } = atomicShell();
    expect(await act(shell, input({ kind: 'reject', reasons: ['no'] }))).not.toBe('committed');
    expect(calls).toEqual(['recordAudit']);
  });

  it('lets a failing commitAndAudit propagate without falling back to the two-step path', async () => {
    const boom = new Error('version conflict');
    const { shell, calls } = atomicShell(boom);
    await expect(act(shell, input({ kind: 'accept' }))).rejects.toBe(boom);
    expect(calls).toEqual(['commitAndAudit']);
  });
});
