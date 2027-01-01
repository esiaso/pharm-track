/**
 * CliniTrack's SynergyOne companion protocol, as CliniTrack implements it
 * (clini-track-synergyone, docs/synergyone-integration.md). Pure functions:
 * reading CliniTrack's FHIR R4 order messages, and building the
 * MedicationDispense replies CliniTrack accepts. No database, no network.
 *
 * - In:  `order.placed` (a message Bundle: Patient, Encounter, the patient's
 *        allergies, one MedicationRequest per order item) and `order.cancelled`
 *        (a collection of the cancelled MedicationRequests).
 * - Both ways: `allergy.recorded` (see allergy-messages.ts).
 * - Out: `medication.dispensed`, `medication.not-dispensed`, `medication.returned`
 *        (each a MedicationDispense naming `MedicationRequest/<order item id>`),
 *        and `adverse-event.reported` (an AdverseEvent naming the order item in
 *        the `prescription` extension, as AdverseEvent has no request element).
 */

export interface SynergyEnvelope {
  messageId: string;
  type: string;
  version: number;
  sentAt: string;
  source: string;
  correlation: { orderId?: string | null; encounterId?: string | null; patientId?: string | null; facilityCode?: string | null };
  resource: Record<string, unknown>;
}

/** A message PharmTrack will not apply. CliniTrack keeps it and applies a corrected resend under the same id. */
export class MessageRefused extends Error {}

export interface Coding {
  system?: string;
  code?: string;
  display?: string;
}

export interface OrderLine {
  /** CliniTrack's order item id (the MedicationRequest id). */
  ref: string;
  codings: Coding[];
  name: string;
  quantity: number;
  category: 'outpatient' | 'inpatient' | 'discharge' | 'community';
  dose?: { value: number; unit: string };
  frequency?: { code: string; perDay: number };
  route?: string;
  durationDays?: number;
  /** Repeats the prescriber allowed (dispenseRequest.numberOfRepeatsAllowed); 0 when not sent. */
  refills: number;
  /** Dosage text and notes, kept as the instructions. */
  instructions?: string;
}

export interface PlacedOrder {
  orderId: string;
  orderNumber?: string;
  facilityCode: string;
  patient: { id: string; birthDate?: string; gender?: string; fileNumber?: string; name?: string };
  /** When CliniTrack sent the order, so an older message does not replace newer patient details. */
  sentAt: Date;
  encounterId: string;
  priority: 'ROUTINE' | 'URGENT' | 'STAT';
  authoredOn: string;
  prescriber: string;
  lines: OrderLine[];
  /** The patient's AllergyIntolerance resources, as sent. */
  allergies: Record<string, unknown>[];
}

export const SERVICE_ITEM_SYSTEM = 'https://clinitrack.synergyone.ke/fhir/CodeSystem/service-item';
/**
 * A coding in these systems is read as a PPB HPT code directly. The Kenya DHA
 * generic products code system (ePrescription guide) uses the PPB generic (GE)
 * codes, so a CliniTrack order coded with it needs no mapping.
 */
export const HPT_SYSTEMS = [
  'https://pharmtrack.synergyone.ke/fhir/CodeSystem/ppb-hpt',
  'urn:ppb:hpt',
  'https://fhir.dha.go.ke/CodeSystem/ppb-hpt',
  'https://fhir.dha.go.ke/terminology/CodeSystem/generic-products-cs',
];

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Checks the envelope's shape; throws MessageRefused with the reason. */
export function readEnvelope(body: unknown): SynergyEnvelope {
  const e = body as Partial<SynergyEnvelope> | null;
  if (!e || typeof e !== 'object') throw new MessageRefused('The body must be a message envelope.');
  if (!str(e.messageId) || e.messageId!.length > 200) throw new MessageRefused('messageId is required (at most 200 characters).');
  if (!str(e.type)) throw new MessageRefused('type is required.');
  if (!e.resource || typeof e.resource !== 'object') throw new MessageRefused('resource is required.');
  return { version: 1, sentAt: new Date().toISOString(), source: 'clinitrack', correlation: {}, ...e } as SynergyEnvelope;
}

