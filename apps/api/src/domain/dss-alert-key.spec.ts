/**
 * Tests for the DSS shared module. CliniTrack keeps an identical copy of this
 * file (packages/domain/src/dss-alert-key.test.ts): change both together.
 */
import {
  ALERT_TYPES,
  buildAlertKey,
  CLINITRACK_RULE_TO_TYPE,
  drugKey,
  drugsOfKey,
  DSS_SHARED_VERSION,
  allergyAlertSeverity,
  interactionAlertSeverity,
  moreSevere,
  pairKey,
  parseAlertKey,
  subjectKey,
  toCliniTrackSeverity,
  toPharmTrackSeverity,
} from './dss-alert-key';

describe('DSS alert keys', () => {
  it('matches the examples in the build prompt', () => {
    expect(pairKey('INTERACTION', 'GE10002', 'GE10160')).toBe('INTERACTION:GE10002+GE10160');
    expect(subjectKey('ALLERGY', '7f3a', 'GE10160')).toBe('ALLERGY:7f3a:GE10160');
    expect(subjectKey('RENAL_DOSE', 'rule-42', 'GE10002')).toBe('RENAL_DOSE:rule-42:GE10002');
  });

  it('gives the same pair key whichever drug comes first', () => {
    expect(pairKey('INTERACTION', 'GE10160', 'GE10002')).toBe(pairKey('INTERACTION', 'GE10002', 'GE10160'));
    expect(pairKey('DUPLICATE_THERAPY', 'b', 'a')).toBe('DUPLICATE_THERAPY:A+B');
  });

  it('normalises HPT codes to upper case and trims them', () => {
    expect(drugKey('PREGNANCY', ' ge10586 ')).toBe('PREGNANCY:GE10586');
    expect(subjectKey('CONTRAINDICATION', 'K25', 'ge10403')).toBe('CONTRAINDICATION:K25:GE10403');
  });

  it('keeps subject case (ids are case-sensitive)', () => {
    expect(subjectKey('ALLERGY', 'AbC', 'X1')).toBe('ALLERGY:AbC:X1');
  });

  it('chooses the shape from the type', () => {
    expect(buildAlertKey('INTERACTION', 'B', 'A')).toBe('INTERACTION:A+B');
    expect(buildAlertKey('LACTATION', 'A')).toBe('LACTATION:A');
    expect(buildAlertKey('LAB_MONITORING', 'GE1', '2823-3')).toBe('LAB_MONITORING:2823-3:GE1');
    expect(() => buildAlertKey('DUPLICATE_THERAPY', 'A')).toThrow(/second drug/);
  });

  it('refuses empty parts', () => {
    expect(() => subjectKey('ALLERGY', ' ', 'A')).toThrow(/subject/);
    expect(() => drugKey('FORMULARY', '')).toThrow(/drug/);
    expect(() => pairKey('INTERACTION', 'A', '')).toThrow(/second drug/);
  });

  it('parses every shape back', () => {
    expect(parseAlertKey('INTERACTION:GE10002+GE10160')).toEqual({ type: 'INTERACTION', shape: 'PAIR', drugs: ['GE10002', 'GE10160'] });
    expect(parseAlertKey('ALLERGY:7f3a:GE10160')).toEqual({ type: 'ALLERGY', shape: 'SUBJECT', subject: '7f3a', drug: 'GE10160' });
    expect(parseAlertKey('PREGNANCY:GE10586')).toEqual({ type: 'PREGNANCY', shape: 'DRUG', drug: 'GE10586' });
  });

  it('round-trips subjects that contain the separators', () => {
    const key = subjectKey('DOSE_LIMIT', 'rule:7+daily%', 'GE1');
    expect(key).toBe('DOSE_LIMIT:rule%3A7%2Bdaily%25:GE1');
    expect(parseAlertKey(key)).toEqual({ type: 'DOSE_LIMIT', shape: 'SUBJECT', subject: 'rule:7+daily%', drug: 'GE1' });
  });

  it('round-trips every type', () => {
    for (const t of ALERT_TYPES) {
      const k = buildAlertKey(t, 'GE1', t === 'INTERACTION' || t === 'DUPLICATE_THERAPY' ? 'GE2' : 'S1');
      expect(parseAlertKey(k)?.type).toBe(t);
    }
  });

  it('rejects keys that are not shared keys', () => {
    for (const bad of ['', 'NOPE:A', 'INTERACTION', 'INTERACTION:', 'INTERACTION:A+', 'INTERACTION:+B', 'INTERACTION:A+B+C', 'ALLERGY::A', 'ALLERGY:x:', 'ALLERGY:x:A+B', 'ALLERGY:a:b:c', 'DRUG_ALLERGY:a:B']) {
      expect(parseAlertKey(bad)).toBeNull();
    }
  });

  it('lists the drugs a key is about', () => {
    expect(drugsOfKey('INTERACTION:A+B')).toEqual(['A', 'B']);
    expect(drugsOfKey('ALLERGY:x:A')).toEqual(['A']);
    expect(drugsOfKey('junk')).toEqual([]);
  });

  it('maps CliniTrack medication rule codes to shared types', () => {
    expect(CLINITRACK_RULE_TO_TYPE).toEqual({ DRUG_ALLERGY: 'ALLERGY', DRUG_INTERACTION: 'INTERACTION', DUPLICATE_THERAPY: 'DUPLICATE_THERAPY' });
  });

  it('has a version', () => {
    expect(DSS_SHARED_VERSION).toBe('2');
  });
});

