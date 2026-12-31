import { Injectable } from '@nestjs/common';
import { connection } from '../integrations/connectors/settings';

/** A refusal or failure from CliniTrack's eQMS relay, with the message CliniTrack (or Marezi) gave. */
export class RelayError extends Error {
  constructor(
    message: string,
    /** The HTTP status; undefined when CliniTrack could not be reached. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Marezi's waiting and on-hold tokens at a counter, as the relay gives them. */
export interface RelayQueue {
  servicePoint: { code: string; name: string };
  counters: number[];
  waiting: Array<{ tokenId: number | null; tokenNumber: string; waitMinutes: number | null; fileNumber: string | null; ticket: string | null }>;
  held: Array<{ tokenId: number; tokenNumber: string; state: string; ticket: string | null }>;
}

/** The token now being served, from Call next or Call. */
export interface RelayCalled {
  tokenId: number;
  tokenNumber: string | null;
  fileNumber: string | null;
  ticket: string | null;
  encounterId: string | null;
  orderItemIds: string[];
  message: string | null;
}

export interface RelayTransfer {
  sentTo: { code: string; name: string; ticket: string | null };
  marezi: 'transferred' | 'completed';
}

/**
 * Marezi eQMS through CliniTrack. CliniTrack holds the facility's one Marezi connection and relays the
 * pharmacy's calls at `/integration/eqms-relay/pharmtrack/<facilityCode>/…`, with the bearer token PharmTrack
 * already uses for CliniTrack (CliniTrack's PHARMTRACK_INBOUND_TOKEN). PharmTrack never calls Marezi itself.
 */
export abstract class MareziRelayClient {
  abstract queue(facilityCode: string, counterId: number): Promise<RelayQueue>;
  abstract callNext(facilityCode: string, counterId: number): Promise<RelayCalled>;
  abstract callToken(facilityCode: string, counterId: number, tokenId: number): Promise<RelayCalled>;
  abstract callAgain(facilityCode: string, counterId: number): Promise<{ reannounced: boolean }>;
  abstract complete(facilityCode: string, counterId: number, tokenId: number): Promise<unknown>;
  abstract hold(facilityCode: string, kind: 'standby' | 'no-show', counterId: number, tokenId: number, remarks?: string): Promise<unknown>;
  abstract transfer(facilityCode: string, body: { counterId: number; tokenId: number; servicePointCode: string; remarks?: string }): Promise<RelayTransfer>;
}

@Injectable()
export class HttpMareziRelayClient extends MareziRelayClient {
  private async send<T>(facilityCode: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(process.env.MAREZI_RELAY_TIMEOUT_MS ?? 10_000));
    try {
      const { baseUrl, secret: token } = connection('CLINITRACK');
      const res = await fetch(`${baseUrl}/integration/eqms-relay/pharmtrack/${encodeURIComponent(facilityCode)}/${path}`, {
        method,
        signal: ctrl.signal,
        headers: {
          'content-type': 'application/json',
          'x-source-system': 'PHARMTRACK',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      if (!res.ok) throw new RelayError(relayMessage(res.status, text), res.status);
      return (text ? JSON.parse(text) : undefined) as T;
    } catch (e) {
      if (e instanceof RelayError) throw e;
      throw new RelayError(`CliniTrack did not answer (${(e as Error).name === 'AbortError' ? 'timed out' : (e as Error).message})`);
    } finally {
      clearTimeout(timer);
    }
  }

  queue(code: string, counterId: number) {
    return this.send<RelayQueue>(code, 'GET', `queue?counterId=${counterId}`);
  }
  callNext(code: string, counterId: number) {
    return this.send<RelayCalled>(code, 'POST', 'call-next', { counterId });
  }
  callToken(code: string, counterId: number, tokenId: number) {
    return this.send<RelayCalled>(code, 'POST', `tokens/${tokenId}/call`, { counterId });
  }
  callAgain(code: string, counterId: number) {
    return this.send<{ reannounced: boolean }>(code, 'POST', 'call-again', { counterId });
  }
  complete(code: string, counterId: number, tokenId: number) {
    return this.send(code, 'POST', 'complete', { counterId, tokenId });
  }
  hold(code: string, kind: 'standby' | 'no-show', counterId: number, tokenId: number, remarks?: string) {
    return this.send(code, 'POST', kind, { counterId, tokenId, ...(remarks ? { remarks } : {}) });
  }
  transfer(code: string, body: { counterId: number; tokenId: number; servicePointCode: string; remarks?: string }) {
    return this.send<RelayTransfer>(code, 'POST', 'transfer', body);
  }
}

/** CliniTrack's own words when it gave any (Nest errors carry `message`), else the status. */
export function relayMessage(status: number, text: string): string {
  try {
    const m = (JSON.parse(text) as { message?: unknown }).message;
    if (Array.isArray(m)) return m.join('; ');
    if (typeof m === 'string' && m) return m;
  } catch {
    /* not JSON */
  }
  if (status === 401) return 'CliniTrack refused PharmTrack\'s token (check the CliniTrack key under Administration > Connectors, or CLINITRACK_TOKEN)';
  return `CliniTrack answered ${status}`;
}
