import { Connection, SYSTEM_NAME } from './settings';

/** One thing a connection test looked at. `ok` null: it could not be checked. */
export interface CheckStep {
  name: string;
  ok: boolean | null;
  detail: string;
}
export type CheckStatus = 'OK' | 'PARTIAL' | 'FAILED';

/** What the test compares with the other system. */
export interface ProbeSubjects {
  /** CliniTrack facility codes PharmTrack serves. */
  facilityCodes: string[];
  /** PharmTrack store ids that dispense. */
  storeIds: string[];
  /** Any medicine's HPT code, to ask for stock with. */
  hptCode?: string;
}

export function overall(steps: CheckStep[]): CheckStatus {
  if (steps.some((s) => s.ok === false)) return 'FAILED';
  return steps.some((s) => s.ok === null) ? 'PARTIAL' : 'OK';
}

type Answer = { status: number; body: any } | { failed: string };

/** A read. Redirects are not followed, so the key goes only to the address given. */
async function get(c: Connection, path: string, timeoutMs: number): Promise<Answer> {
  const headers: Record<string, string> = { accept: 'application/json', 'x-source-system': 'PHARMTRACK' };
  if (c.secret) headers[c.protocol === 'hmis-api' ? 'x-api-key' : 'authorization'] = c.protocol === 'hmis-api' ? c.secret : `Bearer ${c.secret}`;
  try {
    const res = await fetch(`${c.baseUrl}${path}`, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return { failed: err.name === 'TimeoutError' ? `no answer in ${Math.round(timeoutMs / 1000)} seconds` : (err.cause?.code ?? 'the connection failed') };
  }
}

const list = (xs: string[]) => xs.join(', ');

/**
 * Tests a connection by reading only: nothing is dispensed, billed or changed
 * in the other system.
 */
export async function probe(c: Connection, subjects: ProbeSubjects, timeoutMs = 8000): Promise<CheckStep[]> {
  const name = SYSTEM_NAME[c.system];
  const steps: CheckStep[] = [];
  const answers = (detail = `${name} answered at ${c.baseUrl}.`) => steps.push({ name: 'Address', ok: true, detail });
  const noAnswer = (why: string) => steps.push({ name: 'Address', ok: false, detail: `${name} could not be reached at ${c.baseUrl}: ${why}.` });
  const wrongPlace = (status: number) =>
    steps.push({ name: 'Address', ok: false, detail: `Something answered at ${c.baseUrl} (status ${status}), but not ${name}'s connection for PharmTrack. Check the address: it usually ends in /api/v1.` });
  const key = (ok: boolean | null, detail: string) => steps.push({ name: 'Key', ok, detail });

  if (c.protocol === 'synergyone') {
    // CliniTrack checks PharmTrack's token first, then whether it knows the facility.
    const codes = subjects.facilityCodes.length ? subjects.facilityCodes.slice(0, 20) : ['pharmtrack-connection-test'];
    const results = await Promise.all(codes.map((f) => get(c, `/integration/eqms-relay/pharmtrack/${encodeURIComponent(f)}/queue?counterId=1`, timeoutMs)));
    const first = results[0];
    if ('failed' in first) return noAnswer(first.failed), steps;
    if (first.status === 401 || first.status === 403) {
      answers();
      key(false, c.secret ? 'CliniTrack refused the key. It must be the same as PHARMTRACK_INBOUND_TOKEN in CliniTrack.' : 'No key is set. Enter the one set as PHARMTRACK_INBOUND_TOKEN in CliniTrack.');
      return steps;
    }
    const unknown = (a: Answer) => 'status' in a && a.status === 404 && /not known to CliniTrack/i.test(String(a.body?.message));
    if (first.status >= 500) return noAnswer(`it answered with an error (status ${first.status})`), steps;
    const recognised = (a: Answer) => 'status' in a && ((a.status === 200 && Array.isArray(a.body?.waiting)) || (a.status === 400 && typeof a.body?.message === 'string') || unknown(a));
    if (!recognised(first)) return wrongPlace(first.status), steps;
    answers();
    key(true, 'CliniTrack accepted the key.');
    if (!subjects.facilityCodes.length) {
      steps.push({ name: 'Facilities', ok: null, detail: 'No facility here takes prescriptions from CliniTrack yet. Add one under Administration > Facilities.' });
      return steps;
    }
    const missing = codes.filter((_, i) => unknown(results[i]));
    const unchecked = codes.filter((_, i) => !recognised(results[i]));
    steps.push(
      missing.length
        ? { name: 'Facilities', ok: false, detail: `CliniTrack does not know facility code ${list(missing)}. Correct it under Administration > Facilities.` }
        : unchecked.length
          ? { name: 'Facilities', ok: null, detail: `CliniTrack did not answer for ${list(unchecked)}. Test again.` }
          : { name: 'Facilities', ok: true, detail: `CliniTrack knows ${list(codes)}.` },
    );
    return steps;
  }

  if (c.protocol === 'hmis-api') {
    const a = await get(c, '/integration/hmis/stores', timeoutMs);
    if ('failed' in a) return noAnswer(a.failed), steps;
    if (a.status >= 500) return noAnswer(`it answered with an error (status ${a.status})`), steps;
    if (a.status === 401 || a.status === 403) {
      answers();
      key(
        false,
        !c.secret
          ? 'No API key is set. Create one in SupplyTrack under API clients, with the hmis scope.'
          : a.status === 401
            ? 'SupplyTrack refused the API key. Check it, or create a new one in SupplyTrack under API clients.'
            : 'SupplyTrack knows the API key but does not let it read stores. It needs the hmis scope and a user with the HMIS (integration) role.',
      );
      return steps;
    }
    if (a.status !== 200 || !Array.isArray(a.body)) return wrongPlace(a.status), steps;
    answers();
    key(true, 'SupplyTrack accepted the API key.');
    const known = new Set((a.body as { code?: string; hmisLocationCodes?: string[] }[]).flatMap((s) => [s.code, ...(s.hmisLocationCodes ?? [])]));
    if (!subjects.storeIds.length) {
      steps.push({ name: 'Stores', ok: null, detail: 'No pharmacy is set up here yet. Add one under Administration > Facilities.' });
      return steps;
    }
    const missing = subjects.storeIds.filter((s) => !known.has(s));
    steps.push(
      missing.length
        ? { name: 'Stores', ok: false, detail: `SupplyTrack has no store this key may use for ${list(missing)}. In SupplyTrack, give the key's user that store, and map the id under HMIS integration > Mappings (LOCATION) unless it is the store code.` }
        : { name: 'Stores', ok: true, detail: `SupplyTrack has a store for ${list(subjects.storeIds)}.` },
    );
    return steps;
  }

  // PharmTrack's own contracts. SupplyTrack's has a read to try the key on; CliniTrack's has none.
  const readable = c.system === 'SUPPLYTRACK' && subjects.storeIds.length > 0 && !!subjects.hptCode;
  const a = await get(c, readable ? `/stores/${encodeURIComponent(subjects.storeIds[0])}/items/${encodeURIComponent(subjects.hptCode!)}/batches` : '/health', timeoutMs);
  if ('failed' in a) return noAnswer(a.failed), steps;
  if (a.status >= 500) return noAnswer(`it answered with an error (status ${a.status})`), steps;
  answers(`Something answered at ${c.baseUrl}.`);
  if (a.status === 401 || a.status === 403) key(false, `${name} refused the key.`);
  else if (readable && a.status === 200 && Array.isArray(a.body?.batches)) key(true, `${name} accepted the call and sent stock for ${subjects.storeIds[0]}.`);
  else key(null, `The key could not be checked: this connection type has no test for it${readable ? ` that ${name} answered` : ''}.`);
  return steps;
}