const PRIORITY: Record<string, PlacedOrder['priority']> = { routine: 'ROUTINE', urgent: 'URGENT', asap: 'URGENT', stat: 'STAT' };

/** Administrations per day for the frequency codes Kenyan prescribers write. */
const PER_DAY: Record<string, number> = {
  OD: 1, QD: 1, DAILY: 1, MANE: 1, NOCTE: 1, ON: 1, STAT: 1, PRN: 1, ONCE: 1, 'ONCE DAILY': 1,
  BD: 2, BID: 2, 'TWICE DAILY': 2,
  TDS: 3, TID: 3, 'THREE TIMES DAILY': 3,
  QDS: 4, QID: 4, 'FOUR TIMES DAILY': 4,
};

/** The frequency in a dosage text: a code (BD, TDS, Q8H…) or "1x3" (once, three times a day). */
export function parseFrequency(text: string): { code: string; perDay: number } | undefined {
  const t = ` ${text.toUpperCase()} `;
  const q = /[\s,(](Q(\d{1,2})H)[\s,.)]/.exec(t);
  if (q && Number(q[2]) > 0) return { code: q[1], perDay: Math.round((24 / Number(q[2])) * 100) / 100 };
  const x = /[\s,(](\d+(?:\.\d+)?)\s*[X×]\s*(\d)[\s,.)]/.exec(t);
  if (x) return { code: `${x[1]}x${x[2]}`, perDay: Number(x[2]) };
  // Longest first, so "TWICE DAILY" wins over "DAILY".
  for (const code of Object.keys(PER_DAY).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`[\\s,(]${code}[\\s,.)]`).test(t)) return { code, perDay: PER_DAY[code] };
  }
  return undefined;
}

/** "500 mg", "0.5 g", "10 ml", "2 tablets" → value and unit. */
export function parseDose(text: string): { value: number; unit: string } | undefined {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Zµμ%/]+(?:\s?[a-zA-Z/]+)?)\s*$/.exec(text);
  if (!m) return undefined;
  const value = Number(m[1].replace(',', '.'));
  return value > 0 ? { value, unit: m[2] } : undefined;
}

/** Age in whole months on a date, from a FHIR birthDate (YYYY, YYYY-MM or YYYY-MM-DD). */
export function ageMonths(birthDate: string | undefined, on: Date): number | undefined {
  if (!birthDate || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(birthDate)) return undefined;
  const [y, m = 1, d = 1] = birthDate.split('-').map(Number);
  let months = (on.getUTCFullYear() - y) * 12 + (on.getUTCMonth() + 1 - m);
  if (on.getUTCDate() < d) months -= 1;
  return months >= 0 ? months : undefined;
}

/** The order item id from `MedicationRequest/<id>` or a bare id. */
export function requestRef(ref: unknown): string | null {
  const s = typeof ref === 'string' ? ref : ref && typeof ref === 'object' && 'reference' in ref ? str((ref as { reference: unknown }).reference) : '';
  const m = /^(?:MedicationRequest\/)?([A-Za-z0-9-]{1,64})$/.exec(s);
  return m ? m[1] : null;
}

type Res = Record<string, any>;

function entries(bundle: Res): Res[] {
  return Array.isArray(bundle.entry) ? bundle.entry.map((e: Res) => e?.resource).filter((r: unknown) => r && typeof r === 'object') : [];
}

/** "Akinyi Atieno Otieno" from a FHIR HumanName: the given names, then the family name, else its text. */
function humanName(n: Res | undefined): string | undefined {
  const parts = [...(Array.isArray(n?.given) ? n.given : []), n?.family].map(str).filter(Boolean);
  return (parts.join(' ') || str(n?.text)).replace(/\s+/g, ' ') || undefined;
}

