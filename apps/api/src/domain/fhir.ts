/**
 * FHIR R4 views of PharmTrack records. Pure functions: the FHIR module loads
 * rows and these map them. PharmTrack stays the source of truth; FHIR is a
 * read-only facade for CliniTrack, the national health information exchange,
 * or other SynergyOne modules.
 *
 * Medication, MedicationRequest, MedicationDispense, AllergyIntolerance and
 * Provenance conform to the Kenya DHA ePrescription implementation guide
 * (ke.fhir.eprescription 0.1.0): each carries its DHA profile in
 * `meta.profile`, the DHA identifier systems, and DHA codes (generic products,
 * routes, dosage forms, active ingredients) where PharmTrack's values map.
 * See docs/FHIR.md for the mapping and what cannot conform yet.
 *
 * Code systems:
 * - PPB HPT generic codes (GE…) are the DHA generic products code system.
 *   Branded (PH…) codes have no DHA system; they use FHIR_HPT_SYSTEM.
 * - WHO ATC uses the system URI published in FHIR (http://www.whocc.no/atc).
 */
import { registeredFacility } from '../facilities/registry';
import {
  DHA_CS,
  DHA_EXT,
  DHA_IG,
  DHA_NS,
  DHA_PROFILE,
  dhaForm,
  dhaIngredients,
  dhaManifestation,
  dhaRoute,
  dhaSchedule,
  isGenericProductCode,
  substitutionReason,
  timingCode,
  ucumQuantity,
} from '../fhir/dha/dha';

export type FhirResource = { resourceType: string; id?: string; [k: string]: unknown };

export interface FacilityIds {
  /** Kenya Master Facility List (MFL) code. */
  mfl?: string;
  name?: string;
}

export interface FhirConfig {
  hptSystem: string;
  patientSystem: string;
  practitionerSystem: string;
  encounterSystem: string;
  prescriptionSystem: string;
  /** Base URL of the FHIR server that owns Patient/Encounter (CliniTrack). Empty = relative references. */
  patientBase: string;
  /** PharmTrack facility id → MFL code and name (FHIR_FACILITIES). */
  facilities: Record<string, FacilityIds>;
}

export const ATC_SYSTEM = 'http://www.whocc.no/atc';
const UCUM = 'http://unitsofmeasure.org';
const T = 'http://terminology.hl7.org/CodeSystem';
const PT_ITEM_SYSTEM = 'urn:synergyone:pharmtrack:prescription-item';
const PT_LINE_SYSTEM = 'urn:synergyone:pharmtrack:dispense-line';

function parseFacilities(raw: string | undefined): Record<string, FacilityIds> {
  if (!raw?.trim()) return {};
  try {
    const v = JSON.parse(raw) as Record<string, string | FacilityIds>;
    return Object.fromEntries(Object.entries(v).map(([id, f]) => [id, typeof f === 'string' ? { mfl: f } : f]));
  } catch {
    throw new Error('FHIR_FACILITIES must be JSON: {"<facility id>": "<MFL code>"} or {"<facility id>": {"mfl": "...", "name": "..."}}');
  }
}

export function fhirConfigFromEnv(env: Record<string, string | undefined> = process.env): FhirConfig {
  return {
    hptSystem: env.FHIR_HPT_SYSTEM || 'urn:synergyone:codesystem:ppb-hpt',
    patientSystem: env.FHIR_PATIENT_SYSTEM || 'urn:synergyone:clinitrack:patient',
    practitionerSystem: env.FHIR_PRACTITIONER_SYSTEM || 'urn:synergyone:sso:user',
    encounterSystem: env.FHIR_ENCOUNTER_SYSTEM || 'urn:synergyone:clinitrack:encounter',
    prescriptionSystem: env.FHIR_PRESCRIPTION_SYSTEM || DHA_NS.prescription,
    patientBase: (env.FHIR_CLINITRACK_BASE || '').replace(/\/+$/, ''),
    facilities: parseFacilities(env.FHIR_FACILITIES),
  };
}

// ─── Inputs (the subset of each Prisma row the mappers read) ───────────────

type Num = number | string | { toString(): string } | null | undefined;

export interface DrugRow {
  id: string;
  hptCode: string;
  atcCode: string;
  genericName: string;
  brandNames: string[];
  strength: string;
  strengthValue?: Num;
  strengthUnit?: string | null;
  dosageForm: string;
  route: string;
  unitOfIssue: string;
  formularyStatus: string;
  controlledSchedule?: string | null;
  updatedAt?: Date;
  /** The PPB HPT entry (its description is the product name PPB publishes). */
  hpt?: { description: string } | null;
  atc?: { name: string } | null;
  /** For a branded (PH) drug: the generic (GE) code of its substitution group, if one is stocked. */
  genericHptCode?: string | null;
}

