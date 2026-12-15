import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANY_MATCH_FACILITY, Answer, answerAll, compareAnswers, rulesFromRelease, SameAnswerFile, SHARED_TYPES, starterRelease } from './dss-same-answer';
import { parseAlertKey } from './dss-alert-key';

const dir = join(__dirname, '../../test/fixtures/dss-same-answer');
const file = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as SameAnswerFile;
const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as {
  release: { version: string; sha256: string };
  answers: Record<string, Answer[]>;
  answersAnyMatch: Record<string, Answer[]>;
};

describe('DSS "same answer" test (build prompt §10)', () => {
  const release = starterRelease();
  const answers = answerAll(file, rulesFromRelease(release.document));

  it('has at least 50 cases, each with a unique id, and answers for every one', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(50);
    expect(new Set(file.cases.map((c) => c.id)).size).toBe(file.cases.length);
    expect(Object.keys(expected.answers).sort()).toEqual(file.cases.map((c) => c.id).sort());
  });

  it('runs on the same release the answers were agreed on', () => {
    expect({ version: release.document.version, sha256: release.sha256 }).toEqual({ version: expected.release.version, sha256: expected.release.sha256 });
  });

  it('PharmTrack gives the agreed answer for every case and every rule type', () => {
    const allTypes = [...new Set(Object.values(expected.answers).flat().map((a) => a.type))];
    const diffs = file.cases.flatMap((c) => compareAnswers(expected.answers[c.id]!, answers[c.id]!, allTypes).map((d) => `${c.id}: ${d}`));
    expect(diffs).toEqual([]);
  });

  it('with ANY_MATCH allergy grading, gives the agreed answer for every case', () => {
    const any = answerAll(file, rulesFromRelease(release.document, ANY_MATCH_FACILITY));
    const diffs = file.cases.flatMap((c) => compareAnswers(expected.answersAnyMatch[c.id] ?? expected.answers[c.id]!, any[c.id]!, [...SHARED_TYPES, 'CONTRAINDICATION', 'DOSE_LIMIT', 'PREGNANCY']).map((d) => `${c.id}: ${d}`));
    expect(diffs).toEqual([]);
    // Only allergy alerts change, and only upwards.
    for (const [id, a] of Object.entries(expected.answersAnyMatch)) {
      const changed = a.filter((x) => !expected.answers[id]!.some((y) => y.key === x.key && y.severity === x.severity));
      expect(changed.every((x) => x.type === 'ALLERGY' && x.severity === 'HARD_STOP')).toBe(true);
    }
    expect(Object.keys(expected.answersAnyMatch).length).toBeGreaterThan(0);
  });

  it('fires every shared rule type, and has cases with no alert', () => {
    const fired = new Set(Object.values(expected.answers).flat().map((a) => a.type));
    for (const t of SHARED_TYPES) expect(fired).toContain(t);
    expect(Object.values(expected.answers).filter((a) => a.length === 0).length).toBeGreaterThanOrEqual(5);
  });

  it('uses only well-formed shared keys', () => {
    for (const a of Object.values(expected.answers).flat()) expect(parseAlertKey(a.key)).not.toBeNull();
  });

  it('compareAnswers reports missing, extra and different alerts', () => {
    const e: Answer[] = [
      { key: 'INTERACTION:A+B', type: 'INTERACTION', severity: 'HARD_STOP' },
      { key: 'ALLERGY:x:A', type: 'ALLERGY', severity: 'WARNING' },
      { key: 'PREGNANCY:A', type: 'PREGNANCY', severity: 'HARD_STOP' },
    ];
    const a: Answer[] = [
      { key: 'INTERACTION:A+B', type: 'INTERACTION', severity: 'WARNING' },
      { key: 'DUPLICATE_THERAPY:A+C', type: 'DUPLICATE_THERAPY', severity: 'WARNING' },
    ];
    expect(compareAnswers(e, a)).toEqual(['missing ALLERGY:x:A (WARNING)', 'INTERACTION:A+B: expected HARD_STOP, got WARNING', 'unexpected DUPLICATE_THERAPY:A+C (WARNING)']);
  });
});
