/**
 * DSS shared module: alert keys and severity mapping.
 *
 * ONE COPY LIVES IN EACH SYSTEM AND THE TWO MUST STAY IDENTICAL:
 *   PharmTrack  apps/api/src/domain/dss-alert-key.ts
 *   CliniTrack  packages/domain/src/dss-alert-key.ts
 * Change both in the same release, with the same tests
 * (dss-alert-key.spec.ts / dss-alert-key.test.ts). Bump DSS_SHARED_VERSION on
 * every change, so each system can say which version it runs. A shared npm
 * package may replace the copies later (DSS build prompt, open item 4).
 *
 * Pure TypeScript: no imports, no framework.
 *
 * Alert key format: `<TYPE>:<subject>:<drug>`
 *   - TYPE is one of ALERT_TYPES.
 *   - drug is the HPT code of the drug the alert is about.
 *   - subject is the allergy id, the ICD code, the rule row id or the lab code.
 *   - For a pair of drugs (interaction, duplicate therapy) the key is
 *     `<TYPE>:<hptA>+<hptB>` with the two codes sorted, so either order gives
 *     the same key.
 *   - For an alert about the drug alone (pregnancy, lactation, formulary) the
 *     key is `<TYPE>:<drug>`.
 * Parts are trimmed; ':' and '+' and '%' inside a part are percent-encoded, so
 * any id can be used as a subject.
 */

export const DSS_SHARED_VERSION = '2';

