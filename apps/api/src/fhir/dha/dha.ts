/**
 * Kenya Digital Health Agency (DHA) FHIR artefacts PharmTrack conforms to:
 * the Kenya ePrescription implementation guide (ke.fhir.eprescription,
 * https://fhir.dha.go.ke/erx/ImplementationGuide/ke.fhir.eprescription).
 *
 * Profile and extension URLs, naming systems (identifier systems), and code
 * lookups from PharmTrack's own values (TABLET, ORAL, a generic name, a
 * schedule) to the DHA code systems. The code lists are a vendored snapshot:
 * refresh them with `node scripts/fhir/fetch-dha-ig.mjs`.
 */
import { DHA_CODE_SYSTEMS } from './terminology.generated';

export const DHA_IG = {
  url: 'https://fhir.dha.go.ke/erx/ImplementationGuide/ke.fhir.eprescription',
  packageId: 'ke.fhir.eprescription',
  version: '0.1.0',
  capabilityStatement: 'https://fhir.dha.go.ke/erx/CapabilityStatement/kenya-eprescription-server',
};

const SD = 'https://fhir.dha.go.ke/erx/StructureDefinition';
export const DHA_PROFILE = {
  Medication: `${SD}/ke-medication`,
  MedicationRequest: `${SD}/ke-medication-request`,
  MedicationDispense: `${SD}/ke-medication-dispense`,
  AllergyIntolerance: `${SD}/ke-allergy-intolerance`,
  Provenance: `${SD}/ke-provenance`,
} as const;

export const DHA_EXT = {
  controlledSubstance: `${SD}/controlled-substance-schedule`,
  refillAuthorization: `${SD}/refill-authorization`,
  dispenseNotification: `${SD}/dispense-notification`,
  insurancePreAuthorization: `${SD}/insurance-pre-authorization`,
  digitalSignature: `${SD}/prescription-digital-signature`,
} as const;

/** Identifier systems (the guide's NamingSystems). */
const NS = 'https://ilm-hie.dha.go.ke/fhir/NamingSystem';
export const DHA_NS = {
  prescription: `${NS}/prescription-identifier`,
  dispense: `${NS}/dispense-identifier`,
  medication: `${NS}/medication-identifier`,
  allergy: `${NS}/allergy-identifier`,
  encounter: `${NS}/encounter-identifier`,
  facility: `${NS}/facility-code`,
  location: `${NS}/location-code`,
  medicalLicence: `${NS}/medical-licence`,
  nationalId: `${NS}/national-id`,
} as const;

const TS = 'https://fhir.dha.go.ke/terminology/CodeSystem';
export const DHA_CS = {
  genericProducts: `${TS}/generic-products-cs`,
  activeComponents: DHA_CODE_SYSTEMS['active-components-cs'].url,
  formulation: DHA_CODE_SYSTEMS['formulation-cs'].url,
  route: DHA_CODE_SYSTEMS['route-of-administration-cs'].url,
  manifestation: DHA_CODE_SYSTEMS['manifestation-cs'].url,
  controlledSchedule: DHA_CODE_SYSTEMS['controlled-substance-schedule'].url,
} as const;

export interface Coding {
  system: string;
  code: string;
  display?: string;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** display (normalised) → code, for one vendored code system. */
function byDisplay(id: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const [code, display] of Object.entries(DHA_CODE_SYSTEMS[id].concepts)) if (!m.has(norm(display))) m.set(norm(display), code);
  return m;
}

function lookup(id: string, value: string | null | undefined, aliases: Record<string, string> = {}): Coding | undefined {
  if (!value?.trim()) return undefined;
  const cs = DHA_CODE_SYSTEMS[id];
  const v = norm(value);
  const code = aliases[v] ?? (cs.concepts[value.trim()] ? value.trim() : undefined) ?? cache(id).get(v);
  return code && cs.concepts[code] ? { system: cs.url, code, display: cs.concepts[code] } : undefined;
}

const caches = new Map<string, Map<string, string>>();
function cache(id: string) {
  let m = caches.get(id);
  if (!m) caches.set(id, (m = byDisplay(id)));
  return m;
}

/** PharmTrack's route values (drug master, prescriptions, CliniTrack orders) → DHA route codes. */
const ROUTE_ALIASES: Record<string, string> = {
  po: 'RT10025', 'per os': 'RT10025', 'by mouth': 'RT10025',
  iv: 'RT10036', 'iv infusion': 'RT10036', 'iv bolus': 'RT10036',
  im: 'RT10013',
  sc: 'RT10029', sq: 'RT10029', subcut: 'RT10029', 'sub cut': 'RT10029',
  id: 'RT10012',
  sl: 'RT10030',
  pr: 'RT10028', 'per rectum': 'RT10028',
  pv: 'RT10035', 'per vagina': 'RT10035',
  inhaled: 'RT10007', inh: 'RT10007',
  nebulised: 'RT10039', nebulized: 'RT10039', neb: 'RT10039',
  eye: 'RT10024', ocular: 'RT10024',
  ear: 'RT10026',
  nasal: 'RT10023', intranasal: 'RT10023',
  'it': 'RT10017',
  td: 'RT10032',
};
export const dhaRoute = (route: string | null | undefined) => lookup('route-of-administration-cs', route, ROUTE_ALIASES);

/**
 * PharmTrack's dosage forms → DHA formulation codes. The DHA list has no plain
 * "Tablet" or "Capsule"; PPB codes them "Tab" (DF10501) and "cap" (DF10037).
 */
