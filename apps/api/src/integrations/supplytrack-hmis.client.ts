import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { StockBatch } from '../domain/dispensing';
import { connection } from './connectors/settings';
import { callJson, IntegrationError } from './http';
import { SupplyTrackClient } from './supplytrack.client';

/**
 * SupplyTrack as it is built today (sil_procurement, "HMIS pull / push API"),
 * chosen with SUPPLYTRACK_PROTOCOL=hmis-api:
 *
 *   GET  /integration/hmis/stock            usable batches of the item in the store (FEFO)
 *   POST /integration/hmis/pricelist/item   is the item known (HPT code as item code, GTIN or HMIS DRUG mapping)
 *   POST /integration/hmis/stocklevel       take dispensed stock out of the batches PharmTrack chose, idempotent on `reference`
 *   POST /integration/hmis/returns          put returned stock back on its batch, idempotent on `reference`
 *   POST /integration/hmis/receipts         add stock that reached the pharmacy, idempotent on `reference`
 *
 * Every call carries the API key (scope `hmis`) in `x-api-key`. PharmTrack's
 * store id is sent as SupplyTrack's `storeCode` (a store code or an HMIS
 * LOCATION mapping), and the HPT code as the item (an item code, GTIN or HMIS
 * DRUG mapping): map them in SupplyTrack under HMIS integration → Mappings.
 *
 * SupplyTrack has no reservations, so `reserve` checks the item and returns a
 * self-contained token (store, item, batches, witness); `commit` (from the
 * outbox) posts the dispense to `/stocklevel` with each batch named;
 * `release` has nothing to undo. A controlled-drug witness is sent as
 * `witnessName` (PharmTrack's user id), on dispenses and returns. Stock-out
 * reports are not sent: SupplyTrack works stock-outs out itself and pushes
 * stock.out events.
 */
@Injectable()
export class HmisApiSupplyTrackClient extends SupplyTrackClient {
  private get connection() {
    return connection('SUPPLYTRACK', 'hmis-api');
  }
  private get base() {
    return this.connection.baseUrl;
  }
  /** `api`: read batches from SupplyTrack (GET /integration/hmis/stock); `untracked`: one placeholder batch, SupplyTrack picks the batch. */
  private get batches() {
    return this.connection.batches;
  }
  private get headers() {
    return { 'x-api-key': this.connection.secret ?? '' };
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
      // The batches chosen (none with the untracked placeholder: SupplyTrack picks FEFO).
      a: req.allocations.filter((a) => a.batchNumber !== UNTRACKED_BATCH).map((a) => ({ b: a.batchNumber, q: a.quantity })),
      ...(req.witnessedBy ? { w: req.witnessedBy } : {}),
    };
    return { reservationId: encodeReservation(token), expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
  }

  async commit(reservationId: string) {
    const t = decodeReservation(reservationId);
    const lines = t.a?.length ? t.a.map((a) => ({ item: t.h, quantity: a.q, batchNumber: a.b })) : [{ item: t.h, quantity: t.q }];
    await callJson(this.base, 'POST', '/integration/hmis/stocklevel', {
      headers: this.headers,
      body: { reference: t.r, storeCode: t.s, dispensedOn: t.d, ...(t.w ? { witnessName: t.w } : {}), lines },
    });
  }

  /** Until `commit` reaches SupplyTrack, its stock still counts what was just dispensed. */
  unreportedStock(reservationId: string) {
    // Left from before SUPPLYTRACK_PROTOCOL=hmis-api: SupplyTrack holds that one itself.
    if (!reservationId.startsWith(PREFIX)) return null;
    const t = decodeReservation(reservationId);
    return { storeId: t.s, hptCode: t.h, batches: (t.a ?? []).map((a) => ({ batchNumber: a.b, quantity: a.q })) };
  }

  /** Nothing was held in SupplyTrack, so there is nothing to release. */
  async release() {}

  /** Puts the stock back on the batch it was dispensed from (SupplyTrack checks it was dispensed there through this API). */
  async returnStock(req: Parameters<SupplyTrackClient['returnStock']>[0]): Promise<void> {
    if (req.batchNumber === UNTRACKED_BATCH) {
      throw new IntegrationError(
        `This dispense was made with SUPPLYTRACK_BATCHES=untracked, so its batch is not known here: put the stock back in SupplyTrack by hand (a stock adjustment).`,
        undefined,
        false,
      );
    }
    await callJson(this.base, 'POST', '/integration/hmis/returns', {
      headers: this.headers,
      body: {
        reference: stockReference(req.idempotencyKey),
        storeCode: req.storeId,
        item: req.hptCode,
        batchNumber: req.batchNumber,
        quantity: req.quantity,
        reason: req.reason.slice(0, 500),
        ...(req.witnessedBy ? { witnessName: req.witnessedBy } : {}),
      },
    });
  }

  /** Adds stock as a posted SupplyTrack receipt. */
  async addStock(req: Parameters<SupplyTrackClient['addStock']>[0]) {
    const res = await callJson<{ receiptNumber: string; itemCode: string; stockLevels: { onHand: number }[] }>(this.base, 'POST', '/integration/hmis/receipts', {
      headers: this.headers,
      body: {
        reference: stockReference(req.idempotencyKey),
        storeCode: req.storeId,
        item: req.hptCode,
        ...(req.itemCode ? { itemCode: req.itemCode } : {}),
        batchNumber: req.batchNumber,
        expiryDate: req.expiryDate,
        quantity: req.quantity,
        ...(req.unitCost !== undefined ? { unitCost: req.unitCost } : {}),
        source: req.source,
        addedBy: req.addedBy.slice(0, 100),
        ...(req.witnessedBy ? { witnessName: req.witnessedBy } : {}),
      },
    });
    return { receiptNumber: res.receiptNumber, itemCode: res.itemCode, onHand: res.stockLevels?.[0]?.onHand };
  }

  /**
   * Not sent: SupplyTrack works stock-outs out from its own stock and tells
   * PharmTrack with stock.out events, so the report stays in PharmTrack
   * (screen and CSV). The outbox entry completes with nothing to send.
   */
  async submitStockOutReport(): Promise<{ reference?: string }> {
    return {};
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
  /** batches chosen: number and quantity (absent in tokens made before batches were sent) */ a?: { b: string; q: number }[];
  /** controlled drugs: witness */ w?: string;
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