describe('DSS severity mapping', () => {
  it('maps PharmTrack and CliniTrack severities both ways', () => {
    expect(toCliniTrackSeverity('INFO')).toBe('INFO');
    expect(toCliniTrackSeverity('WARNING')).toBe('WARNING');
    expect(toCliniTrackSeverity('HARD_STOP')).toBe('CRITICAL');
    expect(toPharmTrackSeverity('CRITICAL')).toBe('HARD_STOP');
    for (const s of ['INFO', 'WARNING', 'HARD_STOP'] as const) expect(toPharmTrackSeverity(toCliniTrackSeverity(s))).toBe(s);
  });

  it('maps interaction severities, with MAJOR following the policy', () => {
    const blocks = { majorBlocks: true };
    const warns = { majorBlocks: false };
    expect(interactionAlertSeverity('MINOR', blocks)).toBe('INFO');
    expect(interactionAlertSeverity('MODERATE', blocks)).toBe('WARNING');
    expect(interactionAlertSeverity('MAJOR', blocks)).toBe('HARD_STOP');
    expect(interactionAlertSeverity('MAJOR', warns)).toBe('WARNING');
    expect(interactionAlertSeverity('CONTRAINDICATED', warns)).toBe('HARD_STOP');
  });

  it('orders severities', () => {
    expect(moreSevere('HARD_STOP', 'WARNING')).toBe(true);
    expect(moreSevere('INFO', 'WARNING')).toBe(false);
    expect(moreSevere('WARNING', 'WARNING')).toBe(false);
  });
});

describe('DSS allergy grading (per facility)', () => {
  const a = (severity: string, verificationStatus: string) => ({ severity, verificationStatus });
  it('CONFIRMED_SEVERE blocks only a confirmed severe or life-threatening allergy', () => {
    expect(allergyAlertSeverity('SAME_DRUG', a('SEVERE', 'CONFIRMED'), 'CONFIRMED_SEVERE')).toBe('HARD_STOP');
    expect(allergyAlertSeverity('SAME_CLASS', a('LIFE_THREATENING', 'CONFIRMED'), 'CONFIRMED_SEVERE')).toBe('HARD_STOP');
    expect(allergyAlertSeverity('SAME_DRUG', a('SEVERE', 'UNCONFIRMED'), 'CONFIRMED_SEVERE')).toBe('WARNING');
    expect(allergyAlertSeverity('SAME_DRUG', a('MILD', 'CONFIRMED'), 'CONFIRMED_SEVERE')).toBe('WARNING');
    expect(allergyAlertSeverity('SAME_CLASS', a('moderate', 'confirmed'), 'CONFIRMED_SEVERE')).toBe('WARNING');
  });
  it('ANY_MATCH blocks every same-drug or same-class match', () => {
    expect(allergyAlertSeverity('SAME_DRUG', a('MILD', 'UNCONFIRMED'), 'ANY_MATCH')).toBe('HARD_STOP');
    expect(allergyAlertSeverity('SAME_CLASS', a('MODERATE', 'CONFIRMED'), 'ANY_MATCH')).toBe('HARD_STOP');
  });
  it('cross-reactivity always warns', () => {
    expect(allergyAlertSeverity('CROSS_REACTIVE', a('SEVERE', 'CONFIRMED'), 'ANY_MATCH')).toBe('WARNING');
    expect(allergyAlertSeverity('CROSS_REACTIVE', a('SEVERE', 'CONFIRMED'), 'CONFIRMED_SEVERE')).toBe('WARNING');
  });
});