export interface PrescriptionRow {
  id: string;
  externalId: string;
  patientId: string;
  encounterId: string;
  prescriberId: string;
  facilityId: string;
  storeId?: string;
  status: string;
  signedAt: Date;
  receivedAt?: Date;
  /** Priority of the first fill (STAT, URGENT, ROUTINE). */
  priority?: string | null;
}

export interface RefillRow {
  refillsAuthorised: number;
  refillsUsed: number;
  earliestRefillDate?: Date | null;
  expiresAt: Date;
}

export interface ItemRow {
  id: string;
  drugId: string;
  drug?: DrugRow | null;
  atcCode: string;
  hptCode: string;
  dose: Num;
  doseUnit: string;
  frequency: string;
  frequencyPerDay: Num;
  route: string;
  durationDays: number;
  quantity: Num;
  refillsAuthorised: number;
  instructions?: string | null;
  quantityDispensed: Num;
  cancelledAt?: Date | null;
  refillSchedule?: RefillRow | null;
}

export interface DispenseLineRow {
  id: string;
  prescriptionItemId: string;
  drugId: string;
  drug?: DrugRow | null;
  substitutedFromDrugId?: string | null;
  substitutionNote?: string | null;
  atcCode: string;
  hptCode: string;
  quantity: Num;
  quantityReturned: Num;
  batchNumber: string;
  expiryDate: Date;
  labelText?: string | null;
  dispensedBy: string;
  dispensedAt: Date;
}

export interface NotificationRow {
  channel: string;
  status: string;
  sentAt?: Date | null;
  createdAt?: Date;
}

export interface DispenseOrderRow {
  id: string;
  kind: string;
  fillSequence: number;
  facilityId: string;
  storeId: string;
  status: string;
  verifiedBy?: string | null;
  verifiedAt?: Date | null;
  /** The "ready for collection" message for this fill, if one was queued. */
  collectionNotice?: NotificationRow | null;
}

export interface AllergyRow {
  id: string;
  patientId: string;
  agentType: string;
  drugId?: string | null;
  drug?: DrugRow | null;
  atcPrefix?: string | null;
  agentText: string;
  reaction?: string | null;
  severity: string;
  verificationStatus: string;
  status: string;
  source: string;
  recordedBy: string;
  recordedAt: Date;
  updatedAt?: Date;
}

export interface AdrRow {
  id: string;
  patientId: string;
  encounterId?: string | null;
  drugId: string;
  drug?: DrugRow | null;
  dispenseLineId?: string | null;
  onsetDate: Date;
  description: string;
  seriousness: string;
  causality: string;
  actionTaken?: string | null;
  outcome: string;
  reportedBy: string;
  reportedAt: Date;
  ppbReportStatus: string;
  ppbReference?: string | null;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

const num = (v: Num): number | undefined => (v === null || v === undefined || v === '' ? undefined : Number(v.toString()));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : undefined);
const date = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
const profile = (url: string, lastUpdated?: Date) => ({ profile: [url], lastUpdated: iso(lastUpdated) });

/** Removes undefined values and empty arrays so resources stay small and valid. */
export function compact<T>(v: T): T {
  if (Array.isArray(v)) return v.map(compact).filter((x) => x !== undefined) as T;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const c = compact(x);
      if (c === undefined || (Array.isArray(c) && c.length === 0)) continue;
      if (c && typeof c === 'object' && !Array.isArray(c) && !(c instanceof Date) && Object.keys(c).length === 0) continue;
      out[k] = c;
    }
    return out as T;
  }
  return v;
}

export function patientRef(cfg: FhirConfig, patientId: string) {
  return {
    reference: cfg.patientBase ? `${cfg.patientBase}/Patient/${patientId}` : `Patient/${patientId}`,
    identifier: { system: cfg.patientSystem, value: patientId },
  };
}

/** Logical reference for things PharmTrack does not hold (practitioners, encounters, facilities). */
const identifierRef = (type: string, system: string, value: string, display?: string) => ({ type, identifier: { system, value }, display });

/** The facility as an Organization, identified by its MFL code when FHIR_FACILITIES (or Administration > Facilities) gives one. */
export function facilityRef(cfg: FhirConfig, facilityId: string) {
  const reg = registeredFacility(facilityId);
  const f = cfg.facilities[facilityId] ?? (reg ? { mfl: reg.mflCode ?? undefined, name: reg.name } : undefined);
  return f?.mfl
    ? identifierRef('Organization', DHA_NS.facility, f.mfl, f.name)
    : identifierRef('Organization', 'urn:synergyone:facility', facilityId, f?.name);
}

/** A pharmacy store as a Location (DHA location code, scoped by the facility). */
const storeRef = (storeId: string) => identifierRef('Location', DHA_NS.location, storeId);

const productName = (d: { genericName?: string; strength?: string; hpt?: { description: string } | null }) =>
  d.hpt?.description || (d.genericName ? `${d.genericName}${d.strength ? ` ${d.strength}` : ''}` : undefined);

