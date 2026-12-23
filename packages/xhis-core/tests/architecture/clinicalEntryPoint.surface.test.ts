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

  it('exports the human write path and the CPOE relays', () => {
    expect(typeof clinical.actHuman).toBe('function');
    expect(typeof clinical.resolveActorForInstructions).toBe('function');
    expect(typeof clinical.relayOutpatientEffectsToLab).toBe('function');
    expect(typeof clinical.relayOutpatientEffectsToImaging).toBe('function');
    expect(typeof clinical.relayOutpatientEffectsToPharmacy).toBe('function');
  });
});
