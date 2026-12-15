/**
 * Writes the agreed answers for the DSS "same answer" test
 * (test/fixtures/dss-same-answer/expected.json) from PharmTrack's engine on the
 * starter release. Run it only when a rule or engine change is meant to change
 * the answers, then review the diff of expected.json: CliniTrack must give the
 * same answers for the shared rule types.
 *
 *   npm run dss:same-answer -w apps/api
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANY_MATCH_FACILITY, answerAll, rulesFromRelease, SameAnswerFile, SHARED_TYPES, starterRelease } from '../domain/dss-same-answer';

const dir = join(__dirname, '../../test/fixtures/dss-same-answer');
const file = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as SameAnswerFile;
const release = starterRelease();
const answers = answerAll(file, rulesFromRelease(release.document));
const anyMatch = answerAll(file, rulesFromRelease(release.document, ANY_MATCH_FACILITY));
/** Only the cases whose answer changes under ANY_MATCH allergy grading. */
const answersAnyMatch = Object.fromEntries(Object.entries(anyMatch).filter(([id, a]) => JSON.stringify(a) !== JSON.stringify(answers[id])));
const out = {
  about: 'Agreed answers for cases.json on the starter release. Written by src/scripts/dss-same-answer.ts; review every change.',
  release: { version: release.document.version, sha256: release.sha256, policy: release.document.policy },
  sharedTypes: SHARED_TYPES,
  /** Allergy grading CONFIRMED_SEVERE (the default). */
  answers,
  /** Allergy grading ANY_MATCH: the cases that differ; every other case answers as above. */
  answersAnyMatch,
};
writeFileSync(join(dir, 'expected.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`Wrote answers for ${file.cases.length} cases (release sha256 ${release.sha256.slice(0, 12)}…).`);