/**
 * The medicine as a CodeableConcept. A generic (GE) HPT code is the DHA generic
 * product code. A branded (PH) code is kept in FHIR_HPT_SYSTEM, after the
 * generic code of its substitution group when there is one (the DHA binding is
 * to generic products). ATC follows. Every coding has a display (the dispense
 * profile requires one), so ATC is left out when its name is not loaded.
 */
export function medicationCode(
  cfg: FhirConfig,
  d: { hptCode: string; atcCode: string; genericName?: string; strength?: string; hpt?: { description: string } | null; atc?: { name: string } | null; genericHptCode?: string | null },
) {
  const display = productName(d);
  const generic = isGenericProductCode(d.hptCode) ? d.hptCode : isGenericProductCode(d.genericHptCode) ? d.genericHptCode! : undefined;
  return compact({
    coding: [
      generic ? { system: DHA_CS.genericProducts, code: generic, display: generic === d.hptCode ? display : d.genericName ? `${d.genericName}${d.strength ? ` ${d.strength}` : ''}` : display } : undefined,
      generic === d.hptCode ? undefined : { system: cfg.hptSystem, code: d.hptCode, display },
      d.atcCode && d.atc?.name ? { system: ATC_SYSTEM, code: d.atcCode, display: d.atc.name } : undefined,
    ],
    text: display,
  });
}

/** A coded concept from a DHA lookup, falling back to text only. */
const coded = (coding: { system: string; code: string; display?: string } | undefined, text: string) => (coding ? { coding: [coding], text } : { text });

function controlledExtension(schedule: string | null | undefined) {
  if (schedule === undefined || schedule === null) return undefined;
  const code = dhaSchedule(schedule);
  return {
    url: DHA_EXT.controlledSubstance,
    extension: [{ url: 'isControlled', valueBoolean: schedule !== 'NONE' }, code ? { url: 'schedule', valueCodeableConcept: { coding: [code] } } : undefined],
  };
}

// ─── Medication ────────────────────────────────────────────────────────────

export function toMedication(cfg: FhirConfig, d: DrugRow): FhirResource {
  const strength = num(d.strengthValue);
  const ingredients = dhaIngredients(d.genericName);
  return compact({
    resourceType: 'Medication',
    id: d.id,
    meta: profile(DHA_PROFILE.Medication, d.updatedAt),
    extension: [
      ...d.brandNames.map((b) => ({ url: 'urn:synergyone:fhir:StructureDefinition/brand-name', valueString: b })),
      controlledExtension(d.controlledSchedule),
    ],
    identifier: [{ system: DHA_NS.medication, value: d.hptCode }],
    code: medicationCode(cfg, d),
    status: d.formularyStatus === 'DISCONTINUED' ? 'inactive' : 'active',
    form: coded(dhaForm(d.dosageForm), d.dosageForm.toLowerCase()),
    ingredient: ingredients.map((ing) => ({
      itemCodeableConcept: coded(ing.coding, ing.text),
      isActive: true,
      // The drug master has one strength; it belongs to a single-ingredient product only.
      strength:
        ingredients.length === 1 && strength !== undefined && d.strengthUnit
          ? { numerator: ucumQuantity(strength, d.strengthUnit), denominator: ucumQuantity(1, d.unitOfIssue) }
          : undefined,
    })),
  });
}

// ─── MedicationRequest ─────────────────────────────────────────────────────

export function medicationRequestStatus(rx: PrescriptionRow, item: ItemRow): string {
  if (rx.status === 'CANCELLED') return 'cancelled';
  if (item.cancelledAt) return (num(item.quantityDispensed) ?? 0) > 0 ? 'stopped' : 'cancelled';
  if (rx.status === 'COMPLETED') return 'completed';
  const total = (num(item.quantity) ?? 0) * (1 + item.refillsAuthorised);
  if (total > 0 && (num(item.quantityDispensed) ?? 0) >= total) return 'completed';
  return 'active';
}

const UCUM_DAYS = (value: number) => ({ value, unit: 'days', system: UCUM, code: 'd' });

export function dosage(item: ItemRow) {
  const perDay = num(item.frequencyPerDay);
  const bounds = item.durationDays > 0 ? UCUM_DAYS(item.durationDays) : undefined;
  return compact({
    text: item.instructions ?? `${num(item.dose)} ${item.doseUnit} ${item.frequency} for ${item.durationDays} days`,
    timing: {
      code: timingCode(item.frequency),
      repeat:
        perDay !== undefined && perDay > 0
          ? Number.isInteger(perDay)
            ? { boundsDuration: bounds, frequency: perDay, period: 1, periodUnit: 'd' }
            : { boundsDuration: bounds, frequency: 1, period: Math.round((24 / perDay) * 100) / 100, periodUnit: 'h' }
          : // The profile requires a period unit; a frequency PharmTrack could not count is "as written", once a day.
            { boundsDuration: bounds, frequency: 1, period: 1, periodUnit: 'd' },
    },
    route: coded(dhaRoute(item.route), item.route.toLowerCase()),
    doseAndRate: [{ doseQuantity: ucumQuantity(num(item.dose), item.doseUnit) }],
  });
}

