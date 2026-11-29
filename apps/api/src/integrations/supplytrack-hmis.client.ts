import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { StockBatch } from '../domain/dispensing';
import { callJson, IntegrationError } from './http';
import { SupplyTrackClient } from './supplytrack.client';

/**
 * SupplyTrack as it is built today (sil_procurement, "HMIS pull / push API"),
 * chosen with SUPPLYTRACK_PROTOCOL=hmis-api:
 *
 *   POST /integration/hmis/pricelist/item   is the item known (HPT code as item code, GTIN or HMIS DRUG mapping)
 *   POST /integration/hmis/stocklevel       take dispensed stock out, FEFO, idempotent on `reference`
 *
 * Every call carries the API key (scope `hmis`) in `x-api-key`. PharmTrack's
 * store id is sent as SupplyTrack's `storeCode` (a store code or an HMIS
 * LOCATION mapping), and the HPT code as the item (an item code, GTIN or HMIS
 * DRUG mapping): map them in SupplyTrack under HMIS integration → Mappings.
 *
 * SupplyTrack has no reservations, so `reserve` checks the item and returns a
 * self-contained token; `commit` (from the outbox) posts the dispense to
 * `/stocklevel`; `release` has nothing to undo. SupplyTrack does not yet
 * publish batches, take returns or take stock-out reports over its API; see
 * docs/api/supplytrack-hmis-api.md for what each of those needs.
 */
@Injectable()
export class HmisApiSupplyTrackClient extends SupplyTrackClient {
  private readonly base = process.env.SUPPLYTRACK_BASE_URL ?? 'http://localhost:3000/api/v1';
  private readonly apiKey = process.env.SUPPLYTRACK_API_KEY ?? '';
  /** `api`: read batches from SupplyTrack (GET /integration/hmis/stock); `untracked`: one placeholder batch, SupplyTrack picks the batch. */
  private readonly batches = process.env.SUPPLYTRACK_BATCHES === 'untracked' ? 'untracked' : 'api';

  private get headers() {
    return { 'x-api-key': this.apiKey };
  }

  async getBatches(storeId: string, hptCode: string): Promise<StockBatch[]> {
    if (this.batches === 'untracked') return [{ batchNumber: UNTRACKED_BATCH, expiryDate: new Date(UNTRACKED_EXPIRY), quantityAvailable: Number.MAX_SAFE_INTEGER }];
    try {
      const res = await callJson<{ batches: { batchNumber: string; expiryDate: string; quantityAvailable: number }[] }>(
        this.base,
        'GET',
        `/integration/hmis/stock?storeCode=${encodeURIComponent(storeId)}&item=${encodeURIComponent(hptCode)}`,
        { headers: this.headers },
      );
      return res.batches.map((b) => ({ ...b, expiryDate: new Date(b.expiryDate) }));
    } catch (e) {
      if (e instanceof IntegrationError && e.status === 404 && /Cannot GET/i.test(e.message)) {
        throw new IntegrationError(
          'SupplyTrack does not publish batches yet (GET /integration/hmis/stock). Add it there, or set SUPPLYTRACK_BATCHES=untracked to let SupplyTrack pick batches.',
          404,
          false,
        );
      }
      throw e;
    }
  }

  async reserve(req: Parameters<SupplyTrackClient['reserve']>[0]) {
    const quantity = req.allocations.reduce((s, a) => s + a.quantity, 0);
    const res = await callJson<{ items: { ref: string; status: string }[] }>(this.base, 'POST', '/integration/hmis/pricelist/item', {
      headers: this.headers,
      body: { items: [req.hptCode], storeCode: req.storeId },
    });
    const status = res.items?.[0]?.status;
    if (status === 'NOT_FOUND') throw new IntegrationError(`SupplyTrack has no item for HPT ${req.hptCode}: map it under HMIS integration → Mappings (DRUG).`, 404, false);
    if (status === 'INACTIVE') throw new IntegrationError(`SupplyTrack's item for HPT ${req.hptCode} is inactive.`, 409, false);
    const token: ReservationToken = {
      s: req.storeId,
      h: req.hptCode,
      q: quantity,
      r: stockReference(req.idempotencyKey),
      d: new Date().toISOString().slice(0, 10),
    };
    return { reservationId: encodeReservation(token), expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
  }

  async commit(reservationId: string) {
    const t = decodeReservation(reservationId);
    await callJson(this.base, 'POST', '/integration/hmis/stocklevel', {
      headers: this.headers,
      body: { reference: t.r, storeCode: t.s, dispensedOn: t.d, lines: [{ item: t.h, quantity: t.q }] },
    });
  }

  /** Nothing was held in SupplyTrack, so there is nothing to release. */
  async release() {}

  async returnStock(): Promise<void> {
    throw new IntegrationError('SupplyTrack takes no returns over its API yet: put the returned stock back in SupplyTrack by hand (a stock adjustment).', undefined, false);
  }

  async submitStockOutReport(): Promise<{ reference?: string }> {
    throw new IntegrationError('SupplyTrack takes no stock-out reports over its API yet: download the report as CSV instead.', undefined, false);
  }
}

export const UNTRACKED_BATCH = 'SUPPLYTRACK-FEFO';
export const UNTRACKED_EXPIRY = '2099-12-31';

interface ReservationToken {
  /** store */ s: string;
  /** HPT code */ h: string;
  /** quantity */ q: number;
  /** SupplyTrack reference (idempotency) */ r: string;
  /** business date of the dispense */ d: string;
}

const PREFIX = 'stk1.';

/** SupplyTrack's `reference` is at most 60 characters: a hash of PharmTrack's key, the same on every retry. */
export function stockReference(idempotencyKey: string) {
  return `pharmtrack-${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 40)}`;
}

export function encodeReservation(t: ReservationToken) {
  return PREFIX + Buffer.from(JSON.stringify(t)).toString('base64url');
}

export function decodeReservation(id: string): ReservationToken {
  if (!id.startsWith(PREFIX)) throw new IntegrationError(`Reservation ${id} was not made through SupplyTrack's HMIS API.`, undefined, false);
  try {
    const t = JSON.parse(Buffer.from(id.slice(PREFIX.length), 'base64url').toString('utf8')) as ReservationToken;
    if (typeof t.s === 'string' && typeof t.h === 'string' && typeof t.q === 'number' && typeof t.r === 'string') return t;
  } catch {
    /* below */
  }
  throw new IntegrationError(`Reservation ${id} cannot be read.`, undefined, false);
}
