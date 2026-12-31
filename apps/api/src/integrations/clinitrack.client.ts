import { Injectable } from '@nestjs/common';
import { connection } from './connectors/settings';
import { callJson } from './http';

/**
 * Client for CliniTrack. PharmTrack pushes events (billing lines, allergy
 * updates, prescription acknowledgements, price list) to one endpoint.
 * Contract: docs/api/clinitrack-contract.md.
 */
export abstract class ClinitrackClient {
  abstract deliverEvent(type: string, payload: unknown, idempotencyKey: string): Promise<{ reference?: string } | void>;
}

@Injectable()
export class HttpClinitrackClient extends ClinitrackClient {
  async deliverEvent(type: string, payload: unknown, idempotencyKey: string) {
    const { baseUrl, secret } = connection('CLINITRACK');
    return callJson<{ reference?: string }>(baseUrl, 'POST', '/integrations/pharmtrack/events', {
      idempotencyKey,
      token: secret,
      body: { type, version: 1, occurredAt: new Date().toISOString(), idempotencyKey, payload },
    });
  }
}
