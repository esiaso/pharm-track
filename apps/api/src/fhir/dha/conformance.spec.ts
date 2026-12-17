import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toAllergyIntolerance, toCommunication, toDetectedIssue, toMeasureReport, toMedicationRequest } from '../../domain/fhir';
import { ConformanceChecker, IgPackage } from './conformance';
import { DHA_PROFILE } from './dha';
import { alert, allergy, cfg, item, message, metformin, pharmacyReturn, rx, sampleResources } from './samples';

/**
 * PharmTrack's FHIR resources against the vendored Kenya DHA guides: Kenya
 * Core (fhir/ke-core) and ePrescription (fhir/ke-erx). The guides' own
 * examples check the checker.
 */
const FHIR_DIR = join(__dirname, '..', '..', '..', 'fhir');
const checker = new ConformanceChecker(new IgPackage([join(FHIR_DIR, 'ke-core'), join(FHIR_DIR, 'ke-erx')]));
const PROFILES: string[] = Object.values(DHA_PROFILE);
const examples = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, r: JSON.parse(readFileSync(join(dir, f), 'utf8')) }))
    .filter(({ r }) => PROFILES.includes(String(r.meta?.profile?.[0] ?? '').split('|')[0]));

describe('Kenya DHA conformance', () => {
  it('accepts every valid example in the ePrescription guide', () => {
    const all = examples(join(FHIR_DIR, 'ke-erx-examples'));
    expect(all.length).toBeGreaterThanOrEqual(8);
    for (const { f, r } of all) expect({ f, issues: checker.check(r) }).toEqual({ f, issues: [] });
  });

  it('accepts every Kenya Core example for a profile PharmTrack uses', () => {
    const all = examples(join(FHIR_DIR, 'ke-core-examples'));
    expect(all.map(({ r }) => r.resourceType).sort()).toEqual(['Communication', 'DetectedIssue', 'Measure', 'MeasureReport']);
    for (const { f, r } of all) expect({ f, issues: checker.check(r) }).toEqual({ f, issues: [] });
  });

  it('declares exactly one profile per resource (Kenya Core fixes meta.profile to its own)', () => {
    for (const { name, resource } of sampleResources()) expect({ name, profile: (resource.meta as { profile: string[] }).profile }).toEqual({ name, profile: [expect.any(String)] });
    const twice = { ...toAllergyIntolerance(cfg, allergy), meta: { profile: [DHA_PROFILE.AllergyIntolerance, 'https://fhir.dha.go.ke/erx/StructureDefinition/ke-allergy-intolerance'] } };
    expect(checker.check(twice).map((i) => i.path)).toContain('AllergyIntolerance.meta.profile[1]');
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

  it('AllergyIntolerance statuses carry the DHA code and the HL7 code', () => {
    const a = toAllergyIntolerance(cfg, allergy) as any;
    expect(a.clinicalStatus.coding.map((c: any) => c.code)).toEqual(['ACTIVE', 'active']);
    expect(a.verificationStatus.coding.map((c: any) => c.code)).toEqual(['CONFIRMED', 'confirmed']);
    const broken = { ...a, clinicalStatus: { coding: [a.clinicalStatus.coding[1]] } };
    expect(checker.check(broken).map((i) => i.path)).toEqual(['AllergyIntolerance.clinicalStatus']);
  });

  it('every alert type, severity and stage conforms', () => {
    for (const type of ['ALLERGY', 'INTERACTION', 'CONTRAINDICATION', 'DUPLICATE_THERAPY', 'DOSE_LIMIT', 'PREGNANCY', 'LACTATION', 'FORMULARY', 'EARLY_REFILL'])
      for (const severity of ['INFO', 'WARNING', 'HARD_STOP'])
        for (const stage of ['PRESCRIBING', 'VERIFICATION']) expect({ type, issues: checker.check(toDetectedIssue(cfg, { ...alert, type, severity, stage, overriddenBy: 'u-1' })) }).toEqual({ type, issues: [] });
  });

  it('every message purpose and status conforms', () => {
    for (const purpose of ['REFILL_REMINDER', 'REFILL_DUE', 'REFILL_OVERDUE', 'READY_FOR_COLLECTION'])
      for (const status of ['QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED_NO_CONSENT'])
        expect({ purpose, status, issues: checker.check(toCommunication(cfg, { ...message, purpose, status, facilityId: null, about: [] })) }).toEqual({ purpose, status, issues: [] });
  });

  it('a draft return, and a month with no dispensing, conform', () => {
    expect(checker.check(toMeasureReport(cfg, { ...pharmacyReturn, status: 'DRAFT', submittedAt: null, amendsId: null }))).toEqual([]);
    const empty = { ...pharmacyReturn, summary: { dispenseLines: 0, products: 0, quantity: 0, value: 0, ddds: 0, antimicrobialDdds: 0, refillsDispensed: 0, adrsReported: 0 }, data: { consumption: [], antimicrobials: [], adrs: [] } };
    expect(checker.check(toMeasureReport(cfg, empty))).toEqual([]);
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
