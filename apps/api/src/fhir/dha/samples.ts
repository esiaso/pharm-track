/**
 * Sample PharmTrack rows (the seed's drugs, a prescription with refills, a
 * first fill and a substituted refill, an allergy) mapped to the DHA
 * resources. The conformance tests check them, and CI runs the HL7 validator
 * on them (src/scripts/fhir-samples.ts writes them out).
 */
import {
  DrugRow,
  FhirResource,
  fhirConfigFromEnv,
  provenanceForDispense,
  provenanceForRequest,
  toAllergyIntolerance,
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
  ];
}
