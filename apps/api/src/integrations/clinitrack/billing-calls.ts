import { connection } from '../connectors/settings';
import { callJson, IntegrationError } from '../http';

/** Where a prescription line stands with billing in CliniTrack. */
export interface LineBilling {
  /** CliniTrack's order item id. */
  id: string;
  /** PAID | COVERED | ON_ACCOUNT | BILLED_ON_DISPENSE | UNPAID | UNPRICED | PREAUTH | NOT_BILLED | CANCELLED */
  state: string;
  /** Whether it can be handed over as far as billing goes. */
  clear: boolean;
  message: string;
  accountNumber: string | null;
  chargedKes: number;
  patientKes: number;
  dueKes: number;
  payers: string[];
  receipts: { number: string | null; method: string; at: string }[];
}

export interface Customer {
  id: string;
  fileNumber: string;
  name: string;
  sex: string;
  dateOfBirth: string;
}

export interface NewCustomer {
  firstName: string;
  lastName: string;
  sex: string;
  dateOfBirth?: string;
  ageYears?: number;
  phone?: string;
  confirmNotDuplicate?: boolean;
}

export interface SaleRequest {
  saleId: string;
  facilityCode: string;
  soldBy: string;
  patientId?: string;
  newPatient?: NewCustomer;
  items: { ref: string; codes: string[]; hptCode: string; name: string; quantity: number; dose: string; frequency: string; route: string; durationDays: number; instructions?: string }[];
}

export interface Sale {
  saleId: string;
  order: { id: string; number: string; orderedAt: string };
  visit: { id: string; number: string };
  patient: Customer;
  cashierTicket: string | null;
  items: { id: string; ref: string | null; code: string; name: string; quantity: number; billing: Omit<LineBilling, 'id'> }[];
}

/** CliniTrack's REST calls for billing, under `path` of its API. An older CliniTrack answers 404 to them. */
export class ClinitrackBillingCalls {
  constructor(private readonly path: string) {}

  private post<T>(call: string, body: unknown, timeoutMs: number) {
    const { baseUrl, secret } = connection('CLINITRACK');
    return callJson<T>(baseUrl, 'POST', `${this.path}/${call}`, { token: secret, timeoutMs, body });
  }

  /** Null when this CliniTrack does not have the billing check yet. */
  async billing(refs: string[]): Promise<LineBilling[] | null> {
    try {
      const out: LineBilling[] = [];
      for (let i = 0; i < refs.length; i += 200) {
        const { items } = await this.post<{ items?: LineBilling[] }>('billing-checks', { items: refs.slice(i, i + 200) }, 6_000);
        if (!Array.isArray(items)) throw new IntegrationError('CliniTrack answered the billing check without the items.', 502);
        out.push(...items);
      }
      return out;
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
  }

  async customers(facilityCode: string, q: string): Promise<Customer[]> {
    return (await this.post<{ customers: Customer[] }>('customers', { facilityCode, q }, 8_000)).customers;
  }

  sell(sale: SaleRequest): Promise<Sale> {
    return this.post<Sale>('otc-sales', sale, 20_000);
  }
}

/** The address itself is unknown to CliniTrack, as against a facility or patient it does not know. */
export const missing = (e: unknown) => e instanceof IntegrationError && e.status === 404 && /^(Cannot POST|Not found$)/i.test(String(e.body?.message ?? 'Not found'));
