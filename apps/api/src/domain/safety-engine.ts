import { atcChemicalSubgroup, atcMatches } from './codes';
import { allergyAlertSeverity, drugKey, INTERACTION_RANK, interactionAlertSeverity, pairKey, SEVERITY_RANK, subjectKey } from './dss-alert-key';
import { resolvePrecedence } from './knowledge-release';
import { HARD_STOP_REASON_MIN } from './types';
import type {
  AlertSeverity,
  AllergyClassRule,
  DoseLimit,
  DuplicateGroupRule,
  OverridePolicy,
  PatientSafetyContext,
  ProposedItem,
  RuleProvenance,
  SafetyAlert,
  SafetyOverride,
  SafetyRules,
} from './types';

/**
 * Pure medication-safety engine. Given a patient context, the items being
 * prescribed (or verified) and the rule base, returns graded alerts.
 *
 * Used by CliniTrack's prescription pad (real-time check before signing) and
 * again by PharmTrack at pharmacist verification.
 *
 * Alert keys follow the format shared with CliniTrack (dss-alert-key.ts), so
 * an override given in one system is recognised in the other. When several
 * rows raise the same key, the most severe one is kept.
 */
export function runSafetyChecks(
  patient: PatientSafetyContext,
  items: ProposedItem[],
  allRules: SafetyRules,
): SafetyAlert[] {
  // Where sources hold the same rule, the highest tier wins (DSS §4.6), as in a knowledge release.
  const rules = resolvePrecedence(allRules);
  const alerts: SafetyAlert[] = [];
  for (const item of items) {
    alerts.push(
      ...checkFormulary(item),
      ...checkAllergies(patient, item, rules.allergyClasses ?? [], rules.policy?.allergyGrading ?? 'CONFIRMED_SEVERE'),
      ...checkContraindications(patient, item, rules),
      ...checkDoseLimits(patient, item, rules.doseLimits),
      ...checkReproductive(patient, item),
    );
  }
  alerts.push(...checkInteractions(patient, items, rules), ...checkDuplicateTherapy(patient, items, rules.duplicateGroups ?? []));
  return dedupe(alerts);
}

/** Who stands behind a rule row: its source (and version), for the alert. */
function evidence(ruleRef: string, r: RuleProvenance): SafetyAlert['evidence'] {
  return { ruleRef, source: r.source?.trim() || 'Unattributed (entered before sources were recorded)', version: r.version ?? null };
}

function checkFormulary(item: ProposedItem): SafetyAlert[] {
  const { drug } = item;
  const base = { itemRef: item.ref, type: 'FORMULARY' as const, key: drugKey('FORMULARY', drug.hptCode) };
  switch (drug.formularyStatus) {
    case 'DISCONTINUED':
      return [{ ...base, severity: 'HARD_STOP', message: `${drug.genericName} is discontinued and cannot be prescribed.` }];
    case 'NON_FORMULARY':
      return [{ ...base, severity: 'WARNING', message: `${drug.genericName} is not on the formulary.` }];
    case 'RESTRICTED':
      return [{ ...base, severity: 'WARNING', message: `${drug.genericName} is a restricted drug and needs approval.` }];
    default:
      return [];
  }
}

/** The allergy classes the allergens (a drug's ATC code or class prefixes) belong to. */
function classesOf(allergens: string[], classes: AllergyClassRule[]): Set<string> {
  const out = new Set<string>();
  for (const c of classes) if (c.relation === 'MEMBER' && allergens.some((x) => atcMatches(c.atcPrefix, x))) out.add(c.classCode);
  return out;
}