export const ALERT_TYPES = [
  'ALLERGY',
  'INTERACTION',
  'CONTRAINDICATION',
  'DUPLICATE_THERAPY',
  'DOSE_LIMIT',
  'PREGNANCY',
  'LACTATION',
  'FORMULARY',
  'EARLY_REFILL',
  'RENAL_DOSE',
  'PAEDIATRIC_DOSE',
  'LAB_MONITORING',
  'STEWARDSHIP',
  'HIGH_ALERT',
  'LASA',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** Types whose subject is a second drug: the key holds the pair, sorted. */
export const PAIR_TYPES: readonly AlertType[] = ['INTERACTION', 'DUPLICATE_THERAPY'];
/** Types about the drug alone: no subject. */
export const DRUG_ONLY_TYPES: readonly AlertType[] = ['PREGNANCY', 'LACTATION', 'FORMULARY', 'HIGH_ALERT'];

export type ParsedAlertKey =
  | { type: AlertType; shape: 'PAIR'; drugs: [string, string] }
  | { type: AlertType; shape: 'DRUG'; drug: string }
  | { type: AlertType; shape: 'SUBJECT'; subject: string; drug: string };

const enc = (s: string) => s.trim().replace(/%/g, '%25').replace(/:/g, '%3A').replace(/\+/g, '%2B');
const dec = (s: string) => s.replace(/%3A/gi, ':').replace(/%2B/gi, '+').replace(/%25/g, '%');
const code = (s: string) => s.trim().toUpperCase();

function need(value: string, what: string): string {
  if (!value.trim()) throw new Error(`Alert key: ${what} is empty`);
  return value;
}

/** Key for an alert about one drug and a subject (allergy id, ICD code, rule row id, lab code). */
export function subjectKey(type: AlertType, subject: string, drugHpt: string): string {
  return `${type}:${enc(need(subject, 'subject'))}:${enc(code(need(drugHpt, 'drug')))}`;
}

/** Key for an alert about two drugs. The order of the drugs does not matter. */
export function pairKey(type: AlertType, hptA: string, hptB: string): string {
  const [a, b] = [code(need(hptA, 'first drug')), code(need(hptB, 'second drug'))].sort();
  return `${type}:${enc(a!)}+${enc(b!)}`;
}

/** Key for an alert about a drug alone. */
export function drugKey(type: AlertType, drugHpt: string): string {
  return `${type}:${enc(code(need(drugHpt, 'drug')))}`;
}

/** Builds the key from its parts, choosing the shape from the type. */
export function buildAlertKey(type: AlertType, drugHpt: string, subject?: string): string {
  if (PAIR_TYPES.includes(type)) return pairKey(type, drugHpt, need(subject ?? '', 'second drug'));
  if (subject === undefined || subject === '') return drugKey(type, drugHpt);
  return subjectKey(type, subject, drugHpt);
}

/** Reads a key back into its parts. Returns null for anything that is not a well-formed shared key. */
export function parseAlertKey(key: string): ParsedAlertKey | null {
  const parts = key.split(':');
  const type = parts[0] as AlertType;
  if (!ALERT_TYPES.includes(type)) return null;
  if (parts.length === 2) {
    const body = parts[1]!;
    const plus = body.split('+');
    if (plus.length === 2) {
      if (!plus[0] || !plus[1]) return null;
      return { type, shape: 'PAIR', drugs: [dec(plus[0]), dec(plus[1])] };
    }
    if (plus.length !== 1 || !body) return null;
    return { type, shape: 'DRUG', drug: dec(body) };
  }
  if (parts.length === 3) {
    const [, subject, drug] = parts;
    if (!subject || !drug || drug.includes('+')) return null;
    return { type, shape: 'SUBJECT', subject: dec(subject), drug: dec(drug) };
  }
  return null;
}

/** The HPT codes a key is about (one, or two for a pair). */
export function drugsOfKey(key: string): string[] {
  const p = parseAlertKey(key);
  if (!p) return [];
  return p.shape === 'PAIR' ? [...p.drugs] : [p.drug];
}

// ── Rule names ───────────────────────────────────────────────────────────────

/** CliniTrack's decision support rule codes for the medication rules, and the shared alert type of each. */
export const CLINITRACK_RULE_TO_TYPE: Record<string, AlertType> = {
  DRUG_ALLERGY: 'ALLERGY',
  DRUG_INTERACTION: 'INTERACTION',
  DUPLICATE_THERAPY: 'DUPLICATE_THERAPY',
};

// ── Severity ────────────────────────────────────────────────────────────────

export type PharmTrackSeverity = 'INFO' | 'WARNING' | 'HARD_STOP';
export type CliniTrackSeverity = 'INFO' | 'WARNING' | 'CRITICAL';
export type InteractionSeverity = 'MINOR' | 'MODERATE' | 'MAJOR' | 'CONTRAINDICATED';

const TO_CLINITRACK: Record<PharmTrackSeverity, CliniTrackSeverity> = { INFO: 'INFO', WARNING: 'WARNING', HARD_STOP: 'CRITICAL' };
const TO_PHARMTRACK: Record<CliniTrackSeverity, PharmTrackSeverity> = { INFO: 'INFO', WARNING: 'WARNING', CRITICAL: 'HARD_STOP' };

export const toCliniTrackSeverity = (s: PharmTrackSeverity): CliniTrackSeverity => TO_CLINITRACK[s];
export const toPharmTrackSeverity = (s: CliniTrackSeverity): PharmTrackSeverity => TO_PHARMTRACK[s];

/** Order from most to least severe; lower is more severe. */
export const SEVERITY_RANK: Record<PharmTrackSeverity, number> = { HARD_STOP: 0, WARNING: 1, INFO: 2 };

/** True when `a` is more severe than `b`. */
export const moreSevere = (a: PharmTrackSeverity, b: PharmTrackSeverity) => SEVERITY_RANK[a] < SEVERITY_RANK[b];

export interface InteractionSeverityPolicy {
  /**
   * MAJOR interactions block, like CONTRAINDICATED (DSS build prompt, open
   * item 5: decided, pending confirmation). When false, MAJOR is a warning
   * that needs a reason.
   */
  majorBlocks: boolean;
}

/**
 * Alert severity of an interaction row.
 * MINOR → INFO, MODERATE → WARNING, CONTRAINDICATED → HARD_STOP (CRITICAL),
 * MAJOR → HARD_STOP when policy.majorBlocks, else WARNING.
 */
export function interactionAlertSeverity(s: InteractionSeverity, policy: InteractionSeverityPolicy): PharmTrackSeverity {
  switch (s) {
    case 'MINOR':
      return 'INFO';
    case 'MODERATE':
      return 'WARNING';
    case 'MAJOR':
      return policy.majorBlocks ? 'HARD_STOP' : 'WARNING';
    case 'CONTRAINDICATED':
      return 'HARD_STOP';
  }
}

/** Rank of interaction severities, most severe first, for choosing one row when several match a pair. */
export const INTERACTION_RANK: Record<InteractionSeverity, number> = { CONTRAINDICATED: 0, MAJOR: 1, MODERATE: 2, MINOR: 3 };

// ── Allergy grading ─────────────────────────────────────────────────────────

/**
 * How severe an allergy alert is, chosen per facility (decided 15 Dec 2026):
 * - CONFIRMED_SEVERE (default): a same-drug or same-class match blocks only
 *   when the allergy is confirmed and severe or life-threatening; otherwise it
 *   warns.
 * - ANY_MATCH: any same-drug or same-class match blocks.
 * A cross-reactive class always warns. Refuted allergies never alert (the
 * caller leaves them out).
 */
export type AllergyGrading = 'CONFIRMED_SEVERE' | 'ANY_MATCH';
export const ALLERGY_GRADINGS: readonly AllergyGrading[] = ['CONFIRMED_SEVERE', 'ANY_MATCH'];
export type AllergyMatchKind = 'SAME_DRUG' | 'SAME_CLASS' | 'CROSS_REACTIVE';

export function allergyAlertSeverity(match: AllergyMatchKind, allergy: { severity: string; verificationStatus: string }, grading: AllergyGrading): PharmTrackSeverity {
  if (match === 'CROSS_REACTIVE') return 'WARNING';
  if (grading === 'ANY_MATCH') return 'HARD_STOP';
  const severe = ['SEVERE', 'LIFE_THREATENING'].includes(allergy.severity.toUpperCase());
  return severe && allergy.verificationStatus.toUpperCase() === 'CONFIRMED' ? 'HARD_STOP' : 'WARNING';
}
