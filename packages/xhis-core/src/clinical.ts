/**
 * `@xhis/core/clinical` -- the one sanctioned entry point to this
 * package's *example clinical domains* and the human-initiated write
 * path, for a sibling package (e.g. a future server API) that must
 * reach them. `@xhis/core`'s root export (`index.ts`) stays
 * domain-agnostic on purpose: it carries the machinery every domain is
 * built from, and nothing clinical. Everything a caller needs to run
 * one of the 11 clinical domains lives here instead, so nobody has to
 * deep-import `dist/instructions/...` -- which `CLAUDE.md` forbids and
 * `tests/architecture/clinicalEntryPoint.guard.test.ts` (plus each
 * sibling package's own boundary guard) checks.
 *
 * Re-exports only: no logic belongs in this file. Each domain
 * contributes the same five pieces, named the same way, plus its types:
 * `<domain>Engine`, `<domain>InstructionValidators`, `<domain>Verifier`,
 * `<domain>RiskTiers`, and `EXAMPLE_<domain>ApprovalPolicy`.
 *
 * Also here: `actHuman` and `resolveActorForInstructions`, the write
 * path for a person directly issuing instructions (as opposed to
 * `act()`, which is the Plan -> Check -> Act path for a proposal).
 *
 * Also three relays -- `relayOutpatientEffectsToLabFrom`,
 * `relayOutpatientEffectsToImagingFrom` and
 * `relayOutpatientEffectsToPharmacyFrom` -- the CPOE-to-department
 * deliveries a database-backed server has to run for an order to reach the
 * lab, radiology or the pharmacy at all. The rest of the `integration/`
 * relays and adapters are not exported yet -- add each when a real caller
 * needs it, not before. No ID constructors either: a department order's id
 * is its CPOE order id.
 */

// patient
export { patientEngine } from './instructions/patient/engine.js';
export { patientInstructionValidators } from './agentic/validation/patient.js';
export { patientVerifier } from './agentic/verification/patient.js';
export { patientRiskTiers } from './agentic/risk/patient.js';
export { EXAMPLE_patientApprovalPolicy } from './agentic/identity/patient.js';
export type * from './instructions/patient/types.js';

// bed
export { bedEngine } from './instructions/bed/engine.js';
export { bedInstructionValidators } from './agentic/validation/bed.js';
export { bedVerifier } from './agentic/verification/bed.js';
export { bedRiskTiers } from './agentic/risk/bed.js';
export { EXAMPLE_bedApprovalPolicy } from './agentic/identity/bed.js';
export type * from './instructions/bed/types.js';

// lab
export { labEngine } from './instructions/lab/engine.js';
export { labInstructionValidators } from './agentic/validation/lab.js';
export { labVerifier } from './agentic/verification/lab.js';
export { labRiskTiers } from './agentic/risk/lab.js';
export { EXAMPLE_labApprovalPolicy } from './agentic/identity/lab.js';
export type * from './instructions/lab/types.js';

// pharmacy
export { pharmacyEngine } from './instructions/pharmacy/engine.js';
export { pharmacyInstructionValidators } from './agentic/validation/pharmacy.js';
export { pharmacyVerifier } from './agentic/verification/pharmacy.js';
export { pharmacyRiskTiers } from './agentic/risk/pharmacy.js';
export { EXAMPLE_pharmacyApprovalPolicy } from './agentic/identity/pharmacy.js';
export type * from './instructions/pharmacy/types.js';

// scheduling
export { schedulingEngine } from './instructions/scheduling/engine.js';
export { schedulingInstructionValidators } from './agentic/validation/scheduling.js';
export { schedulingVerifier } from './agentic/verification/scheduling.js';
export { schedulingRiskTiers } from './agentic/risk/scheduling.js';
export { EXAMPLE_schedulingApprovalPolicy } from './agentic/identity/scheduling.js';
export type * from './instructions/scheduling/types.js';

// ledger
export { ledgerEngine } from './instructions/ledger/engine.js';
export { ledgerInstructionValidators } from './agentic/validation/ledger.js';
export { ledgerVerifier } from './agentic/verification/ledger.js';
export { ledgerRiskTiers } from './agentic/risk/ledger.js';
export { EXAMPLE_ledgerApprovalPolicy } from './agentic/identity/ledger.js';
export type * from './instructions/ledger/types.js';

// imaging
export { imagingEngine } from './instructions/imaging/engine.js';
export { imagingInstructionValidators } from './agentic/validation/imaging.js';
export { imagingVerifier } from './agentic/verification/imaging.js';
export { imagingRiskTiers } from './agentic/risk/imaging.js';
export { EXAMPLE_imagingApprovalPolicy } from './agentic/identity/imaging.js';
export type * from './instructions/imaging/types.js';

// nursing
export { nursingEngine } from './instructions/nursing/engine.js';
export { nursingInstructionValidators } from './agentic/validation/nursing.js';
export { nursingVerifier } from './agentic/verification/nursing.js';
export { nursingRiskTiers } from './agentic/risk/nursing.js';
export { EXAMPLE_nursingApprovalPolicy } from './agentic/identity/nursing.js';
export type * from './instructions/nursing/types.js';

// outpatient
export { outpatientEngine } from './instructions/outpatient/engine.js';
export { outpatientInstructionValidators } from './agentic/validation/outpatient.js';
export { outpatientVerifier } from './agentic/verification/outpatient.js';
export { outpatientRiskTiers } from './agentic/risk/outpatient.js';
export { EXAMPLE_outpatientApprovalPolicy } from './agentic/identity/outpatient.js';
export type * from './instructions/outpatient/types.js';

// inpatient
export { inpatientEngine } from './instructions/inpatient/engine.js';
export { inpatientInstructionValidators } from './agentic/validation/inpatient.js';
export { inpatientVerifier } from './agentic/verification/inpatient.js';
export { inpatientRiskTiers } from './agentic/risk/inpatient.js';
export { EXAMPLE_inpatientApprovalPolicy } from './agentic/identity/inpatient.js';
export type * from './instructions/inpatient/types.js';

// emergency
export { emergencyEngine } from './instructions/emergency/engine.js';
export { emergencyInstructionValidators } from './agentic/validation/emergency.js';
export { emergencyVerifier } from './agentic/verification/emergency.js';
export { emergencyRiskTiers } from './agentic/risk/emergency.js';
export { EXAMPLE_emergencyApprovalPolicy } from './agentic/identity/emergency.js';
export type * from './instructions/emergency/types.js';

// human-initiated write path
export { actHuman, type ActHumanInput } from './human/actHuman.js';
export type {
  HumanActionAuditRecord,
  HumanActionOutcome,
} from './human/humanActionAuditRecord.js';
export { resolveActorForInstructions } from './agentic/identity/resolveActorForInstructions.js';

// outpatient -> lab, imaging and pharmacy delivery (the relays a server needs to run)
export {
  relayOutpatientEffectsToLabFrom,
  type RelayOutpatientEffectsToLabResult,
} from './integration/outboxRelayOutpatientToLab.js';
export {
  relayOutpatientEffectsToImagingFrom,
  type RelayOutpatientEffectsToImagingResult,
} from './integration/outboxRelayOutpatientToImaging.js';
export {
  relayOutpatientEffectsToPharmacyFrom,
  type RelayOutpatientEffectsToPharmacyResult,
} from './integration/outboxRelayOutpatientToPharmacy.js';
