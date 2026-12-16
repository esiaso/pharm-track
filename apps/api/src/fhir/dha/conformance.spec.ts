import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toAllergyIntolerance, toMedicationRequest } from '../../domain/fhir';
import { ConformanceChecker, IgPackage } from './conformance';
import { DHA_PROFILE } from './dha';
import { allergy, cfg, item, metformin, rx, sampleResources } from './samples';

/**
 * PharmTrack's FHIR resources against the vendored Kenya DHA ePrescription
 * guide (fhir/ke-erx). The guide's own examples check the checker.
 */
const FHIR_DIR = join(__dirname, '..', '..', '..', 'fhir');
const checker = new ConformanceChecker(new IgPackage(join(FHIR_DIR, 'ke-erx')));
const examples = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, r: JSON.parse(readFileSync(join(dir, f), 'utf8')) }))
    .filter(({ r }) => Object.values(DHA_PROFILE).includes(r.meta?.profile?.[0]));

describe('Kenya DHA ePrescription conformance', () => {
  it('accepts every valid example in the guide', () => {
    const all = examples(join(FHIR_DIR, 'ke-erx-examples'));
    expect(all.length).toBeGreaterThanOrEqual(8);
    for (const { f, r } of all) expect({ f, issues: checker.check(r) }).toEqual({ f, issues: [] });
  });

  it('rejects every invalid example in the guide', () => {
    const all = examples(join(FHIR_DIR, 'ke-erx-examples', 'invalid'));
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const { f, r } of all) expect({ f, rejected: checker.check(r).length > 0 }).toEqual({ f, rejected: true });
  });

  it.each(sampleResources().map((x) => [x.name, x.resource] as const))('%s conforms', (_name, resource) => {
    expect(checker.check(resource)).toEqual([]);
  });

  it('an allergy with no reaction conforms', () => {
    expect(checker.check(toAllergyIntolerance(cfg, { ...allergy, reaction: null }))).toEqual([]);
  });

  it('AllergyIntolerance: the known gaps are only the ones documented', () => {
    // A drug class (ATC prefix) has no DHA active-component code.
    const cls = checker.check(toAllergyIntolerance(cfg, { ...allergy, agentType: 'DRUG_CLASS', drug: null, drugId: null, atcPrefix: 'J01C', agentText: 'Penicillins' }));
    expect(cls.map((i) => i.path)).toEqual(['AllergyIntolerance.code', 'AllergyIntolerance.reaction[0].substance']);
    // entered-in-error records have no clinical status (FHIR invariant ait-2 wins over the profile).
    const eie = checker.check(toAllergyIntolerance(cfg, { ...allergy, status: 'ENTERED_IN_ERROR' }));
    expect(eie).toEqual([{ path: 'AllergyIntolerance.clinicalStatus', message: 'is required (min 1)' }]);
  });

  it('catches what PharmTrack could get wrong', () => {
    const mr = toMedicationRequest(cfg, rx, item(metformin)) as any;
    const broken = { ...mr, medicationReference: { reference: 'Medication/x' }, category: undefined, dosageInstruction: [{ ...mr.dosageInstruction[0], route: { coding: [{ system: 'http://snomed.info/sct', code: '26643006' }] } }] };
    delete broken.medicationCodeableConcept;
    const issues = checker.check(broken).map((i) => i.path);
    expect(issues).toEqual(expect.arrayContaining(['MedicationRequest.category', 'MedicationRequest.medicationReference', 'MedicationRequest.dosageInstruction[0].route']));
    const ext = { ...mr, extension: [{ url: 'https://fhir.dha.go.ke/erx/StructureDefinition/refill-authorization', extension: [{ url: 'remainingRefills', valueString: '2' }] }] };
    expect(checker.check(ext).map((i) => i.message)).toEqual(expect.arrayContaining(['authorizedRefills is required']));
  });
});
