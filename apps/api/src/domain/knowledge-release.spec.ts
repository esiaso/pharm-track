import { buildRelease, canonicalJson, compareReleaseVersions, isReleaseVersion, keepHighestTier, nextReleaseVersion, ReleaseInput, resolvePrecedence, rulesFromRelease, sha256, verifyRelease } from './knowledge-release';
import { runSafetyChecks } from './safety-engine';
import { starterRelease } from './dss-same-answer';
import type { DrugFacts, SafetyRules } from './types';

const ix = (id: string, tier: ReleaseInput['interactions'][number]['tier'], severity: 'MINOR' | 'MODERATE' | 'MAJOR' | 'CONTRAINDICATED', a = 'B01AA', b = 'M01A') => ({
  id,
  source: `${tier} source`,
  version: '1',
  tier,
  externalRef: null,
  atcPrefixA: a,
  atcPrefixB: b,
  severity,
  description: `${tier} says ${severity}`,
  management: null,
});
const input = (over: Partial<ReleaseInput> = {}): ReleaseInput => ({
  version: '2026.12.1',
  policy: { majorInteractionBlocks: false, allergyGrading: 'CONFIRMED_SEVERE', facilities: {} },
  sources: [],
  interactions: [],
  contraindications: [],
  doseLimits: [],
  allergyClasses: [],
  duplicateGroups: [],
  ...over,
});

describe('canonical JSON', () => {
  it('sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: null, y: undefined, x: 'é' }], c: true } })).toBe('{"a":{"c":true,"d":[3,{"x":"é","z":null}]},"b":1}');
  });
  it('refuses numbers JSON cannot hold', () => {
    expect(() => canonicalJson({ a: NaN })).toThrow();
  });
});

describe('precedence (§4.6): facility MTC over national over licensed over starter', () => {
  it('keeps the highest tier for the same rule, whichever order the pair is written', () => {
    const rows = [ix('lic', 'LICENSED', 'MAJOR'), ix('nat', 'NATIONAL', 'MODERATE', 'M01A', 'B01AA'), ix('mtc', 'FACILITY_MTC', 'MINOR'), ix('other', 'STARTER', 'MAJOR', 'C09A', 'C03DA')];
    const { kept, dropped } = keepHighestTier('INTERACTION', rows);
    expect(kept.map((r) => r.id).sort()).toEqual(['mtc', 'other']);
    expect(dropped.map((d) => [d.ruleRef, d.keptRuleRefs])).toEqual([
      ['lic', ['mtc']],
      ['nat', ['mtc']],
    ]);
  });

  it('keeps every row of the top tier when two sources of that tier hold the rule', () => {
    expect(keepHighestTier('INTERACTION', [ix('a', 'LICENSED', 'MAJOR'), ix('b', 'LICENSED', 'MINOR')]).kept).toHaveLength(2);
  });

  it('counts a row with no tier as LICENSED', () => {
    const { kept } = keepHighestTier('INTERACTION', [{ ...ix('x', 'STARTER', 'MAJOR'), tier: undefined as never }, ix('s', 'STARTER', 'MINOR')]);
    expect(kept.map((r) => r.id)).toEqual(['x']);
  });

  it('the engine applies the same precedence, so a local downgrade wins over the licensed base', () => {
    const drug = (id: string, atcCode: string): DrugFacts => ({ id, hptCode: id, atcCode, genericName: id, route: 'ORAL', formularyStatus: 'ACTIVE', pregnancyRisk: 'UNKNOWN', lactationRisk: 'UNKNOWN' });
    const rules: SafetyRules = { interactions: [ix('lic', 'LICENSED', 'CONTRAINDICATED'), ix('mtc', 'FACILITY_MTC', 'MODERATE')], contraindications: [], doseLimits: [] };
    const items = [drug('W', 'B01AA03'), drug('I', 'M01AE01')].map((d, i) => ({ ref: `${i}`, drug: d, dose: 1, doseUnit: 'mg', frequencyPerDay: 1, route: 'ORAL' }));
    const [a] = runSafetyChecks({ patientId: 'p', diagnoses: [], allergies: [], activeMedications: [] }, items, rules);
    expect(a).toMatchObject({ severity: 'WARNING', evidence: { ruleRef: 'mtc', source: 'FACILITY_MTC source' } });
    expect(resolvePrecedence(rules).interactions.map((r) => r.id)).toEqual(['mtc']);
  });
});

