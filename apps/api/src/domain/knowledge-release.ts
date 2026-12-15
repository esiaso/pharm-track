/**
 * Knowledge releases (DSS §4.6 and §6.2). Pure functions:
 *
 * - resolvePrecedence: when two sources hold the same rule (the same drug pair,
 *   the same drug and condition, ...), keep the rows of the highest tier:
 *   facility MTC over national guideline over licensed base over starter.
 *   PharmTrack's engine and the release use the same function, so a check gives
 *   the same answer whichever system runs it.
 * - buildRelease: the canonical JSON export of every active medication rule,
 *   after precedence, and its sha256.
 * - rulesFromRelease: turns a release back into engine rules (CliniTrack's
 *   loader and the "same answer" test use it).
 */
import { createHash } from 'node:crypto';
import { DSS_SHARED_VERSION, type AllergyGrading } from './dss-alert-key';
import { ruleKey, type RuleKind } from './content';
import type { AllergyClassRule, ContraindicationRule, DoseLimit, DuplicateGroupRule, InteractionRule, SafetyPolicy, SafetyRules } from './types';

export const RELEASE_FORMAT = 'pharmtrack.dss.knowledge-release';
export const RELEASE_FORMAT_VERSION = 1;

export type KnowledgeTier = 'STARTER' | 'LICENSED' | 'NATIONAL' | 'FACILITY_MTC';
/** Higher wins. Rows with no tier (entered before rule sets existed) count as LICENSED. */
export const TIER_RANK: Record<KnowledgeTier, number> = { STARTER: 0, LICENSED: 1, NATIONAL: 2, FACILITY_MTC: 3 };
export const DEFAULT_TIER: KnowledgeTier = 'LICENSED';

const tierOf = (r: { tier?: KnowledgeTier | null }) => TIER_RANK[r.tier ?? DEFAULT_TIER];

/** Keeps, for each rule key, only the rows from the highest tier present. Returns what it dropped, for review. */
export function keepHighestTier<T extends { id: string; tier?: KnowledgeTier | null }>(kind: RuleKind, rows: T[]): { kept: T[]; dropped: { key: string; ruleRef: string; keptRuleRefs: string[] }[] } {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = ruleKey(kind, r as unknown as Record<string, unknown>);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const kept: T[] = [];
  const dropped: { key: string; ruleRef: string; keptRuleRefs: string[] }[] = [];
  for (const [key, g] of groups) {
    const top = Math.max(...g.map(tierOf));
    const winners = g.filter((r) => tierOf(r) === top);
    kept.push(...winners);
    for (const r of g) if (tierOf(r) !== top) dropped.push({ key, ruleRef: r.id, keptRuleRefs: winners.map((w) => w.id) });
  }
  return { kept, dropped };
}

/** Applies precedence to every kind of rule. Dose limits are keyed by drug id, as the engine matches them. */
export function resolvePrecedence(rules: SafetyRules): SafetyRules {
  return {
    ...rules,
    interactions: keepHighestTier('INTERACTION', rules.interactions).kept,
    contraindications: keepHighestTier('CONTRAINDICATION', rules.contraindications).kept,
    doseLimits: keepHighestTier('DOSE_LIMIT', rules.doseLimits).kept,
    allergyClasses: rules.allergyClasses && keepHighestTier('ALLERGY_CROSS_REACTIVITY', rules.allergyClasses).kept,
    duplicateGroups: rules.duplicateGroups && keepHighestTier('DUPLICATE_GROUP', rules.duplicateGroups).kept,
  };
}

// ── Canonical JSON ──────────────────────────────────────────────────────────