const FORM_ALIASES: Record<string, string> = {
  tablet: 'DF10501', tablets: 'DF10501', tab: 'DF10501',
  capsule: 'DF10037', capsules: 'DF10037', cap: 'DF10037',
  injection: 'DF10595', injectable: 'DF10250', vial: 'DF10595', ampoule: 'DF10595',
  syrup: 'DF10498',
  suspension: 'DF10464', 'oral suspension': 'DF10478',
  'oral solution': 'DF10439', 'iv solution': 'DF10435', 'intravenous solution': 'DF10435',
  cream: 'DF10141',
  ointment: 'DF10348',
  drops: 'DF10172', 'eye drops': 'DF10172', 'ear drops': 'DF10172',
  inhaler: 'DF10248',
  suppository: 'DF10458', pessary: 'DF10461',
  powder: 'DF10401',
  gel: 'DF10213',
  lotion: 'DF10321',
  patch: 'DF10366',
  spray: 'DF10449',
  liquid: 'DF10310',
  elixir: 'DF10192',
  'film coated tablet': 'DF10594', 'tablet film coated': 'DF10594',
  'dispersible tablet': 'DF10519',
  'chewable tablet': 'DF10552',
  'effervescent tablet': 'DF10523',
};
export const dhaForm = (form: string | null | undefined) => lookup('formulation-cs', form, FORM_ALIASES);

/**
 * Active ingredients of a generic name, coded from the DHA active components
 * list. "A + B" and "A/B" are combinations. An ingredient not found is left
 * uncoded (text only).
 */
export function dhaIngredients(genericName: string): { text: string; coding?: Coding }[] {
  return genericName
    .split(/\s*(?:\+|\/|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((text) => ({ text, coding: lookup('active-components-cs', text) }));
}

export const dhaManifestation = (text: string | null | undefined) => lookup('manifestation-cs', text, { 'skin rash': 'RASH', hives: 'URTICARIA', wheeze: 'BRONCHOSPASM', wheezing: 'BRONCHOSPASM', swelling: 'OEDEMA', 'shortness of breath': 'DYSPNOEA' });

/** PharmTrack's ControlledSchedule → the Pharmacy and Poisons Act schedule (I to IV; V has no DHA code). */
export function dhaSchedule(schedule: string | null | undefined): Coding | undefined {
  const m = /^SCHEDULE_(\d)$/.exec(schedule ?? '');
  const roman = m ? ['I', 'II', 'III', 'IV'][Number(m[1]) - 1] : undefined;
  return roman ? lookup('controlled-substance-schedule', `schedule-${roman}`) : undefined;
}

/** True for a code the DHA generic products list uses (PPB HPT generic codes, GE…). */
export const isGenericProductCode = (code: string | null | undefined) => !!code && /^GE\d+(?:-\d+)?$/.test(code);

/** UCUM codes for the units PharmTrack records. Countable units ("tablet") are UCUM "1" with the unit as text, as the guide's examples do. */
const UCUM: Record<string, string> = { mg: 'mg', g: 'g', mcg: 'ug', ug: 'ug', µg: 'ug', kg: 'kg', ml: 'mL', l: 'L', iu: '[iU]', unit: '[iU]', units: '[iU]', mmol: 'mmol', meq: 'meq', '%': '%' };
const COUNTABLE = /^(tablet|tab|capsule|cap|vial|ampoule|amp|sachet|bottle|tube|patch|suppository|pessary|inhaler|dose|puff|drop|each|piece|pack|device|kit|unit dose)s?$/i;

export function ucumQuantity(value: number | undefined, unit: string | null | undefined): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const u = (unit ?? '').trim();
  const code = UCUM[u.toLowerCase()];
  if (code) return { value, unit: u, system: 'http://unitsofmeasure.org', code };
  if (COUNTABLE.test(u)) return { value, unit: u.toLowerCase(), system: 'http://unitsofmeasure.org', code: '1' };
  return u ? { value, unit: u } : { value };
}

/** HL7 timing abbreviations (extensible binding) for the frequency codes Kenyan prescribers write. */
const TIMING: Record<string, string> = { OD: 'QD', QD: 'QD', DAILY: 'QD', BD: 'BID', BID: 'BID', TDS: 'TID', TID: 'TID', QDS: 'QID', QID: 'QID', MANE: 'AM', NOCTE: 'BED', ON: 'BED', Q4H: 'Q4H', Q6H: 'Q6H', Q8H: 'Q8H', Q12H: 'BID', QOD: 'QOD' };
export function timingCode(frequency: string) {
  const code = TIMING[frequency.trim().toUpperCase()];
  return code
    ? { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation', code }], text: frequency }
    : { text: frequency };
}

/** HL7 v3 substitution reasons (required binding): only these can be coded from a free-text note. */
export function substitutionReason(note: string | null | undefined): Coding | undefined {
  const n = (note ?? '').toLowerCase();
  const S = 'http://terminology.hl7.org/CodeSystem/v3-ActReason';
  if (/stock|unavailable|not available/.test(n)) return { system: S, code: 'OS', display: 'out of stock' };
  if (/formulary|policy/.test(n)) return { system: S, code: 'FP', display: 'formulary policy' };
  if (/continu/.test(n)) return { system: S, code: 'CT', display: 'continuing therapy' };
  if (/regulat/.test(n)) return { system: S, code: 'RR', display: 'regulatory requirement' };
  return undefined;
}

/** The name of a DHA active component code (AC…), for searches by ingredient. */
export const activeComponentName = (code: string) => DHA_CODE_SYSTEMS['active-components-cs'].concepts[code];