function checkAllergies(patient: PatientSafetyContext, item: ProposedItem, classes: AllergyClassRule[], grading: 'CONFIRMED_SEVERE' | 'ANY_MATCH'): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  for (const a of patient.allergies) {
    if (a.agentType === 'NON_DRUG' || a.verificationStatus === 'REFUTED') continue;
    const atc = item.drug.atcCode;
    const byDrug = (a.drugId != null && a.drugId === item.drug.id) || (!!a.atcCode && a.atcCode.toUpperCase() === atc.toUpperCase());
    const prefixes = [...new Set([a.atcPrefix, ...(a.atcPrefixes ?? [])])].filter((p): p is string => !!p);
    const byPrefix = prefixes.some((p) => atcMatches(p, atc));
    const allergenClasses = classesOf(a.atcCode ? [a.atcCode] : prefixes, classes);
    const classRow = !byDrug && !byPrefix ? classes.find((c) => c.relation === 'MEMBER' && allergenClasses.has(c.classCode) && atcMatches(c.atcPrefix, atc)) : undefined;
    const crossRow =
      !byDrug && !byPrefix && !classRow ? classes.find((c) => c.relation === 'CROSS_REACTIVE' && allergenClasses.has(c.classCode) && atcMatches(c.atcPrefix, atc)) : undefined;
    if (!byDrug && !byPrefix && !classRow && !crossRow) continue;

    const graded: AlertSeverity = allergyAlertSeverity(byDrug ? 'SAME_DRUG' : 'SAME_CLASS', a, grading);
    const recorded = `Patient has a recorded ${a.severity.toLowerCase().replace('_', '-')} allergy to ${a.agentText}`;
    const base = { key: subjectKey('ALLERGY', a.id, item.drug.hptCode), itemRef: item.ref, type: 'ALLERGY' as const };
    if (crossRow) {
      out.push({
        ...base,
        severity: 'WARNING',
        message: `${recorded}. ${item.drug.genericName} is in a class that may cross-react (${crossRow.crossName ?? crossRow.atcPrefix}).${crossRow.note ? ` ${crossRow.note}` : ''}`,
        evidence: evidence(crossRow.id, crossRow),
      });
    } else if (classRow) {
      out.push({ ...base, severity: graded, message: `${recorded} (${item.drug.genericName} is in the same class: ${classRow.className.toLowerCase()}).`, evidence: evidence(classRow.id, classRow) });
    } else {
      out.push({ ...base, severity: graded, message: `${recorded}${byPrefix && !byDrug ? ` (same class as ${item.drug.genericName})` : ''}.` });
    }
  }
  return out;
}

function checkContraindications(patient: PatientSafetyContext, item: ProposedItem, rules: SafetyRules): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  for (const r of rules.contraindications) {
    if (!atcMatches(r.atcPrefix, item.drug.atcCode)) continue;
    const dx = patient.diagnoses.find(
      (d) => d.system === r.diagnosisSystem && d.code.toUpperCase().startsWith(r.diagnosisPrefix.toUpperCase()),
    );
    if (!dx) continue;
    out.push({
      key: subjectKey('CONTRAINDICATION', dx.code.toUpperCase(), item.drug.hptCode),
      itemRef: item.ref,
      type: 'CONTRAINDICATION',
      severity: r.severity,
      message: `${item.drug.genericName} is contraindicated with diagnosis ${dx.code}: ${r.rationale}`,
      evidence: evidence(r.id, r),
    });
  }
  return out;
}

