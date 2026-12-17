/**
 * Sample PharmTrack rows (the seed's drugs, a prescription with refills, a
 * first fill and a substituted refill, an allergy, safety alerts, messages to
 * the patient, a monthly pharmacy return) mapped to the DHA resources. The conformance tests check them, and CI runs the HL7 validator
 * on them (src/scripts/fhir-samples.ts writes them out).
 */
import {
  DrugRow,
  FhirResource,
  fhirConfigFromEnv,
  pharmacyReturnMeasure,
  provenanceForDispense,
  provenanceForRequest,
  toAllergyIntolerance,
  toCommunication,
  toDetectedIssue,
  toMeasureReport,
  toMedication,
  toMedicationDispense,
  toMedicationRequest,
} from '../../domain/fhir';

export const cfg = fhirConfigFromEnv({ FHIR_FACILITIES: JSON.stringify({ 'FAC-1': { mfl: '13023', name: 'SynergyOne Demo Hospital' } }) });

export const metformin: DrugRow = {
  id: 'drug-met',
  hptCode: 'GE10002',
  atcCode: 'A10BA02',
  genericName: 'Metformin',
  brandNames: [] as string[],
  strength: '500 mg',
  strengthValue: '500',
  strengthUnit: 'mg',
  dosageForm: 'TABLET',
  route: 'ORAL',
  unitOfIssue: 'TABLET',
  formularyStatus: 'ACTIVE',
  controlledSchedule: 'NONE',
  hpt: { description: 'Metformin 500 mg Oral Tablet' },
  atc: { name: 'metformin' },
};
export const morphine: DrugRow = { ...metformin, id: 'drug-mor', hptCode: 'GE12856', atcCode: 'N02AA01', genericName: 'Morphine', strength: '10 mg', strengthValue: '10', controlledSchedule: 'SCHEDULE_2', hpt: { description: 'Morphine 10 mg Oral Tablet' }, atc: { name: 'morphine' } };
export const amlodeal: DrugRow = { ...metformin, id: 'drug-aml', hptCode: 'PH10348', atcCode: 'C08CA01', genericName: 'Amlodipine', brandNames: ['Amlodeal'], strength: '5 mg', strengthValue: '5', hpt: { description: 'Amlodeal 5 mg Oral Tablet' }, atc: { name: 'amlodipine' }, genericHptCode: 'GE10012' };

export const rx = { id: 'rx-1', externalId: 'CT-ORD-1001', patientId: 'PAT-1', encounterId: 'ENC-1', prescriberId: 'DR-1', facilityId: 'FAC-1', storeId: 'STORE-OPD', status: 'SIGNED', signedAt: new Date('2026-11-01T08:00:00Z'), receivedAt: new Date('2026-11-01T08:00:05Z'), priority: 'ROUTINE' };
export const item = (drug: DrugRow, over: Record<string, unknown> = {}) => ({
  id: `item-${drug.id}`,
  drugId: drug.id,
  drug,
  atcCode: drug.atcCode,
  hptCode: drug.hptCode,
  dose: '500',
  doseUnit: 'mg',
  frequency: 'BD',
  frequencyPerDay: '2',
  route: 'ORAL',
  durationDays: 30,
  quantity: '60',
  refillsAuthorised: 2,
  instructions: 'Take 1 tablet twice daily with meals',
  quantityDispensed: '60',
  refillSchedule: { refillsAuthorised: 2, refillsUsed: 0, earliestRefillDate: new Date('2026-11-27T00:00:00Z'), expiresAt: new Date('2027-05-01T00:00:00Z') },
  ...over,
});
export const order = { id: 'o1', kind: 'INITIAL', fillSequence: 0, facilityId: 'FAC-1', storeId: 'STORE-OPD', status: 'DISPENSED', verifiedBy: 'u-pharm-2', verifiedAt: new Date('2026-11-01T08:20:00Z') };
export const line = (drug: DrugRow, over: Record<string, unknown> = {}) => ({
  id: `line-${drug.id}`,
  prescriptionItemId: `item-${drug.id}`,
  drugId: drug.id,
  drug,
  atcCode: drug.atcCode,
  hptCode: drug.hptCode,
  quantity: '60',
  quantityReturned: '0',
  batchNumber: 'B1',
  expiryDate: new Date('2028-01-31T00:00:00Z'),
  dispensedBy: 'u-pharm-1',
  dispensedAt: new Date('2026-11-01T08:30:00Z'),
  ...over,
});
export const allergy = { id: 'a1', patientId: 'PAT-1', agentType: 'DRUG', drugId: metformin.id, drug: metformin, atcPrefix: null, agentText: 'Metformin', reaction: 'Rash', severity: 'MODERATE', verificationStatus: 'CONFIRMED', status: 'ACTIVE', source: 'CLINITRACK', recordedBy: 'DR-1', recordedAt: new Date('2026-10-01T00:00:00Z') };