const REQUEST_PRIORITY: Record<string, string> = { STAT: 'stat', URGENT: 'urgent', ROUTINE: 'routine' };

function refillExtension(item: ItemRow) {
  if (item.refillsAuthorised <= 0) return undefined;
  const s = item.refillSchedule;
  return {
    url: DHA_EXT.refillAuthorization,
    extension: [
      { url: 'authorizedRefills', valueUnsignedInt: item.refillsAuthorised },
      s ? { url: 'remainingRefills', valueUnsignedInt: Math.max(0, s.refillsAuthorised - s.refillsUsed) } : undefined,
      s?.earliestRefillDate ? { url: 'earliestRefillDate', valueDate: date(s.earliestRefillDate) } : undefined,
    ],
  };
}

export function toMedicationRequest(cfg: FhirConfig, rx: PrescriptionRow, item: ItemRow): FhirResource {
  const drug = item.drug;
  return compact({
    resourceType: 'MedicationRequest',
    id: item.id,
    meta: profile(DHA_PROFILE.MedicationRequest),
    extension: [refillExtension(item), controlledExtension(drug?.controlledSchedule)],
    identifier: [
      // The prescription number (CliniTrack's order) names every line of the prescription; the line id names this one.
      { system: cfg.prescriptionSystem, value: rx.externalId },
      { system: PT_ITEM_SYSTEM, value: item.id },
    ],
    groupIdentifier: { system: cfg.prescriptionSystem, value: rx.externalId },
    status: medicationRequestStatus(rx, item),
    intent: 'order',
    category: [{ coding: [{ system: `${T}/medicationrequest-category`, code: 'outpatient', display: 'Outpatient' }] }],
    priority: rx.priority ? REQUEST_PRIORITY[rx.priority] : undefined,
    medicationCodeableConcept: medicationCode(cfg, {
      hptCode: item.hptCode,
      atcCode: item.atcCode,
      genericName: drug?.genericName,
      strength: drug?.strength,
      hpt: drug?.hpt,
      atc: drug?.atc,
      genericHptCode: drug?.genericHptCode,
    }),
    subject: patientRef(cfg, rx.patientId),
    encounter: identifierRef('Encounter', cfg.encounterSystem, rx.encounterId),
    authoredOn: iso(rx.signedAt),
    requester: identifierRef('Practitioner', cfg.practitionerSystem, rx.prescriberId),
    dosageInstruction: [dosage(item)],
    dispenseRequest: {
      validityPeriod: item.refillSchedule ? { start: iso(rx.signedAt), end: iso(item.refillSchedule.expiresAt) } : undefined,
      numberOfRepeatsAllowed: item.refillsAuthorised,
      quantity: ucumQuantity(num(item.quantity), drug?.unitOfIssue),
      expectedSupplyDuration: item.durationDays > 0 ? UCUM_DAYS(item.durationDays) : undefined,
    },
  });
}

// ─── MedicationDispense ────────────────────────────────────────────────────

function notificationExtension(n: NotificationRow | null | undefined) {
  if (!n) return undefined;
  const sent = n.status === 'SENT' || n.status === 'DELIVERED';
  return {
    url: DHA_EXT.dispenseNotification,
    extension: [
      { url: 'notificationSent', valueBoolean: sent },
      { url: 'notificationChannel', valueCodeableConcept: { text: n.channel } },
      sent && n.sentAt ? { url: 'notifiedOn', valueDateTime: iso(n.sentAt) } : undefined,
    ],
  };
}