/** Reads an `order.placed` message. Throws MessageRefused when it is not a pharmacy order PharmTrack can take. */
export function readPlacedOrder(env: SynergyEnvelope): PlacedOrder {
  const b = env.resource as Res;
  if (b.resourceType !== 'Bundle') throw new MessageRefused('order.placed must carry a Bundle.');
  const all = entries(b);
  const requests = all.filter((r) => r.resourceType === 'MedicationRequest');
  if (!requests.length) throw new MessageRefused('order.placed for PharmTrack must hold at least one MedicationRequest.');
  const patient = all.find((r) => r.resourceType === 'Patient');
  const encounter = all.find((r) => r.resourceType === 'Encounter');
  const patientId = str(patient?.id) || str(env.correlation?.patientId);
  const encounterId = str(encounter?.id) || str(env.correlation?.encounterId);
  const orderId = str(env.correlation?.orderId);
  const facilityCode = str(env.correlation?.facilityCode);
  if (!patientId) throw new MessageRefused('The order names no Patient.');
  if (!encounterId) throw new MessageRefused('The order names no Encounter.');
  if (!orderId) throw new MessageRefused('correlation.orderId is required.');
  if (!facilityCode) throw new MessageRefused('correlation.facilityCode is required.');

  const lines = requests.map((r): OrderLine => {
    const ref = str(r.id);
    if (!ref) throw new MessageRefused('Each MedicationRequest needs its id (the CliniTrack order item id).');
    const med = (r.medicationCodeableConcept ?? {}) as Res;
    const codings: Coding[] = (Array.isArray(med.coding) ? med.coding : []).map((c: Res) => ({ system: str(c.system), code: str(c.code), display: str(c.display) }));
    if (!codings.some((c) => c.code)) throw new MessageRefused(`MedicationRequest/${ref} has no medication code.`);
    const qty = Number(r.dispenseRequest?.quantity?.value);
    if (!(qty > 0)) throw new MessageRefused(`MedicationRequest/${ref} needs dispenseRequest.quantity.value above 0.`);
    const dosage = (Array.isArray(r.dosageInstruction) ? r.dosageInstruction[0] : undefined) ?? {};
    const text = str(dosage.text);
    const doseQ = dosage.doseAndRate?.[0]?.doseQuantity ?? {};
    const dose = typeof doseQ.value === 'number' && doseQ.value > 0 && str(doseQ.unit) ? { value: doseQ.value, unit: str(doseQ.unit) } : parseDose(str(doseQ.unit)) ?? parseDose(text.split(',')[0] ?? '');
    const days = Number(r.dispenseRequest?.expectedSupplyDuration?.value);
    const repeats = Number(r.dispenseRequest?.numberOfRepeatsAllowed);
    const notes = (Array.isArray(r.note) ? r.note : []).map((n: Res) => str(n.text)).filter(Boolean);
    const cat = str(r.category?.[0]?.coding?.[0]?.code) as OrderLine['category'];
    return {
      ref,
      codings,
      name: str(med.text) || codings.find((c) => c.display)?.display || codings[0].code!,
      quantity: qty,
      category: ['outpatient', 'inpatient', 'discharge', 'community'].includes(cat) ? cat : 'outpatient',
      dose,
      frequency: parseFrequency(text),
      route: str(dosage.route?.text) || str(dosage.route?.coding?.[0]?.code) || undefined,
      durationDays: Number.isInteger(days) && days > 0 ? days : undefined,
      refills: Number.isInteger(repeats) && repeats > 0 ? Math.min(repeats, 12) : 0,
      instructions: [text, ...notes].filter(Boolean).join('. ') || undefined,
    };
  });

  const first = requests[0];
  return {
    orderId,
    orderNumber: str(first.identifier?.[0]?.value) || undefined,
    facilityCode,
    patient: {
      id: patientId,
      birthDate: str(patient?.birthDate) || undefined,
      gender: str(patient?.gender) || undefined,
      fileNumber: str(patient?.identifier?.[0]?.value) || undefined,
      name: humanName(patient?.name?.[0]),
    },
    sentAt: Number.isNaN(Date.parse(env.sentAt)) ? new Date() : new Date(env.sentAt),
    encounterId,
    priority: PRIORITY[str(first.priority)] ?? 'ROUTINE',
    authoredOn: str(first.authoredOn) || env.sentAt,
    prescriber: str(first.requester?.display) || str(first.requester?.reference) || 'CliniTrack prescriber',
    lines,
    allergies: all.filter((r) => r.resourceType === 'AllergyIntolerance'),
  };
}

