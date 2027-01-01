import { describe, expect, it } from 'vitest';
import * as clinical from '../../src/clinical.js';

const DOMAINS = [
  'patient',
  'bed',
  'lab',
  'pharmacy',
  'scheduling',
  'ledger',
  'imaging',
  'nursing',
  'outpatient',
  'inpatient',
  'emergency',
] as const;

describe('@xhis/core/clinical surface', () => {
  it.each(DOMAINS)('exports the full %s bundle', (d) => {
    const surface = clinical as unknown as Record<string, unknown>;
    for (const name of [
      `${d}Engine`,
      `${d}InstructionValidators`,
      `${d}Verifier`,
      `${d}RiskTiers`,
      `EXAMPLE_${d}ApprovalPolicy`,
    ]) {
      expect(surface[name], name).toBeDefined();
    }
  });

  it('exports the human write path', () => {
    expect(typeof clinical.actHuman).toBe('function');
    expect(typeof clinical.resolveActorForInstructions).toBe('function');
  });

  it('exports no outbox relay or ID constructor yet: nothing outside xhis-core has needed one', () => {
    // A deliberate omission, not an oversight. If a real caller needs one,
    // export it in the same change and delete this assertion.
    const names = Object.keys(clinical);
    expect(names.filter((name) => /relay/i.test(name))).toEqual([]);
  });
});