export function toMedicationDispense(cfg: FhirConfig, rx: PrescriptionRow, order: DispenseOrderRow, line: DispenseLineRow, item?: ItemRow | null): FhirResource {
  const qty = num(line.quantity) ?? 0;
  const returned = num(line.quantityReturned) ?? 0;
  const drug = line.drug;
  const reason = substitutionReason(line.substitutionNote);
  return compact({
    resourceType: 'MedicationDispense',
    id: line.id,
    meta: profile(DHA_PROFILE.MedicationDispense),
    extension: [notificationExtension(order.collectionNotice)],
    identifier: [{ system: DHA_NS.dispense, value: line.id }],
    status: order.status === 'CANCELLED' ? 'cancelled' : 'completed',
    category: { coding: [{ system: `${T}/medicationdispense-category`, code: 'outpatient', display: 'Outpatient' }] },
    // The profile allows a code only, so the batch (which belongs to a Medication) is given in a note.
    medicationCodeableConcept: medicationCode(cfg, {
      hptCode: line.hptCode,
      atcCode: line.atcCode,
      genericName: drug?.genericName,
      strength: drug?.strength,
      hpt: drug?.hpt,
      atc: drug?.atc,
      genericHptCode: drug?.genericHptCode,
    }),
    subject: patientRef(cfg, rx.patientId),
    context: identifierRef('Encounter', cfg.encounterSystem, rx.encounterId),
    performer: [
      { actor: facilityRef(cfg, order.facilityId) },
      {
        function: { coding: [{ system: `${T}/medicationdispense-performer-function`, code: 'finalchecker', display: 'Final Checker' }] },
        actor: identifierRef('PractitionerRole', cfg.practitionerSystem, line.dispensedBy),
      },
    ],
    location: storeRef(order.storeId),
    authorizingPrescription: [{ reference: `MedicationRequest/${line.prescriptionItemId}` }],
    type: {
      coding: [
        order.kind === 'REFILL'
          ? { system: `${T}/v3-ActCode`, code: 'RF', display: 'Refill' }
          : { system: `${T}/v3-ActCode`, code: 'FF', display: 'First Fill' },
      ],
    },
    quantity: ucumQuantity(qty, drug?.unitOfIssue),
    daysSupply: item && item.durationDays > 0 ? UCUM_DAYS(item.durationDays) : undefined,
    whenPrepared: iso(order.verifiedAt),
    whenHandedOver: iso(line.dispensedAt),
    note: [
      { text: `Batch ${line.batchNumber}, expires ${date(line.expiryDate)}` },
      returned > 0 ? { text: `${returned} returned to the pharmacy` } : undefined,
      line.labelText ? { text: `Label: ${line.labelText}` } : undefined,
      line.substitutionNote && !reason ? { text: `Substituted: ${line.substitutionNote}` } : undefined,
    ],
    dosageInstruction: item ? [dosage(item)] : undefined,
    substitution: {
      wasSubstituted: !!line.substitutedFromDrugId,
      type: line.substitutedFromDrugId ? { coding: [{ system: `${T}/v3-substanceAdminSubstitution`, code: 'G', display: 'generic composition' }] } : undefined,
      reason: line.substitutedFromDrugId && reason ? [{ coding: [reason], text: line.substitutionNote ?? undefined }] : undefined,
    },
  });
}

// ─── AllergyIntolerance ────────────────────────────────────────────────────

const ALLERGY_CLINICAL: Record<string, string> = { ACTIVE: 'active', INACTIVE: 'inactive' };
const ALLERGY_VERIFICATION: Record<string, string> = { UNCONFIRMED: 'unconfirmed', CONFIRMED: 'confirmed', REFUTED: 'refuted' };
const REACTION_SEVERITY: Record<string, string> = { MILD: 'mild', MODERATE: 'moderate', SEVERE: 'severe', LIFE_THREATENING: 'severe' };

/**
 * The substance: the drug's active ingredient(s) from the DHA list first (the
 * profile's binding), then the product and ATC codes. A drug class (ATC prefix)
 * has no DHA ingredient code, so it is ATC and text only.
 */
function allergyCode(cfg: FhirConfig, a: AllergyRow) {
  const codings: { system: string; code: string; display?: string }[] = [];
  if (a.agentType === 'DRUG' && a.drug) {
    for (const ing of dhaIngredients(a.drug.genericName)) if (ing.coding) codings.push(ing.coding);
    for (const c of medicationCode(cfg, a.drug).coding ?? []) codings.push(c as { system: string; code: string; display?: string });
  } else if (a.agentType !== 'NON_DRUG') {
    for (const ing of dhaIngredients(a.agentText)) if (ing.coding) codings.push(ing.coding);
  }
  if (a.atcPrefix && !codings.some((c) => c.system === ATC_SYSTEM && c.code === a.atcPrefix)) codings.push({ system: ATC_SYSTEM, code: a.atcPrefix });
  return compact({ coding: codings, text: a.agentText });
}