function checkInteractions(patient: PatientSafetyContext, items: ProposedItem[], rules: SafetyRules): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  const policy = { majorBlocks: !!rules.policy?.majorInteractionBlocks };
  const pairMatches = (a: string, b: string, pa: string, pb: string) =>
    (atcMatches(pa, a) && atcMatches(pb, b)) || (atcMatches(pb, a) && atcMatches(pa, b));
  /** The most severe row for a pair (then the most specific, then by id, so the answer is stable). */
  const worst = (a: string, b: string) =>
    rules.interactions
      .filter((r) => pairMatches(a, b, r.atcPrefixA, r.atcPrefixB))
      .sort((x, y) => INTERACTION_RANK[x.severity] - INTERACTION_RANK[y.severity] || y.atcPrefixA.length + y.atcPrefixB.length - (x.atcPrefixA.length + x.atcPrefixB.length) || x.id.localeCompare(y.id))[0];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    // Against the other proposed items (each pair once).
    for (let j = i + 1; j < items.length; j++) {
      const other = items[j]!;
      const r = worst(item.drug.atcCode, other.drug.atcCode);
      if (!r) continue;
      out.push({
        key: pairKey('INTERACTION', item.drug.hptCode, other.drug.hptCode),
        itemRef: item.ref,
        type: 'INTERACTION',
        severity: interactionAlertSeverity(r.severity, policy),
        message: `${item.drug.genericName} + ${other.drug.genericName}: ${r.description}${r.management ? ` ${r.management}` : ''}`,
        evidence: evidence(r.id, r),
      });
    }
    // Against current medications.
    for (const med of patient.activeMedications) {
      if (med.drugId === item.drug.id) continue; // handled by duplicate therapy
      const r = worst(item.drug.atcCode, med.atcCode);
      if (!r) continue;
      out.push({
        key: pairKey('INTERACTION', item.drug.hptCode, med.hptCode),
        itemRef: item.ref,
        type: 'INTERACTION',
        severity: interactionAlertSeverity(r.severity, policy),
        message: `${item.drug.genericName} + current medication ${med.genericName}: ${r.description}${r.management ? ` ${r.management}` : ''}`,
        evidence: evidence(r.id, r),
      });
    }
  }
  return out;
}

/**
 * Why two drugs are duplicate therapy, or null. Same drug, same substance,
 * same ATC chemical subgroup (level 4), or both in a therapeutic group.
 * An exempt prefix (fluids, minerals, antidotes) is never a duplicate.
 */
export function duplicateReason(
  a: { id: string; atcCode: string },
  b: { id: string; atcCode: string },
  groups: DuplicateGroupRule[],
): { why: 'SAME_DRUG' | 'SAME_SUBSTANCE' | 'SAME_SUBGROUP' | 'GROUP'; group?: DuplicateGroupRule } | null {
  const x = a.atcCode.toUpperCase();
  const y = b.atcCode.toUpperCase();
  if (groups.some((g) => g.exempt && (atcMatches(g.atcPrefix, x) || atcMatches(g.atcPrefix, y)))) return null;
  if (a.id === b.id) return { why: 'SAME_DRUG' };
  if (x === y) return { why: 'SAME_SUBSTANCE' };
  if (x.length >= 5 && y.length >= 5 && atcChemicalSubgroup(x) === atcChemicalSubgroup(y)) return { why: 'SAME_SUBGROUP' };
  const names = new Set(groups.filter((g) => !g.exempt && atcMatches(g.atcPrefix, x)).map((g) => g.groupName));
  const group = groups.find((g) => !g.exempt && names.has(g.groupName) && atcMatches(g.atcPrefix, y));
  return group ? { why: 'GROUP', group } : null;
}

function checkDuplicateTherapy(patient: PatientSafetyContext, items: ProposedItem[], groups: DuplicateGroupRule[]): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  const describe = (r: NonNullable<ReturnType<typeof duplicateReason>>) => `both in the therapeutic group ${r.group!.groupName}`;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    for (let j = i + 1; j < items.length; j++) {
      const other = items[j]!;
      const r = duplicateReason(item.drug, other.drug, groups);
      if (!r) continue;
      out.push({
        key: pairKey('DUPLICATE_THERAPY', item.drug.hptCode, other.drug.hptCode),
        itemRef: item.ref,
        type: 'DUPLICATE_THERAPY',
        severity: 'WARNING',
        message:
          r.why === 'GROUP'
            ? `${item.drug.genericName} and ${other.drug.genericName} are ${describe(r)}.`
            : `${item.drug.genericName} and ${other.drug.genericName} are in the same therapeutic group (${atcChemicalSubgroup(item.drug.atcCode)}).`,
        ...(r.group ? { evidence: evidence(r.group.id, r.group) } : {}),
      });
    }
    for (const med of patient.activeMedications) {
      const r = duplicateReason(item.drug, { id: med.drugId, atcCode: med.atcCode }, groups);
      if (!r) continue;
      out.push({
        key: pairKey('DUPLICATE_THERAPY', item.drug.hptCode, med.hptCode),
        itemRef: item.ref,
        type: 'DUPLICATE_THERAPY',
        severity: 'WARNING',
        message:
          r.why === 'SAME_DRUG'
            ? `Patient is already taking ${med.genericName}.`
            : r.why === 'GROUP'
              ? `Patient is already taking ${med.genericName}; it and ${item.drug.genericName} are ${describe(r)}.`
              : `Patient is already taking ${med.genericName}, in the same therapeutic group as ${item.drug.genericName}.`,
        ...(r.group ? { evidence: evidence(r.group.id, r.group) } : {}),
      });
    }
  }
  return out;
}

