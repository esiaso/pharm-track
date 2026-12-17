/**
 * Writes PharmTrack's sample Kenya DHA resources as JSON files, for the HL7
 * FHIR validator in CI, one folder per guide (the two guides share some code
 * systems, so each is validated on its own):
 *
 *   npx ts-node src/scripts/fhir-samples.ts <dir>
 *   java -jar validator_cli.jar -version 4.0.1 -ig fhir/ke-core <dir>/ke-core/*.json
 *   java -jar validator_cli.jar -version 4.0.1 -ig fhir/ke-erx <dir>/ke-erx/*.json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DHA_CORE_IG, guideOf } from '../fhir/dha/dha';
import { sampleResources } from '../fhir/dha/samples';

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: ts-node src/scripts/fhir-samples.ts <output dir>');
  process.exit(2);
}
const samples = sampleResources();
for (const { name, resource } of samples) {
  const profile = (resource.meta as { profile: string[] }).profile[0];
  const sub = join(dir, guideOf(profile) === DHA_CORE_IG ? 'ke-core' : 'ke-erx');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, `${name}.json`), JSON.stringify(resource, null, 2) + '\n');
}
console.log(`Wrote ${samples.length} resources to ${dir}/ke-core and ${dir}/ke-erx`);
