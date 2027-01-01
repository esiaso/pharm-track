import { Injectable } from '@nestjs/common';
import { ClinitrackBillingCalls, type Customer, type LineBilling, type Sale, type SaleRequest } from './clinitrack/billing-calls';
import { connection } from './connectors/settings';
import { callJson, IntegrationError } from './http';

/**
 * Client for CliniTrack. PharmTrack pushes events (billing lines, allergy
 * updates, prescription acknowledgements, price list) to one endpoint.
 * Contract: docs/api/clinitrack-contract.md.
 */
export abstract class ClinitrackClient {
  abstract deliverEvent(type: string, payload: unknown, idempotencyKey: string): Promise<{ reference?: string } | void>;

  /** Where these lines (CliniTrack order item ids) stand with billing; null when CliniTrack cannot say, being older. */
  async billing(_refs: string[]): Promise<LineBilling[] | null> {
    return null;
  }

  /** Customers on file, by their whole file number or phone number. */
  async customers(_facilityCode: string, _q: string): Promise<Customer[]> {
    throw new IntegrationError('This CliniTrack cannot look customers up.', 404, false);
  }

  /** Bills medicines sold over the counter. The same saleId sent again gets the same sale. */
  async sell(_sale: SaleRequest): Promise<Sale> {
    throw new IntegrationError('This CliniTrack cannot bill over-the-counter sales.', 404, false);
  }
}

@Injectable()
export class HttpClinitrackClient extends ClinitrackClient {
  private readonly calls = new ClinitrackBillingCalls('/integrations/pharmtrack');

  billing(refs: string[]) {
    return this.calls.billing(refs);
  }
  customers(facilityCode: string, q: string) {
    return this.calls.customers(facilityCode, q);
  }
  sell(sale: SaleRequest) {
    return this.calls.sell(sale);
  }

  async deliverEvent(type: string, payload: unknown, idempotencyKey: string) {
    const { baseUrl, secret } = connection('CLINITRACK');
    return callJson<{ reference?: string }>(baseUrl, 'POST', '/integrations/pharmtrack/events', {
      idempotencyKey,
      token: secret,
      body: { type, version: 1, occurredAt: new Date().toISOString(), idempotencyKey, payload },
    });
  }
}