describe('buildRelease', () => {
  it('is deterministic: the same rows in any order give the same text and sha256', () => {
    const rows = [ix('a', 'LICENSED', 'MAJOR'), ix('b', 'STARTER', 'MINOR', 'C09A', 'C03DA'), ix('c', 'NATIONAL', 'MODERATE', 'N02A', 'N05BA')];
    const one = buildRelease(input({ interactions: rows }));
    const two = buildRelease(input({ interactions: [...rows].reverse() }));
    expect(two.content).toBe(one.content);
    expect(two.sha256).toBe(one.sha256);
    expect(one.sha256).toBe(sha256(one.content));
    expect(one.rowCounts.INTERACTION).toBe(3);
  });

  it('applies precedence and lists what it left out', () => {
    const built = buildRelease(input({ interactions: [ix('lic', 'LICENSED', 'MAJOR'), ix('mtc', 'FACILITY_MTC', 'MINOR')] }));
    expect(built.document.interactions.map((r) => r.id)).toEqual(['mtc']);
    expect(built.superseded).toEqual([{ kind: 'INTERACTION', key: 'B01AA|M01A', ruleRef: 'lic', keptRuleRefs: ['mtc'] }]);
  });

  it('carries the policy, the format and the shared module version', () => {
    const policy = { majorInteractionBlocks: true, allergyGrading: 'CONFIRMED_SEVERE' as const, facilities: { 'FAC-9': { allergyGrading: 'ANY_MATCH' as const } } };
    const doc = buildRelease(input({ policy })).document;
    expect(doc).toMatchObject({ format: 'pharmtrack.dss.knowledge-release', formatVersion: 1, sharedModuleVersion: '2', policy });
    expect(rulesFromRelease(doc).policy).toEqual({ majorInteractionBlocks: true, allergyGrading: 'CONFIRMED_SEVERE' });
    expect(rulesFromRelease(doc, 'FAC-9').policy).toEqual({ majorInteractionBlocks: true, allergyGrading: 'ANY_MATCH' });
    expect(rulesFromRelease(doc, 'FAC-OTHER').policy?.allergyGrading).toBe('CONFIRMED_SEVERE');
  });

  it('refuses a malformed version', () => {
    expect(() => buildRelease(input({ version: '2026-12' }))).toThrow(/YYYY.MM.n/);
  });

  it('round-trips through rulesFromRelease to the same engine answer', () => {
    const r = starterRelease();
    const rules = rulesFromRelease(JSON.parse(r.content));
    expect(rules.policy).toEqual({ majorInteractionBlocks: true, allergyGrading: 'CONFIRMED_SEVERE' });
    expect(rules.interactions.length).toBe(r.rowCounts.INTERACTION);
    expect(rules.allergyClasses!.every((c) => c.source && c.version === '2026.12-starter' && c.tier === 'STARTER')).toBe(true);
  });
});

describe('verifyRelease', () => {
  const r = buildRelease(input({ interactions: [ix('a', 'LICENSED', 'MAJOR')] }));
  it('accepts an intact release', () => {
    expect(verifyRelease(r.content, r.sha256)).toEqual([]);
    expect(verifyRelease(r.content, r.sha256.toUpperCase())).toEqual([]);
  });
  it('refuses a changed body or a wrong sha256', () => {
    const tampered = r.content.replace('MAJOR', 'MINOR');
    expect(verifyRelease(tampered, r.sha256)).toEqual(['The sha256 does not match the release content.']);
    expect(verifyRelease(JSON.stringify(JSON.parse(r.content), null, 1), sha256(JSON.stringify(JSON.parse(r.content), null, 1)))).toEqual(['The release is not in canonical form.']);
    expect(verifyRelease('{"format":"other"}', sha256('{"format":"other"}'))).toEqual(['Unknown format "other".', 'Unsupported format version undefined.']);
    expect(verifyRelease('not json', sha256('not json'))).toEqual(['The release is not valid JSON.']);
  });
});

describe('release versions', () => {
  it('numbers releases per month', () => {
    const now = new Date('2026-12-14T10:00:00Z');
    expect(nextReleaseVersion([], now)).toBe('2026.12.1');
    expect(nextReleaseVersion(['2026.11.4', '2026.12.1', '2026.12.10', '2026.12.2'], now)).toBe('2026.12.11');
    expect(nextReleaseVersion(['2026.12.3'], new Date('2027-01-01T00:00:00Z'))).toBe('2027.01.1');
  });
  it('validates and orders versions', () => {
    expect(isReleaseVersion('2026.12.1')).toBe(true);
    for (const v of ['2026.13.1', '2026.12.0', '26.12.1', '2026.12']) expect(isReleaseVersion(v)).toBe(false);
    expect(['2026.12.10', '2026.12.2', '2025.01.9'].sort(compareReleaseVersions)).toEqual(['2025.01.9', '2026.12.2', '2026.12.10']);
  });
});