/** Reads an `order.cancelled` message: the order item ids and the reason. */
export function readCancelledOrder(env: SynergyEnvelope): { orderId: string; refs: string[]; reason: string } {
  const b = env.resource as Res;
  const list = b.resourceType === 'Bundle' ? entries(b) : [b];
  const requests = list.filter((r) => r.resourceType === 'MedicationRequest');
  const refs = requests.map((r) => str(r.id)).filter(Boolean);
  if (!refs.length) throw new MessageRefused('order.cancelled must list the cancelled MedicationRequests.');
  const orderId = str(env.correlation?.orderId);
  if (!orderId) throw new MessageRefused('correlation.orderId is required.');
  const reason = requests.flatMap((r) => (Array.isArray(r.note) ? r.note.map((n: Res) => str(n.text)) : [])).find(Boolean) ?? 'Cancelled in CliniTrack';
  return { orderId, refs, reason };
}

// ─── Replies to CliniTrack ───────────────────────────────────────────────────

export interface DispenseReply {
  ref: string;
  quantity: number;
  whenHandedOver: string;
  batchNumber?: string;
  expiryDate?: string;
  performer?: string;
  medication: { hptCode: string; atcCode?: string; name?: string };
  note?: string;
  /** A refill of the line: sent as MedicationDispense.type RF, so CliniTrack bills it as a further supply. */
  refill?: boolean;
  /** What the pharmacist saw of the bill before handing it over. */
  billing?: { state: string; checkedAt: string; checkedBy: string; reason?: string };
}

/** CliniTrack keeps this with the bill (Billing > Pharmacy billing). */
export const BILLING_CONFIRMATION_EXT = 'https://pharmtrack.synergyone.ke/fhir/StructureDefinition/billing-confirmation';
const billingConfirmation = (b: NonNullable<DispenseReply['billing']>) => ({
  url: BILLING_CONFIRMATION_EXT,
  extension: [
    { url: 'state', valueCode: b.state },
    { url: 'checkedAt', valueDateTime: b.checkedAt },
    { url: 'checkedBy', valueString: b.checkedBy },
    ...(b.reason ? [{ url: 'reason', valueString: b.reason }] : []),
  ],
});

function medication(m: DispenseReply['medication'], batch?: { lotNumber?: string; expirationDate?: string }) {
  return {
    resourceType: 'Medication',
    id: 'med',
    code: {
      coding: [
        { system: HPT_SYSTEMS[0], code: m.hptCode, ...(m.name ? { display: m.name } : {}) },
        ...(m.atcCode ? [{ system: 'http://www.whocc.no/atc', code: m.atcCode }] : []),
      ],
      ...(m.name ? { text: m.name } : {}),
    },
    ...(batch && (batch.lotNumber || batch.expirationDate) ? { batch } : {}),
  };
}

/** HL7 v3 ActPharmacySupplyType: RF is a refill. */
const REFILL_TYPE = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'RF', display: 'Refill' }] };

/** `medication.dispensed`: the quantity handed over for one order item, with its batch. */
export function dispensedResource(d: DispenseReply) {
  return {
    resourceType: 'MedicationDispense',
    ...(d.billing ? { extension: [billingConfirmation(d.billing)] } : {}),
    status: 'completed',
    ...(d.refill ? { type: REFILL_TYPE } : {}),
    contained: [medication(d.medication, { lotNumber: d.batchNumber, expirationDate: d.expiryDate })],
    medicationReference: { reference: '#med' },
    authorizingPrescription: [{ reference: `MedicationRequest/${d.ref}` }],
    quantity: { value: d.quantity },
    whenHandedOver: d.whenHandedOver,
    ...(d.performer ? { performer: [{ actor: { display: d.performer } }] } : {}),
    ...(d.note ? { note: [{ text: d.note }] } : {}),
  };
}

/** `medication.not-dispensed`: the line stays open in CliniTrack, with the reason shown. */
export function notDispensedResource(ref: string, reason: string, m: DispenseReply['medication']) {
  return {
    resourceType: 'MedicationDispense',
    status: 'declined',
    contained: [medication(m)],
    medicationReference: { reference: '#med' },
    authorizingPrescription: [{ reference: `MedicationRequest/${ref}` }],
    statusReasonCodeableConcept: { text: reason },
  };
}

