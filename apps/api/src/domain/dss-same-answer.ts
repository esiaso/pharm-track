/**
 * The "same answer" harness (DSS build prompt §10): a fixed set of sample
 * patients and prescriptions, run on one knowledge release, must give the same
 * alert keys and severities in PharmTrack and in CliniTrack.
 *
 * The cases live in apps/api/test/fixtures/dss-same-answer/cases.json and the
 * agreed answers in expected.json. PharmTrack's test runs its engine on the
 * release and compares with expected.json; CliniTrack runs its local engine on
 * the same release and cases (phase 2, once it loads releases) and compares
 * with the same file, for the rule types it supports (SHARED_TYPES).
 */
import { buildRelease, rulesFromRelease, type ReleaseInput } from './knowledge-release';
import { STARTER_SOURCE, STARTER_VERSION, starterAllergyClasses, starterContraindications, starterDoseLimits, starterDuplicateGroups, starterInteractions } from './dss-starter';
import { runSafetyChecks } from './safety-engine';
import type { AlertSeverity, DrugFacts, PatientSafetyContext, SafetyAlertType, SafetyRules } from './types';

/** Rule types both systems run at prescribing today. The others are PharmTrack-only until CliniTrack loads them from releases. */
export const SHARED_TYPES: SafetyAlertType[] = ['ALLERGY', 'INTERACTION', 'DUPLICATE_THERAPY'];

export interface CaseDrug {
  hptCode: string;
  atcCode: string;
  genericName: string;
  pregnancyRisk?: DrugFacts['pregnancyRisk'];
  lactationRisk?: DrugFacts['lactationRisk'];
  formularyStatus?: DrugFacts['formularyStatus'];
}

export interface CaseAllergy {
  id: string;
  agentType: 'DRUG' | 'DRUG_CLASS' | 'NON_DRUG';
  agentText: string;
  /** DRUG allergies: the drug, by HPT code. */
  hptCode?: string;
  /** DRUG_CLASS allergies: the class, by ATC prefix. */
  atcPrefix?: string;
  severity: PatientSafetyContext['allergies'][number]['severity'];
  verificationStatus: PatientSafetyContext['allergies'][number]['verificationStatus'];
}

export interface SameAnswerCase {
  id: string;
  title: string;
  patient: {
    ageMonths?: number;
    weightKg?: number;
    pregnant?: boolean;
    lactating?: boolean;
    crClMlMin?: number;
    hepaticImpairment?: boolean;
    diagnoses: PatientSafetyContext['diagnoses'];
    allergies: CaseAllergy[];
    /** Medicines the patient takes now, by HPT code. */
    currentMedicines: string[];
  };
  lines: { hptCode: string; dose: number; doseUnit: string; frequencyPerDay: number; route: string }[];
}

export interface SameAnswerFile {
  formatVersion: 1;
  drugs: CaseDrug[];
  cases: SameAnswerCase[];
}

export interface Answer {
  key: string;
  type: SafetyAlertType;
  severity: AlertSeverity;
}

/** A pretend facility in the starter release that grades allergies ANY_MATCH, so the cases run under both gradings. */
export const ANY_MATCH_FACILITY = 'SAME-ANSWER-ANY-MATCH';

/** The starter knowledge as a release document (fixed ids, so the answer never depends on a database). */
export function starterRelease(version = '2026.12.1', majorInteractionBlocks = true) {
  const prov = (kind: string, ref: string | undefined, i: number, source = STARTER_SOURCE) => ({
    id: `starter.${kind}.${(ref ?? String(i)).replace(/[:+]/g, '.')}`,
    source,
    version: STARTER_VERSION,
    tier: 'STARTER' as const,
    externalRef: ref ?? null,
  });
  const input: ReleaseInput = {
    version,
    policy: { majorInteractionBlocks, allergyGrading: 'CONFIRMED_SEVERE', facilities: { [ANY_MATCH_FACILITY]: { allergyGrading: 'ANY_MATCH' } } },
    sources: [],
    interactions: starterInteractions().map((r, i) => ({ ...prov('interaction', r.externalRef, i, r.source), atcPrefixA: r.atcPrefixA, atcPrefixB: r.atcPrefixB, severity: r.severity, description: r.description, management: r.management ?? null })),
    contraindications: starterContraindications().map((r, i) => ({ ...prov('contraindication', r.externalRef, i), atcPrefix: r.atcPrefix, diagnosisSystem: r.diagnosisSystem, diagnosisPrefix: r.diagnosisPrefix, severity: r.severity, rationale: r.rationale })),
    doseLimits: starterDoseLimits().map((r, i) => ({
      ...prov('dose-limit', r.externalRef, i),
      hptCode: r.hptCode ?? null,
      atcPrefix: r.atcPrefix ?? null,
      route: r.route ?? null,
      minAgeMonths: r.minAgeMonths ?? null,
      maxAgeMonths: r.maxAgeMonths ?? null,
      minWeightKg: r.minWeightKg ?? null,
      maxWeightKg: r.maxWeightKg ?? null,
      crClBelow: r.crClBelow ?? null,
      hepaticImpairment: r.hepaticImpairment ?? null,
      doseUnit: r.doseUnit,
      perKg: r.perKg,
      maxSingleDose: r.maxSingleDose ?? null,
      maxDailyDose: r.maxDailyDose ?? null,
      severity: r.severity,
      note: r.note ?? null,
    })),
    allergyClasses: starterAllergyClasses().map((r, i) => ({ ...prov('allergy-class', r.externalRef, i), classCode: r.classCode, className: r.className, relation: r.relation, atcPrefix: r.atcPrefix, crossName: r.crossName ?? null, note: r.note ?? null, terms: r.terms })),
    duplicateGroups: starterDuplicateGroups().map((r, i) => ({ ...prov('duplicate-group', r.externalRef, i), groupName: r.groupName, atcPrefix: r.atcPrefix, exempt: r.exempt })),
  };
  return buildRelease(input);
}

