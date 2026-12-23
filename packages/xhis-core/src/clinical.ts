/**
 * `@xhis/core/clinical` -- the second, explicit public entry point
 * (`docs/CPOE_CLIENT_PLAN.md`, Decision 1b). Where `index.ts` exports only
 * domain-agnostic machinery, this file exports the 11 example clinical
 * domains (engine, validators, verifier, risk tiers, approval policy,
 * types, ID constructors) plus the human-initiated write path
 * (`actHuman`, `resolveActorForInstructions`) and the CPOE outbox relays
 * a server API needs.
 *
 * It is the *only* sanctioned way for a package outside `@xhis/core` to
 * reach any of this -- deep paths into `dist/` stay banned, and
 * `index.ts` must never re-export anything from here (both CI-checked by
 * `tests/architecture/clinicalEntryPoint.guard.test.ts`). Sibling packages
 * that are not clinical (e.g. the ops domain) have no reason to import it.
 *
 * Nothing here is new logic: every line is a re-export.
 */

// patient
export * from './instructions/patient/types.js';
export * from './instructions/patient/ids.js';
export { patientEngine } from './instructions/patient/engine.js';
export { patientInstructionValidators } from './agentic/validation/patient.js';
export { patientVerifier } from './agentic/verification/patient.js';
export { patientRiskTiers } from './agentic/risk/patient.js';
export { EXAMPLE_patientApprovalPolicy } from './agentic/identity/patient.js';

// bed
export * from './instructions/bed/types.js';
export * from './instructions/bed/ids.js';
export { bedEngine } from './instructions/bed/engine.js';
export { bedInstructionValidators } from './agentic/validation/bed.js';
export { bedVerifier } from './agentic/verification/bed.js';
export { bedRiskTiers } from './agentic/risk/bed.js';
export { EXAMPLE_bedApprovalPolicy } from './agentic/identity/bed.js';

// lab
export * from './instructions/lab/types.js';
export * from './instructions/lab/ids.js';
export { labEngine } from './instructions/lab/engine.js';
export { labInstructionValidators } from './agentic/validation/lab.js';
export { labVerifier } from './agentic/verification/lab.js';
export { labRiskTiers } from './agentic/risk/lab.js';
export { EXAMPLE_labApprovalPolicy } from './agentic/identity/lab.js';

// pharmacy
export * from './instructions/pharmacy/types.js';
export * from './instructions/pharmacy/ids.js';
export { pharmacyEngine } from './instructions/pharmacy/engine.js';
export { pharmacyInstructionValidators } from './agentic/validation/pharmacy.js';
export { pharmacyVerifier } from './agentic/verification/pharmacy.js';
export { pharmacyRiskTiers } from './agentic/risk/pharmacy.js';
export { EXAMPLE_pharmacyApprovalPolicy } from './agentic/identity/pharmacy.js';

// scheduling
export * from './instructions/scheduling/types.js';
export * from './instructions/scheduling/ids.js';
export { schedulingEngine } from './instructions/scheduling/engine.js';
export { schedulingInstructionValidators } from './agentic/validation/scheduling.js';
export { schedulingVerifier } from './agentic/verification/scheduling.js';
export { schedulingRiskTiers } from './agentic/risk/scheduling.js';
export { EXAMPLE_schedulingApprovalPolicy } from './agentic/identity/scheduling.js';

// ledger
export * from './instructions/ledger/types.js';
export * from './instructions/ledger/ids.js';
export { ledgerEngine } from './instructions/ledger/engine.js';
export { ledgerInstructionValidators } from './agentic/validation/ledger.js';
export { ledgerVerifier } from './agentic/verification/ledger.js';
export { ledgerRiskTiers } from './agentic/risk/ledger.js';
export { EXAMPLE_ledgerApprovalPolicy } from './agentic/identity/ledger.js';

// imaging
export * from './instructions/imaging/types.js';
export * from './instructions/imaging/ids.js';
export { imagingEngine } from './instructions/imaging/engine.js';
export { imagingInstructionValidators } from './agentic/validation/imaging.js';
export { imagingVerifier } from './agentic/verification/imaging.js';
export { imagingRiskTiers } from './agentic/risk/imaging.js';
export { EXAMPLE_imagingApprovalPolicy } from './agentic/identity/imaging.js';

// nursing
export * from './instructions/nursing/types.js';
export * from './instructions/nursing/ids.js';
export { nursingEngine } from './instructions/nursing/engine.js';
export { nursingInstructionValidators } from './agentic/validation/nursing.js';
export { nursingVerifier } from './agentic/verification/nursing.js';
export { nursingRiskTiers } from './agentic/risk/nursing.js';
export { EXAMPLE_nursingApprovalPolicy } from './agentic/identity/nursing.js';

// outpatient
export * from './instructions/outpatient/types.js';
export * from './instructions/outpatient/ids.js';
export { outpatientEngine } from './instructions/outpatient/engine.js';
export { outpatientInstructionValidators } from './agentic/validation/outpatient.js';
export { outpatientVerifier } from './agentic/verification/outpatient.js';
export { outpatientRiskTiers } from './agentic/risk/outpatient.js';
export { EXAMPLE_outpatientApprovalPolicy } from './agentic/identity/outpatient.js';

// inpatient
export * from './instructions/inpatient/types.js';
export * from './instructions/inpatient/ids.js';
export { inpatientEngine } from './instructions/inpatient/engine.js';
export { inpatientInstructionValidators } from './agentic/validation/inpatient.js';
export { inpatientVerifier } from './agentic/verification/inpatient.js';
export { inpatientRiskTiers } from './agentic/risk/inpatient.js';
export { EXAMPLE_inpatientApprovalPolicy } from './agentic/identity/inpatient.js';

// emergency
export * from './instructions/emergency/types.js';
export * from './instructions/emergency/ids.js';
export { emergencyEngine } from './instructions/emergency/engine.js';
export { emergencyInstructionValidators } from './agentic/validation/emergency.js';
export { emergencyVerifier } from './agentic/verification/emergency.js';
export { emergencyRiskTiers } from './agentic/risk/emergency.js';
export { EXAMPLE_emergencyApprovalPolicy } from './agentic/identity/emergency.js';

// human-initiated write path
export { actHuman, type ActHumanInput } from './human/actHuman.js';
export type { HumanActionAuditRecord, HumanActionOutcome } from './human/humanActionAuditRecord.js';
export { resolveActorForInstructions } from './agentic/identity/resolveActorForInstructions.js';

// CPOE: outpatient orders relayed into lab / imaging / pharmacy. Only the
// outbox relays are exported; the per-domain `outpatientTo*` reactors they
// are built on share names with each other and are internal to them.
export * from './integration/outboxRelayOutpatientToLab.js';
export * from './integration/outboxRelayOutpatientToImaging.js';
export * from './integration/outboxRelayOutpatientToPharmacy.js';
