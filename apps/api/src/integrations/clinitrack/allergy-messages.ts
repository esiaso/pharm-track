import { Coding, HPT_SYSTEMS, MessageRefused } from './fhir-messages';

/**
 * Allergies between CliniTrack and PharmTrack, as FHIR R4 AllergyIntolerance
 * (CliniTrack: apps/api/src/integration/allergy.ts). They come with each
 * `order.placed`, and both ways as `allergy.recorded` when one is added or
 * changed. Each system keeps its own record and names the other's in
 * `identifier`; `meta.lastUpdated` says when it last changed, so a message
 * that arrives late changes nothing. Pure functions.
 */
export const ALLERGY_ID = { clinitrack: 'https://clinitrack.synergyone.ke/allergy', pharmtrack: 'https://pharmtrack.synergyone.ke/allergy' };
export const ATC_SYSTEM = 'http://www.whocc.no/atc';
const LIFE_THREATENING_EXT = 'https://pharmtrack.synergyone.ke/fhir/StructureDefinition/life-threatening';
const T = 'http://terminology.hl7.org/CodeSystem';
const REACTION_UNKNOWN = 'Not recorded';

export interface IncomingAllergy {
  clinitrackId: string;
  /** PharmTrack's own id, when the allergy was recorded here or is linked to one that was. */
  pharmtrackId?: string;
  updatedAt: Date;
  text: string;
  /** The drug's codes, without the ATC groups. */
  codings: Coding[];
  /** ATC codes of the drug, or every ATC group of the drug class. */
  atc: string[];
  /** A food or something in the environment: never a medicine. */
  nonDrug: boolean;
  reaction?: string;
  severity: 'MILD' | 'MODERATE' | 'SEVERE';
  verificationStatus: 'UNCONFIRMED' | 'CONFIRMED' | 'REFUTED';
  status: 'ACTIVE' | 'INACTIVE' | 'ENTERED_IN_ERROR';
  recorder: string;
}

type Res = Record<string, any>;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown): Res[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** Reads one AllergyIntolerance from CliniTrack. Throws MessageRefused with what is wrong with it. */
export function readAllergy(r: Res): IncomingAllergy {
  if (r?.resourceType !== 'AllergyIntolerance') throw new MessageRefused('allergy.recorded must carry an AllergyIntolerance.');
  const id = (system: string) => str(list(r.identifier).find((i) => i.system === system)?.value);
  const clinitrackId = id(ALLERGY_ID.clinitrack) || str(r.id);
  if (!clinitrackId) throw new MessageRefused('An AllergyIntolerance needs its CliniTrack id.');
  const name = `AllergyIntolerance/${clinitrackId}`;
  const updatedAt = new Date(str(r.meta?.lastUpdated));
  if (Number.isNaN(updatedAt.getTime())) throw new MessageRefused(`${name} needs meta.lastUpdated.`);
  const text = str(r.code?.text) || str(list(r.code?.coding).find((c) => str(c.display))?.display);
  if (!text) throw new MessageRefused(`${name} names no substance (code.text).`);
  const severity = str(list(r.reaction)[0]?.severity).toUpperCase();
  if (!['MILD', 'MODERATE', 'SEVERE'].includes(severity)) throw new MessageRefused(`${name} needs reaction.severity mild, moderate or severe.`);
  const code = (c: Res | undefined) => str(list(c?.coding)[0]?.code).toLowerCase();
  const verification = code(r.verificationStatus);
  if (!['unconfirmed', 'confirmed', 'refuted', 'entered-in-error'].includes(verification)) throw new MessageRefused(`${name} has an unknown verificationStatus "${verification}".`);
  const inError = verification === 'entered-in-error';
  const codings = list(r.code?.coding).map((c) => ({ system: str(c.system), code: str(c.code), display: str(c.display) })).filter((c) => c.code);
  const reaction = str(list(list(r.reaction)[0]?.manifestation)[0]?.text);
  return {
    clinitrackId,
    pharmtrackId: id(ALLERGY_ID.pharmtrack) || undefined,
    updatedAt,
    text,
    codings: codings.filter((c) => c.system !== ATC_SYSTEM),
    atc: [...new Set(codings.filter((c) => c.system === ATC_SYSTEM).map((c) => c.code.toUpperCase()))],
    nonDrug: ['food', 'environment'].includes(str(r.category?.[0])),
    reaction: reaction && reaction !== REACTION_UNKNOWN ? reaction : undefined,
    severity: severity as IncomingAllergy['severity'],
    verificationStatus: inError ? 'UNCONFIRMED' : (verification.toUpperCase() as IncomingAllergy['verificationStatus']),
    status: inError ? 'ENTERED_IN_ERROR' : ['inactive', 'resolved'].includes(code(r.clinicalStatus)) ? 'INACTIVE' : 'ACTIVE',
    recorder: str(r.recorder?.display) || 'clinitrack',
  };
}

export interface OutgoingAllergy {
  allergyId: string;
  externalId?: string | null;
  patientId: string;
  agentType: string;
  agentText: string;
  hptCode?: string | null;
  atcCode?: string | null;
  reaction?: string | null;
  severity: string;
  verificationStatus: string;
  status: string;
  /** When it was recorded or changed here. */
  updatedAt: string;
}

/** `allergy.recorded` for CliniTrack: an allergy recorded, or changed, by the pharmacy. */
export function allergyResource(a: OutgoingAllergy, recorder?: string) {
  const inError = a.status === 'ENTERED_IN_ERROR';
  const coding = [
    ...(a.hptCode ? [{ system: HPT_SYSTEMS[0], code: a.hptCode, display: a.agentText }] : []),
    ...(a.atcCode ? [{ system: ATC_SYSTEM, code: a.atcCode }] : []),
  ];
  const lifeThreatening = a.severity === 'LIFE_THREATENING';
  return {
    resourceType: 'AllergyIntolerance',
    id: a.allergyId,
    meta: { lastUpdated: a.updatedAt },
    identifier: [{ system: ALLERGY_ID.pharmtrack, value: a.allergyId }, ...(a.externalId ? [{ system: ALLERGY_ID.clinitrack, value: a.externalId }] : [])],
    ...(inError ? {} : { clinicalStatus: { coding: [{ system: `${T}/allergyintolerance-clinical`, code: a.status.toLowerCase() }] } }),
    verificationStatus: { coding: [{ system: `${T}/allergyintolerance-verification`, code: inError ? 'entered-in-error' : a.verificationStatus.toLowerCase() }] },
    type: 'allergy',
    ...(a.agentType === 'NON_DRUG' ? {} : { category: ['medication'] }),
    code: { ...(coding.length ? { coding } : {}), text: a.agentText },
    patient: { reference: `Patient/${a.patientId}` },
    ...(recorder ? { recorder: { display: recorder } } : {}),
    reaction: [
      {
        manifestation: [{ text: a.reaction || REACTION_UNKNOWN }],
        // FHIR stops at severe; the extension says it was graded above that here.
        severity: lifeThreatening ? 'severe' : a.severity.toLowerCase(),
        ...(lifeThreatening ? { extension: [{ url: LIFE_THREATENING_EXT, valueBoolean: true }] } : {}),
      },
    ],
  };
}