/** Picks the dose-limit rules that apply to this item and patient. Drug-specific rules beat class rules. */
export function applicableDoseLimits(patient: PatientSafetyContext, item: ProposedItem, limits: DoseLimit[]): DoseLimit[] {
  const matches = limits.filter((l) => {
    if (l.drugId && l.drugId !== item.drug.id) return false;
    if (!l.drugId && (!l.atcPrefix || !atcMatches(l.atcPrefix, item.drug.atcCode))) return false;
    if (l.route && l.route.toUpperCase() !== item.route.toUpperCase()) return false;
    if (l.doseUnit.toLowerCase() !== item.doseUnit.toLowerCase()) return false;
    if (l.minAgeMonths != null && (patient.ageMonths == null || patient.ageMonths < l.minAgeMonths)) return false;
    if (l.maxAgeMonths != null && (patient.ageMonths == null || patient.ageMonths > l.maxAgeMonths)) return false;
    if (l.minWeightKg != null && (patient.weightKg == null || patient.weightKg < l.minWeightKg)) return false;
    if (l.maxWeightKg != null && (patient.weightKg == null || patient.weightKg > l.maxWeightKg)) return false;
    if (l.crClBelow != null && (patient.crClMlMin == null || patient.crClMlMin >= l.crClBelow)) return false;
    if (l.hepaticImpairment === true && !patient.hepaticImpairment) return false;
    if (l.perKg && patient.weightKg == null) return false;
    return true;
  });
  const drugSpecific = matches.filter((l) => l.drugId);
  return drugSpecific.length > 0 ? drugSpecific : matches;
}

function checkDoseLimits(patient: PatientSafetyContext, item: ProposedItem, limits: DoseLimit[]): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  const daily = item.dose * item.frequencyPerDay;
  for (const l of applicableDoseLimits(patient, item, limits)) {
    const factor = l.perKg ? patient.weightKg! : 1;
    const unit = item.doseUnit;
    const scope = describeScope(l);
    if (l.maxSingleDose != null && item.dose > l.maxSingleDose * factor) {
      out.push({
        key: subjectKey('DOSE_LIMIT', `${l.id}/single`, item.drug.hptCode),
        itemRef: item.ref,
        type: 'DOSE_LIMIT',
        severity: l.severity,
        evidence: evidence(l.id, l),
        message: `Single dose ${item.dose} ${unit} exceeds the maximum ${round(l.maxSingleDose * factor)} ${unit}${scope}.`,
      });
    }
    if (l.maxDailyDose != null && daily > l.maxDailyDose * factor) {
      out.push({
        key: subjectKey('DOSE_LIMIT', `${l.id}/daily`, item.drug.hptCode),
        itemRef: item.ref,
        type: 'DOSE_LIMIT',
        severity: l.severity,
        evidence: evidence(l.id, l),
        message: `Daily dose ${round(daily)} ${unit} exceeds the maximum ${round(l.maxDailyDose * factor)} ${unit}/day${scope}.`,
      });
    }
  }
  return out;
}

function describeScope(l: DoseLimit): string {
  const parts: string[] = [];
  if (l.perKg) parts.push('weight-based');
  if (l.crClBelow != null) parts.push(`CrCl < ${l.crClBelow} mL/min`);
  if (l.hepaticImpairment) parts.push('hepatic impairment');
  if (l.maxAgeMonths != null && l.maxAgeMonths < 216) parts.push('paediatric');
  return parts.length ? ` (${parts.join(', ')})` : '';
}