export function toAllergyIntolerance(cfg: FhirConfig, a: AllergyRow): FhirResource {
  const enteredInError = a.status === 'ENTERED_IN_ERROR';
  const code = allergyCode(cfg, a);
  return compact({
    resourceType: 'AllergyIntolerance',
    id: a.id,
    meta: profile(DHA_PROFILE.AllergyIntolerance, a.updatedAt),
    extension: [{ url: 'urn:synergyone:fhir:StructureDefinition/source-system', valueCode: a.source.toLowerCase() }],
    identifier: [{ system: DHA_NS.allergy, value: a.id }],
    // entered-in-error records carry no clinical status (FHIR invariant ait-2), although the DHA profile asks for one.
    clinicalStatus: enteredInError ? undefined : { coding: [{ system: `${T}/allergyintolerance-clinical`, code: ALLERGY_CLINICAL[a.status] ?? 'active' }] },
    verificationStatus: {
      coding: [{ system: `${T}/allergyintolerance-verification`, code: enteredInError ? 'entered-in-error' : (ALLERGY_VERIFICATION[a.verificationStatus] ?? 'unconfirmed') }],
    },
    type: 'allergy',
    // The profile requires a category; PharmTrack's non-drug allergies (latex, foods, plasters) are recorded as environment.
    category: [a.agentType === 'NON_DRUG' ? 'environment' : 'medication'],
    criticality: a.severity === 'LIFE_THREATENING' || a.severity === 'SEVERE' ? 'high' : 'low',
    code,
    patient: patientRef(cfg, a.patientId),
    recordedDate: iso(a.recordedAt),
    recorder: identifierRef('Practitioner', cfg.practitionerSystem, a.recordedBy),
    reaction: a.reaction
      ? [
          {
            substance: code,
            manifestation: [coded(dhaManifestation(a.reaction), a.reaction)],
            description: a.reaction,
            severity: REACTION_SEVERITY[a.severity] ?? 'moderate',
          },
        ]
      : undefined,
  });
}

// ─── Provenance ────────────────────────────────────────────────────────────

/**
 * Who created a prescription line and who dispensed a fill, as the DHA
 * Provenance profile records them. Ids are `mr-<line id>` (prescription
 * received from the prescriber) and `md-<dispense line id>` (dispensed).
 */
export function provenanceForRequest(cfg: FhirConfig, rx: PrescriptionRow, item: ItemRow): FhirResource {
  return compact({
    resourceType: 'Provenance',
    id: `mr-${item.id}`,
    meta: profile(DHA_PROFILE.Provenance),
    target: [{ reference: `MedicationRequest/${item.id}` }],
    occurredDateTime: iso(rx.signedAt),
    recorded: iso(rx.receivedAt ?? rx.signedAt),
    location: rx.storeId ? storeRef(rx.storeId) : undefined,
    reason: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ActReason', code: 'TREAT', display: 'treatment' }] }],
    activity: { coding: [{ system: `${T}/v3-DataOperation`, code: 'CREATE', display: 'create' }] },
    agent: [
      {
        type: { coding: [{ system: `${T}/provenance-participant-type`, code: 'author', display: 'Author' }] },
        who: identifierRef('Practitioner', cfg.practitionerSystem, rx.prescriberId),
        onBehalfOf: facilityRef(cfg, rx.facilityId),
      },
      {
        type: { coding: [{ system: `${T}/provenance-participant-type`, code: 'custodian', display: 'Custodian' }] },
        who: facilityRef(cfg, rx.facilityId),
      },
    ],
  });
}

export function provenanceForDispense(cfg: FhirConfig, rx: PrescriptionRow, order: DispenseOrderRow, line: DispenseLineRow): FhirResource {
  return compact({
    resourceType: 'Provenance',
    id: `md-${line.id}`,
    meta: profile(DHA_PROFILE.Provenance),
    target: [{ reference: `MedicationDispense/${line.id}` }],
    occurredDateTime: iso(line.dispensedAt),
    recorded: iso(line.dispensedAt),
    location: storeRef(order.storeId),
    reason: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ActReason', code: 'TREAT', display: 'treatment' }] }],
    activity: { coding: [{ system: `${T}/v3-DataOperation`, code: 'CREATE', display: 'create' }] },
    agent: [
      {
        type: { coding: [{ system: `${T}/provenance-participant-type`, code: 'performer', display: 'Performer' }] },
        who: identifierRef('Practitioner', cfg.practitionerSystem, line.dispensedBy),
        onBehalfOf: facilityRef(cfg, order.facilityId),
      },
      order.verifiedBy
        ? {
            type: { coding: [{ system: `${T}/provenance-participant-type`, code: 'verifier', display: 'Verifier' }] },
            who: identifierRef('Practitioner', cfg.practitionerSystem, order.verifiedBy),
            onBehalfOf: facilityRef(cfg, order.facilityId),
          }
        : undefined,
    ],
    entity: [{ role: 'source', what: { reference: `MedicationRequest/${line.prescriptionItemId}` } }],
  });
}

// ─── AdverseEvent ──────────────────────────────────────────────────────────

const ADR_OUTCOME: Record<string, string> = {
  RECOVERED: 'resolved',
  RECOVERING: 'recovering',
  NOT_RECOVERED: 'ongoing',
  RECOVERED_WITH_SEQUELAE: 'resolvedWithSequelae',
  FATAL: 'fatal',
  UNKNOWN: 'unknown',
};
/** WHO-UMC categories as coded in FHIR's adverse-event-causality-assess code system. */
const ADR_CAUSALITY: Record<string, string> = {
  CERTAIN: 'Certain',
  PROBABLE: 'Probably-Likely',
  POSSIBLE: 'Possible',
  UNLIKELY: 'Unlikely',
  CONDITIONAL: 'Conditional-Classified',
  UNASSESSABLE: 'Unassessable-Unclassifiable',
};

