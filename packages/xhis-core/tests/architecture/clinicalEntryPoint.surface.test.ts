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

  it('exports exactly three outbox relays (outpatient -> lab, imaging, pharmacy) and no ID constructor', () => {
    // These are the relays a database-backed server has to run for an order
    // to reach the department that fills it. Every other relay stays
    // unexported until a real caller needs it: add it to this list in the
    // same change.
    const names = Object.keys(clinical);
    expect(names.filter((name) => /relay/i.test(name)).sort()).toEqual([
      'relayOutpatientEffectsToImagingFrom',
      'relayOutpatientEffectsToLabFrom',
      'relayOutpatientEffectsToPharmacyFrom',
    ]);
    expect(names.filter((name) => /Id$/.test(name))).toEqual([]);
  });
});