/** JSON with object keys sorted at every level and no whitespace: the same data always gives the same text. undefined is dropped; null is kept. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Canonical JSON cannot hold a non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// ── The release document ────────────────────────────────────────────────────

export interface ReleaseSource {
  ruleSetId: string | null;
  kind: RuleKind;
  name: string;
  source: string;
  version: string;
  tier: KnowledgeTier;
  approvedBy: string | null;
  approvedAt: string | null;
}

interface Row {
  id: string;
  source: string;
  version: string | null;
  tier: KnowledgeTier;
  externalRef: string | null;
}
export type ReleaseInteraction = Row & Pick<InteractionRule, 'atcPrefixA' | 'atcPrefixB' | 'severity' | 'description'> & { management: string | null };
export type ReleaseContraindication = Row & Pick<ContraindicationRule, 'atcPrefix' | 'diagnosisSystem' | 'diagnosisPrefix' | 'severity' | 'rationale'>;
export type ReleaseDoseLimit = Row & {
  /** The product the limit is for (HPT code), or null for a limit on an ATC class. */
  hptCode: string | null;
  atcPrefix: string | null;
  route: string | null;
  minAgeMonths: number | null;
  maxAgeMonths: number | null;
  minWeightKg: number | null;
  maxWeightKg: number | null;
  crClBelow: number | null;
  hepaticImpairment: boolean | null;
  doseUnit: string;
  perKg: boolean;
  maxSingleDose: number | null;
  maxDailyDose: number | null;
  severity: DoseLimit['severity'];
  note: string | null;
};
export type ReleaseAllergyClass = Row & { classCode: string; className: string; relation: 'MEMBER' | 'CROSS_REACTIVE'; atcPrefix: string; crossName: string | null; note: string | null; terms: string[] };
export type ReleaseDuplicateGroup = Row & { groupName: string; atcPrefix: string; exempt: boolean };

export interface KnowledgeReleaseDocument {
  format: typeof RELEASE_FORMAT;
  formatVersion: typeof RELEASE_FORMAT_VERSION;
  /** YYYY.MM.n */
  version: string;
  /** Version of the shared alert-key and severity module the release was built for. */
  sharedModuleVersion: string;
  policy: ReleasePolicy;
  sources: ReleaseSource[];
  interactions: ReleaseInteraction[];
  contraindications: ReleaseContraindication[];
  doseLimits: ReleaseDoseLimit[];
  allergyClasses: ReleaseAllergyClass[];
  duplicateGroups: ReleaseDuplicateGroup[];
}

/**
 * Policy that changes how rules become alerts. allergyGrading is the default;
 * facilities lists PharmTrack facility ids that use another grading.
 */
export interface ReleasePolicy {
  majorInteractionBlocks: boolean;
  allergyGrading: AllergyGrading;
  facilities: Record<string, { allergyGrading: AllergyGrading }>;
}

export interface ReleaseInput {
  version: string;
  policy: ReleasePolicy;
  sources: ReleaseSource[];
  interactions: ReleaseInteraction[];
  contraindications: ReleaseContraindication[];
  doseLimits: ReleaseDoseLimit[];
  allergyClasses: ReleaseAllergyClass[];
  duplicateGroups: ReleaseDuplicateGroup[];
}

export interface BuiltRelease {
  document: KnowledgeReleaseDocument;
  content: string;
  sha256: string;
  rowCounts: Record<RuleKind, number>;
  /** Rows left out because a higher tier holds the same rule. */
  superseded: { kind: RuleKind; key: string; ruleRef: string; keptRuleRefs: string[] }[];
}