/** `medication.returned`: units brought back unused. */
export function returnedResource(ref: string, quantity: number, reason: string, m: DispenseReply['medication']) {
  return {
    resourceType: 'MedicationDispense',
    status: 'completed',
    contained: [medication(m)],
    medicationReference: { reference: '#med' },
    authorizingPrescription: [{ reference: `MedicationRequest/${ref}` }],
    quantity: { value: quantity },
    note: [{ text: reason }],
  };
}

const T = 'http://terminology.hl7.org/CodeSystem';
/** On an AdverseEvent: the CliniTrack prescription line the suspect drug was supplied on. */
export const PRESCRIPTION_EXT = 'urn:synergyone:fhir:StructureDefinition/prescription';
const ADR_SERIOUSNESS: Record<string, string> = {
  NON_SERIOUS: 'Non-serious',
  SERIOUS_HOSPITALISATION: 'SeriousResultsInHospitalization',
  SERIOUS_LIFE_THREATENING: 'SeriousIsLifeThreatening',
  SERIOUS_DISABILITY: 'SeriousResultsInPersistentDisability',
  SERIOUS_CONGENITAL_ANOMALY: 'SeriousIsBirthDefect',
  SERIOUS_DEATH: 'SeriousResultsInDeath',
};
const ADR_OUTCOME: Record<string, string> = { RECOVERED: 'resolved', RECOVERING: 'recovering', NOT_RECOVERED: 'ongoing', RECOVERED_WITH_SEQUELAE: 'resolvedWithSequelae', FATAL: 'fatal', UNKNOWN: 'unknown' };
/** WHO-UMC categories, as FHIR's adverse-event-causality-assess codes. */
const ADR_CAUSALITY: Record<string, string> = { CERTAIN: 'Certain', PROBABLE: 'Probably-Likely', POSSIBLE: 'Possible', UNLIKELY: 'Unlikely', CONDITIONAL: 'Conditional-Classified', UNASSESSABLE: 'Unassessable-Unclassifiable' };

export interface AdverseReactionReport {
  /** PharmTrack's report id: CliniTrack updates its record when the same id comes again. */
  id: string;
  /** CliniTrack's order item the suspect drug was supplied on. */
  ref: string;
  description: string;
  onsetDate: string;
  seriousness: string;
  outcome: string;
  causality: string;
  actionTaken?: string | null;
  ppbReference?: string | null;
  reportedBy: string;
  medication: DispenseReply['medication'];
}

/** `adverse-event.reported`: an adverse drug reaction, kept by CliniTrack as its own record and served there as FHIR AdverseEvent. */
export function adverseEventResource(r: AdverseReactionReport) {
  const causality = ADR_CAUSALITY[r.causality];
  return {
    resourceType: 'AdverseEvent',
    id: r.id,
    extension: [
      { url: PRESCRIPTION_EXT, valueReference: { reference: `MedicationRequest/${r.ref}` } },
      ...(r.actionTaken ? [{ url: 'urn:synergyone:fhir:StructureDefinition/action-taken', valueString: r.actionTaken }] : []),
    ],
    ...(r.ppbReference ? { identifier: { system: 'urn:synergyone:ppb:pv-report', value: r.ppbReference } } : {}),
    actuality: 'actual',
    contained: [medication(r.medication)],
    event: { text: r.description },
    date: r.onsetDate,
    seriousness: { coding: [{ system: `${T}/adverse-event-seriousness`, code: ADR_SERIOUSNESS[r.seriousness] ?? 'Non-serious' }] },
    outcome: { coding: [{ system: `${T}/adverse-event-outcome`, code: ADR_OUTCOME[r.outcome] ?? 'unknown' }] },
    recorder: { display: r.reportedBy },
    suspectEntity: [
      {
        instance: { reference: '#med' },
        ...(causality ? { causality: [{ assessment: { coding: [{ system: `${T}/adverse-event-causality-assess`, code: causality }] }, method: { text: 'WHO-UMC' } }] } : {}),
      },
    ],
  };
}

export function envelope(type: string, messageId: string, resource: Record<string, unknown>, correlation: SynergyEnvelope['correlation']): SynergyEnvelope {
  return { messageId, type, version: 1, sentAt: new Date().toISOString(), source: 'pharmtrack', correlation, resource };
}