export function toAdverseEvent(cfg: FhirConfig, r: AdrRow): FhirResource {
  const serious = r.seriousness !== 'NON_SERIOUS';
  const causality = ADR_CAUSALITY[r.causality];
  return compact({
    resourceType: 'AdverseEvent',
    id: r.id,
    identifier: r.ppbReference ? { system: 'urn:synergyone:ppb:pv-report', value: r.ppbReference } : undefined,
    actuality: 'actual',
    event: { text: r.description },
    subject: patientRef(cfg, r.patientId),
    encounter: r.encounterId ? identifierRef('Encounter', cfg.encounterSystem, r.encounterId) : undefined,
    date: iso(r.onsetDate),
    recordedDate: iso(r.reportedAt),
    recorder: identifierRef('Practitioner', cfg.practitionerSystem, r.reportedBy),
    seriousness: {
      coding: [{ system: `${T}/adverse-event-seriousness`, code: serious ? 'serious' : 'non-serious' }],
      text: r.seriousness.toLowerCase().replace(/_/g, ' '),
    },
    outcome: { coding: [{ system: `${T}/adverse-event-outcome`, code: ADR_OUTCOME[r.outcome] ?? 'unknown' }] },
    suspectEntity: [
      {
        instance: { reference: `Medication/${r.drugId}`, display: r.drug ? `${r.drug.genericName} ${r.drug.strength}` : undefined },
        causality: causality
          ? [{ assessment: { coding: [{ system: `${T}/adverse-event-causality-assess`, code: causality }] }, method: { text: 'WHO-UMC' } }]
          : undefined,
      },
    ],
    extension: [
      r.actionTaken ? { url: 'urn:synergyone:fhir:StructureDefinition/action-taken', valueString: r.actionTaken } : undefined,
      { url: 'urn:synergyone:fhir:StructureDefinition/ppb-report-status', valueCode: r.ppbReportStatus.toLowerCase() },
    ],
  });
}

// ─── Bundles and errors ────────────────────────────────────────────────────

export function searchBundle(base: string, selfUrl: string, resources: FhirResource[], total: number, next?: string): FhirResource {
  return compact({
    resourceType: 'Bundle',
    type: 'searchset',
    total,
    link: [{ relation: 'self', url: selfUrl }, next ? { relation: 'next', url: next } : undefined],
    entry: resources.map((r) => ({ fullUrl: `${base}/${r.resourceType}/${r.id}`, resource: r, search: { mode: 'match' } })),
  });
}

export function operationOutcome(code: string, diagnostics: string, severity: 'error' | 'fatal' | 'warning' = 'error'): FhirResource {
  return { resourceType: 'OperationOutcome', issue: [{ severity, code, diagnostics }] };
}

