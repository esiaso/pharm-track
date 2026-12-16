import {
  capabilityStatement,
  compact,
  fhirConfigFromEnv,
  parseDateParam,
  parsePatientParam,
  parseReference,
  parseToken,
  searchBundle,
  toAdverseEvent,
  toAllergyIntolerance,
  toMedication,
  toMedicationDispense,
  toMedicationRequest,
} from './fhir';

const cfg = fhirConfigFromEnv({});
const drug = {
  id: 'drug-1',
  hptCode: 'HPT-AMOX-500',
  atcCode: 'J01CA04',
  genericName: 'Amoxicillin',
  brandNames: ['Amoxil'],
  strength: '500 mg',
  strengthValue: '500',
  strengthUnit: 'mg',
  dosageForm: 'CAPSULE',
  route: 'ORAL',
  unitOfIssue: 'CAPSULE',
  formularyStatus: 'ACTIVE',
};
const rx = { id: 'rx-1', externalId: 'CT-RX-1', patientId: 'PAT-1', encounterId: 'ENC-1', prescriberId: 'DR-1', facilityId: 'FAC-1', status: 'SIGNED', signedAt: new Date('2026-11-01T08:00:00Z') };
const item = {
  id: 'item-1',
  drugId: 'drug-1',
  drug,
  atcCode: 'J01CA04',
  hptCode: 'HPT-AMOX-500',
  dose: '500',
  doseUnit: 'mg',
  frequency: 'TDS',
  frequencyPerDay: '3',
  route: 'ORAL',
  durationDays: 7,
  quantity: '21',
  refillsAuthorised: 1,
  instructions: null,
  quantityDispensed: '21',
};

