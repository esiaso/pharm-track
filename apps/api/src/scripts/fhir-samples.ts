/**
 * Writes PharmTrack's sample DHA ePrescription resources as JSON files, for the
 * HL7 FHIR validator in CI:
 *
 *   npx ts-node src/scripts/fhir-samples.ts <dir>
 *   java -jar validator_cli.jar -version 4.0.1 -ig fhir/ke-erx <dir>/*.json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleResources } from '../fhir/dha/samples';

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: ts-node src/scripts/fhir-samples.ts <output dir>');
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
const samples = sampleResources();
for (const { name, resource } of samples) writeFileSync(join(dir, `${name}.json`), JSON.stringify(resource, null, 2) + '\n');
console.log(`Wrote ${samples.length} resources to ${dir}`);