/** PharmTrack's answer for one case. Drugs use their HPT code as id. */
export function answerFor(file: SameAnswerFile, c: SameAnswerCase, rules: SafetyRules): Answer[] {
  const drugs = new Map(file.drugs.map((d) => [d.hptCode, d]));
  const facts = (hpt: string): DrugFacts => {
    const d = drugs.get(hpt);
    if (!d) throw new Error(`Case ${c.id}: drug ${hpt} is not in the drug list`);
    return {
      id: d.hptCode,
      hptCode: d.hptCode,
      atcCode: d.atcCode,
      genericName: d.genericName,
      route: 'ORAL',
      formularyStatus: d.formularyStatus ?? 'ACTIVE',
      pregnancyRisk: d.pregnancyRisk ?? 'UNKNOWN',
      lactationRisk: d.lactationRisk ?? 'UNKNOWN',
    };
  };
  const { allergies, currentMedicines, ...rest } = c.patient;
  const patient: PatientSafetyContext = {
    patientId: c.id,
    ...rest,
    allergies: allergies.map((a) => ({
      id: a.id,
      agentType: a.agentType,
      agentText: a.agentText,
      severity: a.severity,
      verificationStatus: a.verificationStatus,
      drugId: a.hptCode ?? null,
      atcCode: a.hptCode ? facts(a.hptCode).atcCode : null,
      atcPrefix: a.atcPrefix ?? null,
    })),
    activeMedications: currentMedicines.map((h) => ({ drugId: h, hptCode: h, atcCode: facts(h).atcCode, genericName: facts(h).genericName })),
  };
  const items = c.lines.map((l, i) => ({ ref: `line-${i + 1}`, drug: facts(l.hptCode), dose: l.dose, doseUnit: l.doseUnit, frequencyPerDay: l.frequencyPerDay, route: l.route }));
  return normalise(runSafetyChecks(patient, items, rules).map((a) => ({ key: a.key, type: a.type, severity: a.severity })));
}

/** One entry per key (the most severe), sorted: the form both systems compare. */
export function normalise(answers: Answer[]): Answer[] {
  const rank: Record<AlertSeverity, number> = { HARD_STOP: 0, WARNING: 1, INFO: 2 };
  const byKey = new Map<string, Answer>();
  for (const a of answers) {
    const p = byKey.get(a.key);
    if (!p || rank[a.severity] < rank[p.severity]) byKey.set(a.key, a);
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Differences between two answers for the given rule types: missing keys, extra keys and severity mismatches. */
export function compareAnswers(expected: Answer[], actual: Answer[], types: SafetyAlertType[] = SHARED_TYPES): string[] {
  const keep = (xs: Answer[]) => new Map(normalise(xs.filter((x) => types.includes(x.type))).map((x) => [x.key, x]));
  const e = keep(expected);
  const a = keep(actual);
  const out: string[] = [];
  for (const [k, x] of e) {
    const y = a.get(k);
    if (!y) out.push(`missing ${k} (${x.severity})`);
    else if (y.severity !== x.severity) out.push(`${k}: expected ${x.severity}, got ${y.severity}`);
  }
  for (const [k, y] of a) if (!e.has(k)) out.push(`unexpected ${k} (${y.severity})`);
  return out;
}

/** Runs every case on a release. */
export function answerAll(file: SameAnswerFile, rules: SafetyRules): Record<string, Answer[]> {
  return Object.fromEntries(file.cases.map((c) => [c.id, answerFor(file, c, rules)]));
}

export { rulesFromRelease };