describe('FHIR mappings', () => {
  it('maps a drug to Medication with HPT and ATC codings', () => {
    const m = toMedication(cfg, drug) as any;
    expect(m.code.coding).toEqual([
      { system: 'urn:synergyone:codesystem:ppb-hpt', code: 'HPT-AMOX-500', display: 'Amoxicillin 500 mg' },
    ]);
    expect(m.status).toBe('active');
    expect(m.ingredient[0].strength).toEqual({
      numerator: { value: 500, unit: 'mg', system: 'http://unitsofmeasure.org', code: 'mg' },
      denominator: { value: 1, unit: 'capsule', system: 'http://unitsofmeasure.org', code: '1' },
    });
    expect(toMedication(cfg, { ...drug, formularyStatus: 'DISCONTINUED' }).status).toBe('inactive');
  });

  it('codes a drug with the DHA generic product, form, ingredient and schedule', () => {
    const m = toMedication(cfg, { ...drug, hptCode: 'GE10160', hpt: { description: 'Amoxicillin 500 mg Oral Capsule' }, atc: { name: 'amoxicillin' }, controlledSchedule: 'NONE' }) as any;
    expect(m.meta.profile).toEqual(['https://fhir.dha.go.ke/erx/StructureDefinition/ke-medication']);
    expect(m.identifier).toEqual([{ system: 'https://ilm-hie.dha.go.ke/fhir/NamingSystem/medication-identifier', value: 'GE10160' }]);
    expect(m.code.coding).toEqual([
      { system: 'https://fhir.dha.go.ke/terminology/CodeSystem/generic-products-cs', code: 'GE10160', display: 'Amoxicillin 500 mg Oral Capsule' },
      { system: 'http://www.whocc.no/atc', code: 'J01CA04', display: 'amoxicillin' },
    ]);
    expect(m.form.coding[0]).toMatchObject({ code: 'DF10037' });
    expect(m.ingredient[0].itemCodeableConcept.coding[0]).toMatchObject({ system: 'https://fhir.dha.go.ke/terminology/CodeSystem/active-components-cs', display: 'Amoxicillin' });
    expect(m.extension.find((e: any) => e.url.endsWith('controlled-substance-schedule')).extension).toEqual([{ url: 'isControlled', valueBoolean: false }]);
    // A branded product carries the generic code of its substitution group first.
    const b = toMedication(cfg, { ...drug, hptCode: 'PH10348', genericHptCode: 'GE10012', genericName: 'Amlodipine', strength: '5 mg', controlledSchedule: 'SCHEDULE_2' }) as any;
    expect(b.code.coding.map((c: any) => c.code)).toEqual(['GE10012', 'PH10348']);
    expect(b.extension.find((e: any) => e.url.endsWith('controlled-substance-schedule')).extension[1].valueCodeableConcept.coding[0].code).toBe('schedule-II');
  });

  it('maps a prescription item to MedicationRequest; status follows quantities and refills', () => {
    const r = toMedicationRequest(cfg, rx, item) as any;
    expect(r).toMatchObject({
      status: 'active', // one refill still to come
      intent: 'order',
      subject: { reference: 'Patient/PAT-1', identifier: { value: 'PAT-1' } },
      groupIdentifier: { value: 'CT-RX-1' },
      requester: { type: 'Practitioner', identifier: { value: 'DR-1' } },
      dispenseRequest: { numberOfRepeatsAllowed: 1, quantity: { value: 21, unit: 'capsule' } },
    });
    expect(r.dosageInstruction[0].timing.repeat).toMatchObject({ frequency: 3, period: 1, periodUnit: 'd' });
    expect(r.dosageInstruction[0].timing.code.coding[0].code).toBe('TID');
    expect(r.dosageInstruction[0].route.coding[0]).toMatchObject({ code: 'RT10025', display: 'Oral' });
    expect(r.meta.profile).toEqual(['https://fhir.dha.go.ke/erx/StructureDefinition/ke-medication-request']);
    expect(r.identifier[0]).toEqual({ system: 'https://ilm-hie.dha.go.ke/fhir/NamingSystem/prescription-identifier', value: 'CT-RX-1' });
    expect(r.category[0].coding[0].code).toBe('outpatient');
    expect(r.medicationCodeableConcept.text).toBe('Amoxicillin 500 mg');
    expect(r.medicationReference).toBeUndefined();
    expect(r.extension[0]).toEqual({ url: 'https://fhir.dha.go.ke/erx/StructureDefinition/refill-authorization', extension: [{ url: 'authorizedRefills', valueUnsignedInt: 1 }] });
    expect(toMedicationRequest(cfg, rx, { ...item, cancelledAt: new Date() }).status).toBe('stopped');
    expect(toMedicationRequest(cfg, rx, { ...item, cancelledAt: new Date(), quantityDispensed: '0' }).status).toBe('cancelled');
    expect(toMedicationRequest(cfg, rx, { ...item, quantityDispensed: '42' }).status).toBe('completed');
    expect(toMedicationRequest(cfg, { ...rx, status: 'CANCELLED' }, item).status).toBe('cancelled');
  });

  it('uses absolute patient references when the CliniTrack FHIR base is set', () => {
    const c = fhirConfigFromEnv({ FHIR_CLINITRACK_BASE: 'https://clinitrack.example/fhir/' });
    expect((toMedicationRequest(c, rx, item) as any).subject.reference).toBe('https://clinitrack.example/fhir/Patient/PAT-1');
  });

  it('maps a dispense line to MedicationDispense with batch, refill type and substitution', () => {
    const line = {
      id: 'line-1',
      prescriptionItemId: 'item-1',
      drugId: 'drug-1',
      drug,
      substitutedFromDrugId: 'drug-0',
      substitutionNote: 'Brand out of stock',
      atcCode: 'J01CA04',
      hptCode: 'HPT-AMOX-500',
      quantity: '21',
      quantityReturned: '3',
      batchNumber: 'B1',
      expiryDate: new Date('2028-01-31T00:00:00Z'),
      dispensedBy: 'u-pharm-1',
      dispensedAt: new Date('2026-11-01T09:00:00Z'),
    };
    const c = fhirConfigFromEnv({ FHIR_FACILITIES: '{"FAC-1":"13023"}' });
    const notice = { channel: 'SMS', status: 'SENT', sentAt: new Date('2026-11-01T09:05:00Z') };
    const d = toMedicationDispense(c, rx, { id: 'o1', kind: 'REFILL', fillSequence: 1, facilityId: 'FAC-1', storeId: 'S1', status: 'DISPENSED', collectionNotice: notice }, line, item) as any;
    expect(d.medicationCodeableConcept.coding[0].code).toBe('HPT-AMOX-500');
    expect(d.type.coding[0].code).toBe('RF');
    expect(d.authorizingPrescription).toEqual([{ reference: 'MedicationRequest/item-1' }]);
    expect(d.substitution).toMatchObject({ wasSubstituted: true, reason: [{ coding: [{ code: 'OS' }], text: 'Brand out of stock' }] });
    expect(d.note).toEqual([{ text: 'Batch B1, expires 2028-01-31' }, { text: '3 returned to the pharmacy' }]);
    expect(d.status).toBe('completed');
    expect(d.performer[0].actor).toEqual({ type: 'Organization', identifier: { system: 'https://ilm-hie.dha.go.ke/fhir/NamingSystem/facility-code', value: '13023' } });
    expect(d.location).toEqual({ type: 'Location', identifier: { system: 'https://ilm-hie.dha.go.ke/fhir/NamingSystem/location-code', value: 'S1' } });
    expect(d.extension).toEqual([
      {
        url: 'https://fhir.dha.go.ke/erx/StructureDefinition/dispense-notification',
        extension: [
          { url: 'notificationSent', valueBoolean: true },
          { url: 'notificationChannel', valueCodeableConcept: { text: 'SMS' } },
          { url: 'notifiedOn', valueDateTime: '2026-11-01T09:05:00.000Z' },
        ],
      },
    ]);
    // A substitution reason PharmTrack cannot code stays a note.
    const free = toMedicationDispense(cfg, rx, { id: 'o1', kind: 'INITIAL', fillSequence: 0, facilityId: 'FAC-1', storeId: 'S1', status: 'DISPENSED' }, { ...line, substitutionNote: 'Patient preference' }, item) as any;
    expect(free.substitution.reason).toBeUndefined();
    expect(free.note).toContainEqual({ text: 'Substituted: Patient preference' });
  });

  it('maps allergies, including entered-in-error without a clinical status', () => {
    const base = { id: 'a1', patientId: 'PAT-1', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', reaction: 'Rash', severity: 'LIFE_THREATENING', verificationStatus: 'CONFIRMED', status: 'ACTIVE', source: 'CLINITRACK', recordedBy: 'DR-1', recordedAt: new Date() };
    const a = toAllergyIntolerance(cfg, base) as any;
    expect(a).toMatchObject({ criticality: 'high', category: ['medication'], code: { coding: [{ system: 'http://www.whocc.no/atc', code: 'J01C' }], text: 'Penicillins' } });
    expect(a.clinicalStatus.coding[0].code).toBe('active');
    expect(a.verificationStatus.coding[0].code).toBe('confirmed');
    expect(a.reaction[0]).toMatchObject({ manifestation: [{ coding: [{ code: 'RASH' }], text: 'Rash' }], severity: 'severe', substance: { text: 'Penicillins' } });
    const e = toAllergyIntolerance(cfg, { ...base, status: 'ENTERED_IN_ERROR' }) as any;
    expect(e.clinicalStatus).toBeUndefined();
    expect(e.verificationStatus.coding[0].code).toBe('entered-in-error');
    expect((toAllergyIntolerance(cfg, { ...base, agentType: 'NON_DRUG', atcPrefix: null, agentText: 'Latex' }) as any).category).toEqual(['environment']);
  });

  it('maps an ADR to AdverseEvent with seriousness, outcome and WHO-UMC causality', () => {
    const r = toAdverseEvent(cfg, {
      id: 'adr-1', patientId: 'PAT-1', drugId: 'drug-1', drug, onsetDate: new Date('2026-11-02T00:00:00Z'), description: 'Urticaria after second dose',
      seriousness: 'SERIOUS_HOSPITALISATION', causality: 'PROBABLE', outcome: 'RECOVERING', reportedBy: 'u-pharm-1', reportedAt: new Date(), ppbReportStatus: 'SUBMITTED', ppbReference: 'PPB-123',
    }) as any;
    expect(r.seriousness.coding[0].code).toBe('serious');
    expect(r.outcome.coding[0].code).toBe('recovering');
    expect(r.suspectEntity[0].causality[0].assessment.coding[0].code).toBe('Probably-Likely');
    expect(r.identifier).toEqual({ system: 'urn:synergyone:ppb:pv-report', value: 'PPB-123' });
  });

  it('builds search bundles and a capability statement', () => {
    const b = searchBundle('https://x/fhir', 'https://x/fhir/Medication?_count=1', [toMedication(cfg, drug)], 2, 'https://x/fhir/Medication?_offset=1') as any;
    expect(b).toMatchObject({ resourceType: 'Bundle', type: 'searchset', total: 2 });
    expect(b.entry[0].fullUrl).toBe('https://x/fhir/Medication/drug-1');
    expect(b.link.map((l: any) => l.relation)).toEqual(['self', 'next']);
    const cs = capabilityStatement('https://x/fhir', '1.0') as any;
    expect(cs.fhirVersion).toBe('4.0.1');
    expect(cs.rest[0].resource.map((r: any) => r.type)).toEqual(['Medication', 'MedicationRequest', 'MedicationDispense', 'AllergyIntolerance', 'AdverseEvent', 'Provenance']);
    expect(cs.implementationGuide).toEqual(['https://fhir.dha.go.ke/erx/ImplementationGuide/ke.fhir.eprescription']);
    expect(cs.rest[0].resource[1].supportedProfile).toEqual(['https://fhir.dha.go.ke/erx/StructureDefinition/ke-medication-request']);
    expect(cs.rest[0].resource[4].supportedProfile).toBeUndefined();
  });

  it('parses references and tokens', () => {
    expect(parsePatientParam('PAT-1')).toBe('PAT-1');
    expect(parsePatientParam('Patient/PAT-1')).toBe('PAT-1');
    expect(parsePatientParam('https://ct/fhir/Patient/PAT%201')).toBe('PAT 1');
    expect(parseToken('http://www.whocc.no/atc|J01CA04')).toEqual({ system: 'http://www.whocc.no/atc', code: 'J01CA04' });
    expect(parseToken('J01CA04')).toEqual({ code: 'J01CA04' });
    expect(compact({ a: undefined, b: [], c: [undefined], d: { e: 1 }, f: { g: undefined } })).toEqual({ d: { e: 1 } });
    expect(parseReference('https://x/fhir/MedicationRequest/abc', 'MedicationRequest')).toBe('abc');
    expect(parseDateParam('2026-11-01')).toEqual({ gte: new Date('2026-11-01T00:00:00Z'), lt: new Date('2026-11-02T00:00:00Z') });
    expect(parseDateParam('ge2026-11')).toEqual({ gte: new Date('2026-11-01T00:00:00Z') });
    expect(parseDateParam('lt2026')).toEqual({ lt: new Date('2026-01-01T00:00:00Z') });
    expect(() => parseDateParam('yesterday')).toThrow();
  });
});