const byKeyThenId = (kind: RuleKind) => (a: Row, b: Row) => {
  const ka = ruleKey(kind, a as unknown as Record<string, unknown>);
  const kb = ruleKey(kind, b as unknown as Record<string, unknown>);
  return ka < kb ? -1 : ka > kb ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/** Builds the canonical release from active rows: precedence applied, rows and sources sorted, hashed. */
export function buildRelease(input: ReleaseInput): BuiltRelease {
  if (!isReleaseVersion(input.version)) throw new Error(`Release version "${input.version}" must look like YYYY.MM.n`);
  const superseded: BuiltRelease['superseded'] = [];
  const resolve = <T extends Row>(kind: RuleKind, rows: T[]): T[] => {
    const { kept, dropped } = keepHighestTier(kind, rows);
    superseded.push(...dropped.map((d) => ({ kind, ...d })));
    return [...kept].sort(byKeyThenId(kind));
  };
  const document: KnowledgeReleaseDocument = {
    format: RELEASE_FORMAT,
    formatVersion: RELEASE_FORMAT_VERSION,
    version: input.version,
    sharedModuleVersion: DSS_SHARED_VERSION,
    policy: { majorInteractionBlocks: input.policy.majorInteractionBlocks, allergyGrading: input.policy.allergyGrading, facilities: input.policy.facilities },
    sources: [...input.sources].sort((a, b) => (a.kind + a.source + a.version + (a.ruleSetId ?? '')).localeCompare(b.kind + b.source + b.version + (b.ruleSetId ?? ''))),
    interactions: resolve('INTERACTION', input.interactions),
    contraindications: resolve('CONTRAINDICATION', input.contraindications),
    doseLimits: resolve('DOSE_LIMIT', input.doseLimits),
    allergyClasses: resolve('ALLERGY_CROSS_REACTIVITY', input.allergyClasses.map((r) => ({ ...r, terms: [...r.terms].sort() }))),
    duplicateGroups: resolve('DUPLICATE_GROUP', input.duplicateGroups),
  };
  const content = canonicalJson(document);
  return {
    document,
    content,
    sha256: sha256(content),
    rowCounts: {
      INTERACTION: document.interactions.length,
      CONTRAINDICATION: document.contraindications.length,
      DOSE_LIMIT: document.doseLimits.length,
      ALLERGY_CROSS_REACTIVITY: document.allergyClasses.length,
      DUPLICATE_GROUP: document.duplicateGroups.length,
    },
    superseded,
  };
}

/** Checks a received release: format, and that its text hashes to the sha256 given. Returns the problems (empty when good). */
export function verifyRelease(content: string, expectedSha256: string): string[] {
  const problems: string[] = [];
  if (sha256(content) !== expectedSha256.toLowerCase()) problems.push('The sha256 does not match the release content.');
  let doc: Partial<KnowledgeReleaseDocument>;
  try {
    doc = JSON.parse(content) as Partial<KnowledgeReleaseDocument>;
  } catch {
    return [...problems, 'The release is not valid JSON.'];
  }
  if (doc.format !== RELEASE_FORMAT) problems.push(`Unknown format "${String(doc.format)}".`);
  if (doc.formatVersion !== RELEASE_FORMAT_VERSION) problems.push(`Unsupported format version ${String(doc.formatVersion)}.`);
  if (canonicalJson(doc) !== content) problems.push('The release is not in canonical form.');
  return problems;
}

/**
 * Engine rules from a release, with the policy of one facility (or the default). Dose limits for a product carry its HPT code
 * as drugId: the caller's drugs must use the HPT code as their id too (as the
 * "same answer" test does), or map it.
 */
export function rulesFromRelease(doc: KnowledgeReleaseDocument, facilityId?: string): SafetyRules {
  const prov = (r: Row) => ({ source: r.source, version: r.version, externalRef: r.externalRef, tier: r.tier });
  const policy: SafetyPolicy = {
    majorInteractionBlocks: doc.policy.majorInteractionBlocks,
    allergyGrading: (facilityId && doc.policy.facilities[facilityId]?.allergyGrading) || doc.policy.allergyGrading,
  };
  return {
    policy,
    interactions: doc.interactions.map((r) => ({ id: r.id, atcPrefixA: r.atcPrefixA, atcPrefixB: r.atcPrefixB, severity: r.severity, description: r.description, management: r.management, ...prov(r) })),
    contraindications: doc.contraindications.map((r) => ({ id: r.id, atcPrefix: r.atcPrefix, diagnosisSystem: r.diagnosisSystem, diagnosisPrefix: r.diagnosisPrefix, severity: r.severity, rationale: r.rationale, ...prov(r) })),
    doseLimits: doc.doseLimits.map(({ hptCode, ...r }) => ({ ...r, drugId: hptCode, ...prov(r) })),
    allergyClasses: doc.allergyClasses.map((r): AllergyClassRule => ({ ...r, ...prov(r) })),
    duplicateGroups: doc.duplicateGroups.map((r): DuplicateGroupRule => ({ ...r, ...prov(r) })),
  };
}

// ── Versions ────────────────────────────────────────────────────────────────

const VERSION = /^(\d{4})\.(\d{2})\.(\d+)$/;
export const isReleaseVersion = (v: string) => {
  const m = VERSION.exec(v);
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1;
};

/** The next version for the month of `now`: YYYY.MM.1, then .2, ... (UTC). */
export function nextReleaseVersion(existing: string[], now: Date): string {
  const prefix = `${now.getUTCFullYear()}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.`;
  const n = existing.filter((v) => v.startsWith(prefix) && isReleaseVersion(v)).map((v) => Number(v.slice(prefix.length)));
  return `${prefix}${n.length ? Math.max(...n) + 1 : 1}`;
}

/** Orders release versions oldest first. */
export function compareReleaseVersions(a: string, b: string): number {
  const pa = VERSION.exec(a);
  const pb = VERSION.exec(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  return 0;
}
