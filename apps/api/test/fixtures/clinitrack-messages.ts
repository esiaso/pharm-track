import { randomUUID } from 'node:crypto';

/**
 * Messages shaped exactly as CliniTrack builds them (clini-track-synergyone,
 * apps/api/src/integration/fhir.ts `orderBundle` / `cancelResource`, and the
 * outbox envelope), so the tests read what CliniTrack really sends.
 */
export const SERVICE_ITEM = 'https://clinitrack.synergyone.ke/fhir/CodeSystem/service-item';

export interface FixtureItem {
  id?: string;
  code: string;
  name: string;
  quantity: number;
  dose?: string;
  route?: string;
  frequency?: string;
  durationDays?: number;
  instructions?: string;
  takeHome?: boolean;
  /** dispenseRequest.numberOfRepeatsAllowed */
  repeats?: number;
}

export function orderPlaced(opts: { items: FixtureItem[]; facilityCode?: string; encounterType?: string; priority?: string; patientId?: string; orderId?: string; messageId?: string; allergies?: Omit<FixtureAllergy, 'patientId'>[] }) {
  const orderId = opts.orderId ?? randomUUID();
  const patientId = opts.patientId ?? randomUUID();
  const encounterId = randomUUID();
  const orderedAt = new Date().toISOString();
  const items = opts.items.map((it) => ({ ...it, id: it.id ?? randomUUID() }));
  const encounterType = opts.encounterType ?? 'OUTPATIENT';
  const env = {
    messageId: opts.messageId ?? randomUUID(),
    type: 'order.placed',
    version: 1,
    sentAt: orderedAt,
    source: 'clinitrack',
    correlation: { orderId, encounterId, patientId, facilityCode: opts.facilityCode ?? 'DEMO' },
    resource: {
      resourceType: 'Bundle',
      type: 'message',
      timestamp: orderedAt,
      entry: [
        {
          resource: {
            resourceType: 'Patient',
            id: patientId,
            identifier: [{ system: 'https://clinitrack.synergyone.ke/file-number', value: 'F-000123' }],
            name: [{ family: 'Otieno', given: ['Akinyi'] }],
            gender: 'female',
            birthDate: '1986-03-14',
          },
        },
        { resource: { resourceType: 'Encounter', id: encounterId, identifier: [{ value: 'V-2026-0001' }], status: 'in-progress', class: { code: encounterType } } },
        ...(opts.allergies ?? []).map((a) => ({ resource: allergyIntolerance({ ...a, patientId }) })),
        ...items.map((it) => {
          const text = [it.dose, it.route, it.frequency, it.durationDays ? `for ${it.durationDays} days` : null, it.instructions].filter(Boolean).join(', ');
          return {
            resource: {
              resourceType: 'MedicationRequest',
              id: it.id,
              identifier: [{ system: 'https://clinitrack.synergyone.ke/order', value: 'ORD-2026-000045' }],
              status: 'active',
              intent: 'order',
              category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/medicationrequest-category', code: it.takeHome ? 'discharge' : encounterType === 'INPATIENT' ? 'inpatient' : 'outpatient' }] }],
              priority: opts.priority ?? 'routine',
              medicationCodeableConcept: { coding: [{ system: SERVICE_ITEM, code: it.code, display: it.name }], text: it.name },
              subject: { reference: `Patient/${patientId}` },
              encounter: { reference: `Encounter/${encounterId}` },
              authoredOn: orderedAt,
              requester: { display: 'Dr. Wanjiru Kamau' },
              dosageInstruction: [{ text, ...(it.route ? { route: { text: it.route } } : {}), ...(it.dose ? { doseAndRate: [{ doseQuantity: { unit: it.dose } }] } : {}) }],
              dispenseRequest: { quantity: { value: it.quantity }, ...(it.durationDays ? { expectedSupplyDuration: { value: it.durationDays, unit: 'd', system: 'http://unitsofmeasure.org', code: 'd' } } : {}), ...(it.repeats !== undefined ? { numberOfRepeatsAllowed: it.repeats } : {}) },
            },
          };
        }),
      ],
    },
  };
  return { env, orderId, patientId, encounterId, itemIds: items.map((i) => i.id) };
}

