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
import { answerAll, rulesFromRelease, SameAnswerFile, SHARED_TYPES, starterRelease } from '../domain/dss-same-answer';

const dir = join(__dirname, '../../test/fixtures/dss-same-answer');
const file = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as SameAnswerFile;
const release = starterRelease();
const answers = answerAll(file, rulesFromRelease(release.document));
const out = {
  about: 'Agreed answers for cases.json on the starter release. Written by src/scripts/dss-same-answer.ts; review every change.',
  release: { version: release.document.version, sha256: release.sha256, majorInteractionBlocks: release.document.policy.majorInteractionBlocks },
  sharedTypes: SHARED_TYPES,
  answers,
};
writeFileSync(join(dir, 'expected.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`Wrote answers for ${file.cases.length} cases (release sha256 ${release.sha256.slice(0, 12)}…).`);