const REPRO_SEVERITY: Record<string, AlertSeverity | null> = {
  CONTRAINDICATED: 'HARD_STOP',
  AVOID: 'WARNING',
  CAUTION: 'INFO',
  SAFE: null,
  UNKNOWN: null,
};

function checkReproductive(patient: PatientSafetyContext, item: ProposedItem): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  if (patient.pregnant) {
    const sev = REPRO_SEVERITY[item.drug.pregnancyRisk];
    if (sev)
      out.push({
        key: drugKey('PREGNANCY', item.drug.hptCode),
        itemRef: item.ref,
        type: 'PREGNANCY',
        severity: sev,
        message: `${item.drug.genericName} in pregnancy: ${item.drug.pregnancyRisk.toLowerCase()}.`,
      });
  }
  if (patient.lactating) {
    const sev = REPRO_SEVERITY[item.drug.lactationRisk];
    if (sev)
      out.push({
        key: drugKey('LACTATION', item.drug.hptCode),
        itemRef: item.ref,
        type: 'LACTATION',
        severity: sev,
        message: `${item.drug.genericName} while breastfeeding: ${item.drug.lactationRisk.toLowerCase()}.`,
      });
  }
  return out;
}

/** One alert per line and key: the most severe wins, then the first raised. */
function dedupe(alerts: SafetyAlert[]): SafetyAlert[] {
  const seen = new Map<string, SafetyAlert>();
  for (const a of alerts) {
    const k = `${a.itemRef}\u0000${a.key}`;
    const prev = seen.get(k);
    if (!prev || SEVERITY_RANK[a.severity] < SEVERITY_RANK[prev.severity]) seen.set(k, a);
  }
  return [...seen.values()];
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface OverrideEvaluation {
  /** True when nothing blocks signing / dispensing. */
  canProceed: boolean;
  /** HARD_STOP alerts still blocking. */
  blocking: SafetyAlert[];
  /** Keys of blocking alerts that a consultant may override at this facility. */
  overridable: string[];
  /** WARNING alerts that still need an override reason. */
  unacknowledged: SafetyAlert[];
  /** Alerts with the override applied, for the override log. */
  overridden: (SafetyAlert & { reason: string; authorisedBy?: string })[];
}

/** Hard stops no one can override: a drug that is not available (discontinued or not on the formulary). */
const NEVER_OVERRIDABLE = new Set(['FORMULARY']);

/**
 * Policy: INFO needs nothing; WARNING needs an override with a reason (min 5
 * characters). HARD_STOP blocks, unless the facility allows consultant
 * overrides: then a consultant named in authorisedBy (not the person recording
 * it) and a reason of at least 15 characters let it through. Formulary hard
 * stops (discontinued drugs) are never overridable.
 */
export function evaluateOverrides(alerts: SafetyAlert[], overrides: SafetyOverride[], policy: OverridePolicy = { hardStopOverride: false }): OverrideEvaluation {
  const byKey = new Map(overrides.map((o) => [o.key, o]));
  const blocking: SafetyAlert[] = [];
  const overridable: string[] = [];
  const unacknowledged: SafetyAlert[] = [];
  const overridden: OverrideEvaluation['overridden'] = [];
  for (const a of alerts) {
    const o = byKey.get(a.key);
    if (a.severity === 'HARD_STOP') {
      const allowed = policy.hardStopOverride && !NEVER_OVERRIDABLE.has(a.type);
      const by = o?.authorisedBy?.trim();
      if (allowed && o && by && o.reason.trim().length >= HARD_STOP_REASON_MIN && by.toLowerCase() !== policy.actorId?.toLowerCase()) {
        overridden.push({ ...a, reason: o.reason.trim(), authorisedBy: by });
      } else {
        blocking.push(a);
        if (allowed) overridable.push(a.key);
      }
    } else if (a.severity === 'WARNING') {
      if (o && o.reason.trim().length >= 5) overridden.push({ ...a, reason: o.reason.trim() });
      else unacknowledged.push(a);
    }
  }
  return { canProceed: blocking.length === 0 && unacknowledged.length === 0, blocking, overridable, unacknowledged, overridden };
}