export interface FixtureAllergy {
  id: string;
  patientId: string;
  text: string;
  coding?: { system: string; code: string }[];
  category?: string;
  severity?: string;
  verification?: string;
  status?: string;
  reaction?: string;
  pharmtrackId?: string;
  updatedAt?: Date;
}

/** As CliniTrack's apps/api/src/integration/allergy.ts `companionAllergy` builds it. */
export function allergyIntolerance(a: FixtureAllergy) {
  return {
    resourceType: 'AllergyIntolerance',
    id: a.id,
    meta: { lastUpdated: (a.updatedAt ?? new Date()).toISOString() },
    identifier: [{ system: 'https://clinitrack.synergyone.ke/allergy', value: a.id }, ...(a.pharmtrackId ? [{ system: 'https://pharmtrack.synergyone.ke/allergy', value: a.pharmtrackId }] : [])],
    ...(a.verification === 'entered-in-error' ? {} : { clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: a.status ?? 'active' }] } }),
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', code: a.verification ?? 'confirmed' }] },
    type: 'allergy',
    ...(a.category ? { category: [a.category] } : {}),
    code: { ...(a.coding ? { coding: a.coding } : {}), text: a.text },
    patient: { reference: `Patient/${a.patientId}` },
    recordedDate: '2026-12-01T08:00:00.000Z',
    recorder: { display: 'Nurse Triage' },
    reaction: [{ manifestation: [{ text: a.reaction ?? 'Not recorded' }], severity: a.severity ?? 'severe' }],
  };
}

export function allergyRecorded(a: FixtureAllergy) {
  return {
    messageId: randomUUID(),
    type: 'allergy.recorded',
    version: 1,
    sentAt: new Date().toISOString(),
    source: 'clinitrack',
    correlation: { orderId: null, encounterId: null, patientId: a.patientId, facilityCode: 'DEMO' },
    resource: allergyIntolerance(a),
  };
}

export function orderCancelled(orderId: string, itemIds: string[], reason: string) {
  return {
    messageId: randomUUID(),
    type: 'order.cancelled',
    version: 1,
    sentAt: new Date().toISOString(),
    source: 'clinitrack',
    correlation: { orderId, encounterId: null, patientId: null, facilityCode: 'DEMO' },
    resource: {
      resourceType: 'Bundle',
      type: 'collection',
      entry: itemIds.map((id) => ({ resource: { resourceType: 'MedicationRequest', id, status: 'cancelled', intent: 'order', identifier: [{ value: 'ORD-2026-000045' }], note: [{ text: reason }] } })),
    },
  };
}

/**
 * What CliniTrack's inbound handler reads from a PharmTrack MedicationDispense
 * (synergy/inbound.service.ts `dispenseOf` and `refOf`), so a test can check a
 * reply is one CliniTrack can apply.
 */
export function asClinitrackReads(resource: any) {
  const ref = (resource.authorizingPrescription?.[0]?.reference ?? '') as string;
  const batch = resource.contained?.find((x: any) => x.resourceType === 'Medication')?.batch;
  return {
    resourceType: resource.resourceType,
    orderItemId: /^(?:MedicationRequest\/)?([0-9a-f-]{36})$/i.exec(ref)?.[1] ?? null,
    status: resource.status,
    quantity: resource.quantity?.value === undefined ? null : Number(resource.quantity.value),
    batchNumber: batch?.lotNumber ?? null,
    expiryDate: batch?.expirationDate ?? null,
    by: resource.performer?.[0]?.actor?.display ?? null,
    reason: resource.statusReasonCodeableConcept?.text ?? resource.note?.[0]?.text ?? null,
  };
}