export const alert = {
  id: 'alert-1',
  prescriptionItemId: 'item-drug-met',
  patientId: 'PAT-1',
  stage: 'PRESCRIBING',
  type: 'INTERACTION',
  severity: 'WARNING',
  message: 'Metformin with iodinated contrast: risk of lactic acidosis. Withhold metformin for 48 hours after contrast.',
  ruleRef: 'INT-0042',
  ruleSource: 'Starter knowledge 2026-12',
  raisedAt: new Date('2026-11-01T07:59:00Z'),
};
export const message = {
  id: 'msg-1',
  patientId: 'PAT-1',
  facilityId: 'FAC-1',
  channel: 'SMS',
  purpose: 'REFILL_DUE',
  body: 'Your metformin refill is due on 1 Dec. Please collect it at SynergyOne Demo Hospital pharmacy.',
  status: 'DELIVERED',
  sentAt: new Date('2026-11-29T06:00:00Z'),
  deliveredAt: new Date('2026-11-29T06:00:07Z'),
  about: ['MedicationRequest/item-drug-met'],
};
export const pharmacyReturn = {
  id: 'run-2026-11',
  kind: 'PHARMACY_RETURN',
  facilityId: 'FAC-1',
  period: '2026-11',
  version: 2,
  status: 'SUBMITTED',
  amendsId: 'run-2026-11-v1',
  generatedAt: new Date('2026-12-02T06:00:00Z'),
  submittedAt: new Date('2026-12-02T06:10:00Z'),
  summary: { dispenseLines: 412, products: 2, quantity: 9120, value: 45600, ddds: 4560, antimicrobialDdds: 210, refillsDispensed: 37, adrsReported: 2 },
  data: {
    codeSystems: { PPB_HPT: 'PPB-HPT-2026-10-16' },
    consumption: [
      { hptCode: 'GE10002', atcCode: 'A10BA02', genericName: 'Metformin', strength: '500 mg', unitOfIssue: 'TABLET', quantity: 8700, refillQuantity: 3000, value: 43500, ddds: 2175, antimicrobial: false },
      { hptCode: 'GE10160', atcCode: 'J01CA04', genericName: 'Amoxicillin', strength: '500 mg', unitOfIssue: 'CAPSULE', quantity: 420, refillQuantity: 0, value: 2100, ddds: 210, antimicrobial: true },
    ],
    antimicrobials: [{ atcClass: 'J01CA', quantity: 420, ddds: 210, productsWithoutDdd: 0 }],
    refills: { schedulesStarted: 20, refillsDispensed: 37, overdueNow: 4 },
    adrs: [
      { seriousness: 'NON_SERIOUS', count: 1 },
      { seriousness: 'SERIOUS_HOSPITALISATION', count: 1 },
    ],
  },
};

/** Every sample, named for the file CI writes it to. */
export function sampleResources(): { name: string; resource: FhirResource }[] {
  const refill = { ...order, kind: 'REFILL', fillSequence: 1, collectionNotice: { channel: 'SMS', status: 'DELIVERED', sentAt: new Date('2026-12-01T08:00:00Z') } };
  return [
    { name: 'Medication-generic', resource: toMedication(cfg, metformin) },
    { name: 'Medication-controlled', resource: toMedication(cfg, morphine) },
    { name: 'Medication-branded', resource: toMedication(cfg, amlodeal) },
    { name: 'MedicationRequest-refills', resource: toMedicationRequest(cfg, rx, item(metformin)) },
    { name: 'MedicationRequest-controlled', resource: toMedicationRequest(cfg, rx, item(morphine, { refillsAuthorised: 0, refillSchedule: null, dose: '10', frequency: 'Q6H', frequencyPerDay: '4' })) },
    { name: 'MedicationRequest-branded', resource: toMedicationRequest(cfg, rx, item(amlodeal, { frequency: 'as directed', frequencyPerDay: '0.5' })) },
    { name: 'MedicationDispense-first-fill', resource: toMedicationDispense(cfg, rx, order, line(metformin), item(metformin)) },
    { name: 'MedicationDispense-refill-substituted', resource: toMedicationDispense(cfg, rx, refill, line(amlodeal, { substitutedFromDrugId: 'drug-x', substitutionNote: 'Prescribed brand out of stock' }), item(amlodeal)) },
    { name: 'AllergyIntolerance-drug', resource: toAllergyIntolerance(cfg, allergy) },
    { name: 'Provenance-prescribed', resource: provenanceForRequest(cfg, rx, item(metformin)) },
    { name: 'Provenance-dispensed', resource: provenanceForDispense(cfg, rx, order, line(metformin)) },
    { name: 'DetectedIssue-interaction', resource: toDetectedIssue(cfg, alert) },
    {
      name: 'DetectedIssue-hard-stop-overridden',
      resource: toDetectedIssue(cfg, { ...alert, id: 'alert-2', stage: 'VERIFICATION', type: 'ALLERGY', severity: 'HARD_STOP', message: 'Recorded allergy to penicillins', overriddenBy: 'u-pharm-2', overrideReason: 'Tolerated amoxicillin in 2025', overrideAuthorisedBy: 'DR-9' }),
    },
    { name: 'DetectedIssue-formulary', resource: toDetectedIssue(cfg, { ...alert, id: 'alert-3', type: 'FORMULARY', severity: 'INFO', message: 'Not on the facility formulary', ruleRef: null, ruleSource: null }) },
    { name: 'Communication-refill-due', resource: toCommunication(cfg, message) },
    { name: 'Communication-not-sent', resource: toCommunication(cfg, { ...message, id: 'msg-2', purpose: 'READY_FOR_COLLECTION', status: 'SKIPPED_NO_CONSENT', sentAt: null, deliveredAt: null, about: ['MedicationDispense/line-drug-met'] }) },
    { name: 'Measure-pharmacy-return', resource: pharmacyReturnMeasure() },
    { name: 'MeasureReport-pharmacy-return', resource: toMeasureReport(cfg, pharmacyReturn) },
  ];
}
