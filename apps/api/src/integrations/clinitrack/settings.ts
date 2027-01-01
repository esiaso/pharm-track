/**
 * How PharmTrack talks to CliniTrack.
 *
 * CLINITRACK_PROTOCOL
 *   - `pharmtrack-v1` (default): PharmTrack's own contract (docs/api/clinitrack-contract.md):
 *     CliniTrack calls POST /prescriptions, PharmTrack posts events to
 *     `{CLINITRACK_BASE_URL}/integrations/pharmtrack/events`.
 *   - `synergyone`: CliniTrack's SynergyOne companion protocol
 *     (docs/api/clinitrack-synergyone.md): CliniTrack posts FHIR messages to
 *     `{PHARMTRACK}/api/v1/integrations/clinitrack/messages`, PharmTrack answers
 *     with MedicationDispense messages at
 *     `{CLINITRACK_BASE_URL}/integration/inbound/pharmtrack`.
 *
 * CLINITRACK_MESSAGES_TOKEN  Bearer token CliniTrack sends with its messages (CliniTrack's PHARMTRACK_TOKEN).
 * CLINITRACK_TOKEN           Bearer token PharmTrack sends to CliniTrack (CliniTrack's PHARMTRACK_INBOUND_TOKEN).
 * CLINITRACK_FACILITIES      JSON: CliniTrack facility code → PharmTrack facility id, e.g. {"DEMO":"FAC-1"}.
 *                            A code not listed is used as the facility id.
 * CLINITRACK_STORES          JSON: PharmTrack facility id → the pharmacy store that fills its orders,
 *                            either one store id or one per MedicationRequest category, e.g.
 *                            {"FAC-1":{"outpatient":"STORE-OPD","inpatient":"STORE-IPD","discharge":"STORE-OPD"}}.
 *                            "*" applies to any facility not listed.
 *
 * Facilities set up under Administration > Facilities fill in what these leave
 * out: a CliniTrack code not in CLINITRACK_FACILITIES is looked up by its HMIS
 * code, and a facility not in CLINITRACK_STORES fills from its default pharmacy.
 */
import { facilityByHmisCode, registeredFacility } from '../../facilities/registry';

export type ClinitrackProtocol = 'pharmtrack-v1' | 'synergyone';

export function clinitrackProtocol(env: NodeJS.ProcessEnv = process.env): ClinitrackProtocol {
  return env.CLINITRACK_PROTOCOL === 'synergyone' ? 'synergyone' : 'pharmtrack-v1';
}

function json(name: string, raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* reported below */
  }
  throw new Error(`${name} must be a JSON object.`);
}

/** Errors in the settings, for the start-up check. */
export function clinitrackSettingErrors(env: NodeJS.ProcessEnv = process.env): string[] {
  const errors: string[] = [];
  if (env.CLINITRACK_PROTOCOL && !['pharmtrack-v1', 'synergyone'].includes(env.CLINITRACK_PROTOCOL)) {
    errors.push(`CLINITRACK_PROTOCOL must be pharmtrack-v1 or synergyone, not "${env.CLINITRACK_PROTOCOL}".`);
  }
  for (const k of ['CLINITRACK_FACILITIES', 'CLINITRACK_STORES']) {
    try {
      json(k, env[k]);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (clinitrackProtocol(env) === 'synergyone') {
    if (!env.CLINITRACK_MESSAGES_TOKEN || env.CLINITRACK_MESSAGES_TOKEN.length < 16) {
      errors.push('CLINITRACK_PROTOCOL=synergyone needs CLINITRACK_MESSAGES_TOKEN (16+ characters, the PHARMTRACK_TOKEN set in CliniTrack).');
    }
    let stores: Record<string, unknown> = {};
    try {
      stores = json('CLINITRACK_STORES', env.CLINITRACK_STORES);
    } catch {
      /* already reported */
    }
    if (Object.keys(stores).length === 0 && !errors.some((e) => e.startsWith('CLINITRACK_STORES'))) {
      errors.push('CLINITRACK_PROTOCOL=synergyone needs CLINITRACK_STORES: CliniTrack does not say which pharmacy store fills an order.');
    }
  }
  return errors;
}

export function facilityFor(code: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = json('CLINITRACK_FACILITIES', env.CLINITRACK_FACILITIES)[code];
  return typeof v === 'string' && v ? v : (facilityByHmisCode(code)?.id ?? code);
}

/** CliniTrack's code for a PharmTrack facility: the other way round from facilityFor. */
export function facilityCodeFor(facilityId: string, env: NodeJS.ProcessEnv = process.env): string {
  const listed = Object.entries(json('CLINITRACK_FACILITIES', env.CLINITRACK_FACILITIES)).find(([, id]) => id === facilityId)?.[0];
  return listed ?? registeredFacility(facilityId)?.hmisFacilityCode ?? facilityId;
}

/** The store for a facility and MedicationRequest category, or null when none is configured. */
export function storeFor(facilityId: string, category: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const map = json('CLINITRACK_STORES', env.CLINITRACK_STORES);
  const registered = registeredFacility(facilityId)?.defaultPharmacyId;
  if (map[facilityId] === undefined && registered) return registered;
  const entry = map[facilityId] ?? map['*'];
  if (typeof entry === 'string') return entry || null;
  if (entry && typeof entry === 'object') {
    const e = entry as Record<string, unknown>;
    const v = e[category] ?? e.default ?? e.outpatient;
    return typeof v === 'string' && v ? v : null;
  }
  return null;
}
