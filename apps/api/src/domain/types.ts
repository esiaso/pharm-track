/** Framework-free domain types used by the pure rule engines. */

export type AlertSeverity = 'INFO' | 'WARNING' | 'HARD_STOP';
export type SafetyAlertType =
  | 'ALLERGY'
  | 'INTERACTION'
  | 'CONTRAINDICATION'
  | 'DUPLICATE_THERAPY'
  | 'DOSE_LIMIT'
  | 'PREGNANCY'
  | 'LACTATION'
  | 'FORMULARY'
  | 'EARLY_REFILL';
export type ReproductiveRisk = 'UNKNOWN' | 'SAFE' | 'CAUTION' | 'AVOID' | 'CONTRAINDICATED';
export type FormularyStatus = 'ACTIVE' | 'RESTRICTED' | 'NON_FORMULARY' | 'DISCONTINUED';
export type InteractionSeverity = 'MINOR' | 'MODERATE' | 'MAJOR' | 'CONTRAINDICATED';

export interface DrugFacts {
  id: string;
  genericName: string;
  atcCode: string;
  hptCode: string;
  route: string;
  formularyStatus: FormularyStatus;
  pregnancyRisk: ReproductiveRisk;
  lactationRisk: ReproductiveRisk;
}

export interface PatientSafetyContext {
  patientId: string;
  ageMonths?: number;
  weightKg?: number;
  pregnant?: boolean;
  lactating?: boolean;
  /** Creatinine clearance, mL/min. */
  crClMlMin?: number;
  hepaticImpairment?: boolean;
  diagnoses: { system: 'ICD10' | 'ICD11'; code: string }[];
  allergies: {
    id: string;
    agentType: 'DRUG' | 'DRUG_CLASS' | 'NON_DRUG';
    drugId?: string | null;
    /** ATC code of the drug the patient is allergic to (for a DRUG allergy), used to find its allergy class. */
    atcCode?: string | null;
    atcPrefix?: string | null;
    /** Further ATC groups, for a class that has several. */
    atcPrefixes?: string[];
    agentText: string;
    severity: 'MILD' | 'MODERATE' | 'SEVERE' | 'LIFE_THREATENING';
    verificationStatus: 'UNCONFIRMED' | 'CONFIRMED' | 'REFUTED';
  }[];
  /** Medicines the patient is currently taking (from medication history). */
  activeMedications: { drugId: string; atcCode: string; hptCode: string; genericName: string }[];
}

export interface ProposedItem {
  /** Caller's index or id, echoed back on alerts. */
  ref: string;
  drug: DrugFacts;
  dose: number;
  doseUnit: string;
  frequencyPerDay: number;
  route: string;
}

/** Where a rule row came from; every alert names it (DSS §4.6). */
export interface RuleProvenance {
  source?: string | null;
  version?: string | null;
  externalRef?: string | null;
  /** Kind of source, for precedence: FACILITY_MTC over NATIONAL over LICENSED over STARTER. */
  tier?: 'STARTER' | 'LICENSED' | 'NATIONAL' | 'FACILITY_MTC' | null;
}

export interface InteractionRule extends RuleProvenance {
  id: string;
  atcPrefixA: string;
  atcPrefixB: string;
  severity: InteractionSeverity;
  description: string;
  management?: string | null;
}

export interface ContraindicationRule extends RuleProvenance {
  id: string;
  atcPrefix: string;
  diagnosisSystem: 'ICD10' | 'ICD11';
  diagnosisPrefix: string;
  severity: AlertSeverity;
  rationale: string;
}

export interface DoseLimit extends RuleProvenance {
  id: string;
  drugId?: string | null;
  atcPrefix?: string | null;
  route?: string | null;
  minAgeMonths?: number | null;
  maxAgeMonths?: number | null;
  minWeightKg?: number | null;
  maxWeightKg?: number | null;
  crClBelow?: number | null;
  hepaticImpairment?: boolean | null;
  doseUnit: string;
  perKg: boolean;
  maxSingleDose?: number | null;
  maxDailyDose?: number | null;
  severity: AlertSeverity;
  note?: string | null;
}

/**
 * One row of an allergy class. MEMBER rows list the ATC prefixes in the class
 * (an allergy to any member covers the whole class). CROSS_REACTIVE rows list
 * a class that may cross-react: a warning rather than a stop.
 */
export interface AllergyClassRule extends RuleProvenance {
  id: string;
  classCode: string;
  className: string;
  relation: 'MEMBER' | 'CROSS_REACTIVE';
  atcPrefix: string;
  /** CROSS_REACTIVE rows: the name of the cross-reacting group, e.g. "cephalosporins". */
  crossName?: string | null;
  note?: string | null;
  /** MEMBER rows: words that name the class or a member in free text (used by CliniTrack). */
  terms?: string[];
}

/** Therapeutic groups where two different drugs are still duplicate therapy, and ATC prefixes that never are (exempt). */
export interface DuplicateGroupRule extends RuleProvenance {
  id: string;
  groupName: string;
  atcPrefix: string;
  exempt: boolean;
}

export interface SafetyPolicy {
  /** MAJOR interactions block like CONTRAINDICATED (DSS open item 5). Off: MAJOR is a warning. */
  majorInteractionBlocks?: boolean;
  /** How severe an allergy match is (per facility). Default CONFIRMED_SEVERE. */
  allergyGrading?: 'CONFIRMED_SEVERE' | 'ANY_MATCH';
}

export interface SafetyRules {
  interactions: InteractionRule[];
  contraindications: ContraindicationRule[];
  doseLimits: DoseLimit[];
  allergyClasses?: AllergyClassRule[];
  duplicateGroups?: DuplicateGroupRule[];
  policy?: SafetyPolicy;
}

export interface SafetyAlert {
  /** Stable key; overrides refer to it. */
  key: string;
  itemRef: string;
  type: SafetyAlertType;
  severity: AlertSeverity;
  message: string;
  /** The rule row that raised it and where that row came from. */
  evidence?: { ruleRef: string; source: string; version?: string | null };
}

export interface SafetyOverride {
  key: string;
  reason: string;
  /** Consultant who authorised overriding a HARD_STOP (only where the facility allows it). */
  authorisedBy?: string;
}

/** A facility's override policy. */
export interface OverridePolicy {
  /** Lets a consultant authorise overriding a hard stop (off by default). */
  hardStopOverride: boolean;
  /** The user recording the override; a consultant cannot be the same person at verification. */
  actorId?: string;
}

/** Shortest reason accepted for overriding a hard stop. */
export const HARD_STOP_REASON_MIN = 15;