/** Accepts "123", "Patient/123" or an absolute ".../Patient/123" and returns "123". */
export function parsePatientParam(v: string): string {
  const m = /(?:^|\/)Patient\/([^/?#]+)$/.exec(v.trim());
  return m ? decodeURIComponent(m[1]) : v.trim();
}

/** Accepts "123", "Type/123" or an absolute ".../Type/123" and returns "123". */
export function parseReference(v: string, type: string): string {
  const m = new RegExp(`(?:^|/)${type}/([^/?#]+)$`).exec(v.trim());
  return m ? decodeURIComponent(m[1]) : v.trim();
}

/** Splits a token search value "system|code" (either side optional). */
export function parseToken(v: string): { system?: string; code: string } {
  const i = v.indexOf('|');
  return i < 0 ? { code: v } : { system: v.slice(0, i) || undefined, code: v.slice(i + 1) };
}

/**
 * A FHIR date search value: an optional prefix (eq, ne, gt, lt, ge, le) and a
 * date or dateTime. Returns the range it selects, or throws on a bad value.
 */
export function parseDateParam(v: string): { gte?: Date; lt?: Date } {
  const m = /^(eq|ne|gt|lt|ge|le)?(\d{4}(?:-\d{2}(?:-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?)?)?)$/.exec(v.trim());
  if (!m) throw new Error(`"${v}" is not a FHIR date (for example ge2026-01-01).`);
  const [, prefix = 'eq', value] = m;
  const start = new Date(value.length === 4 ? `${value}-01-01` : value.length === 7 ? `${value}-01` : value);
  if (Number.isNaN(start.getTime())) throw new Error(`"${v}" is not a valid date.`);
  const end = new Date(start);
  if (value.length === 4) end.setUTCFullYear(end.getUTCFullYear() + 1);
  else if (value.length === 7) end.setUTCMonth(end.getUTCMonth() + 1);
  else if (value.length === 10) end.setUTCDate(end.getUTCDate() + 1);
  else end.setTime(end.getTime() + 1000);
  switch (prefix) {
    case 'gt':
      return { gte: end };
    case 'ge':
      return { gte: start };
    case 'lt':
      return { lt: start };
    case 'le':
      return { lt: end };
    case 'ne':
      throw new Error('The ne prefix is not supported on dates.');
    default:
      return { gte: start, lt: end };
  }
}

export const FHIR_RESOURCES = ['Medication', 'MedicationRequest', 'MedicationDispense', 'AllergyIntolerance', 'AdverseEvent', 'Provenance'] as const;
export type FhirResourceType = (typeof FHIR_RESOURCES)[number];

export const SEARCH_PARAMS: Record<FhirResourceType, { name: string; type: string; documentation: string }[]> = {
  Medication: [
    { name: '_id', type: 'token', documentation: 'Logical id' },
    { name: 'code', type: 'token', documentation: 'DHA generic product (PPB HPT) or WHO ATC code, optionally system|code' },
    { name: 'status', type: 'token', documentation: 'active | inactive' },
  ],
  MedicationRequest: [
    { name: 'patient', type: 'reference', documentation: 'Required unless _id or identifier is given' },
    { name: '_id', type: 'token', documentation: 'Logical id' },
    { name: 'identifier', type: 'token', documentation: 'Prescription number (DHA prescription identifier) or line id, optionally system|value' },
    { name: 'status', type: 'token', documentation: 'active | completed | cancelled | stopped' },
    { name: 'encounter', type: 'token', documentation: 'CliniTrack encounter id' },
    { name: 'authoredon', type: 'date', documentation: 'When the prescription was signed, e.g. ge2026-01-01' },
    { name: 'medication', type: 'token', documentation: 'DHA generic product (PPB HPT) or WHO ATC code, optionally system|code' },
  ],
  MedicationDispense: [
    { name: 'patient', type: 'reference', documentation: 'Required unless _id or prescription is given' },
    { name: '_id', type: 'token', documentation: 'Logical id' },
    { name: 'prescription', type: 'reference', documentation: 'MedicationRequest id' },
    { name: 'status', type: 'token', documentation: 'completed | cancelled' },
    { name: 'whenhandedover', type: 'date', documentation: 'When it was handed over, e.g. ge2026-01-01' },
  ],
  AllergyIntolerance: [
    { name: 'patient', type: 'reference', documentation: 'Required unless _id is given' },
    { name: '_id', type: 'token', documentation: 'Logical id' },
    { name: 'clinical-status', type: 'token', documentation: 'active | inactive' },
    { name: 'code', type: 'token', documentation: 'DHA active ingredient, PPB HPT or ATC code, optionally system|code' },
  ],
  AdverseEvent: [
    { name: 'subject', type: 'reference', documentation: 'Patient; required unless _id is given' },
    { name: '_id', type: 'token', documentation: 'Logical id' },
  ],
  Provenance: [
    { name: 'target', type: 'reference', documentation: 'MedicationRequest/<id> or MedicationDispense/<id>; required unless _id is given' },
    { name: '_id', type: 'token', documentation: 'Logical id (mr-<line id> or md-<dispense line id>)' },
  ],
};

const SUPPORTED_PROFILE: Partial<Record<FhirResourceType, string>> = DHA_PROFILE;

export function capabilityStatement(base: string, version: string): FhirResource {
  return compact({
    resourceType: 'CapabilityStatement',
    status: 'active',
    date: new Date().toISOString().slice(0, 10),
    publisher: 'SynergyOne',
    kind: 'instance',
    software: { name: 'PharmTrack', version },
    implementation: { description: 'PharmTrack FHIR R4 read-only facade (Kenya DHA ePrescription profiles)', url: base },
    fhirVersion: '4.0.1',
    format: ['application/fhir+json', 'json'],
    implementationGuide: [DHA_IG.url],
    rest: [
      {
        mode: 'server',
        documentation: `Read and search only. Resources conform to ${DHA_IG.packageId} ${DHA_IG.version} where marked with a supportedProfile; writes go through the PharmTrack API.`,
        security: {
          service: [{ coding: [{ system: `${T}/restful-security-service`, code: 'OAuth' }] }],
          description: 'Bearer token from SynergyOne SSO. Every read of patient data is recorded in the access log.',
        },
        resource: FHIR_RESOURCES.map((type) => ({
          type,
          supportedProfile: SUPPORTED_PROFILE[type] ? [SUPPORTED_PROFILE[type]] : undefined,
          interaction: [{ code: 'read' }, { code: 'search-type' }],
          searchParam: [...SEARCH_PARAMS[type], { name: '_count', type: 'number', documentation: 'Page size, at most 200' }].map(({ name, type: t, documentation }) => ({
            name,
            type: t,
            documentation,
          })),
        })),
      },
    ],
  });
}
