import { Injectable } from '@nestjs/common';
import type { BatchAllocation, StockBatch } from '../domain/dispensing';
import { connection } from './connectors/settings';
import { callJson } from './http';

/**
 * Client for SupplyTrack (stock, batches, stores). Contract: docs/api/supplytrack-contract.md.
 * Drugs are identified by PPB HPT code.
 */
export abstract class SupplyTrackClient {
  abstract getBatches(storeId: string, hptCode: string): Promise<StockBatch[]>;
  /** Reserves the allocations. Returns SupplyTrack's reservation id. Idempotent on the key. */
  abstract reserve(req: {
    storeId: string;
    hptCode: string;
    allocations: BatchAllocation[];
    reference: string;
    idempotencyKey: string;
    /** Controlled drugs: who witnessed the dispense (PharmTrack user id). */
    witnessedBy?: string;
  }): Promise<{ reservationId: string; expiresAt: string }>;
  /** Deducts reserved stock (dispensed). */
  abstract commit(reservationId: string, idempotencyKey: string): Promise<void>;
  abstract release(reservationId: string, idempotencyKey: string): Promise<void>;
  /**
   * What a reservation will take out of stock that SupplyTrack does not know
   * about yet. Null when SupplyTrack itself holds the reservation, because its
   * batch quantities already leave reserved stock out.
   */
  unreportedStock(_reservationId: string): { storeId: string; hptCode: string; batches: { batchNumber: string; quantity: number }[] } | null {
    return null;
  }
  /** Restocks returned medicine into a batch. */
  abstract returnStock(req: {
    storeId: string;
    hptCode: string;
    batchNumber: string;
    quantity: number;
    reason: string;
    reference: string;
    idempotencyKey: string;
    /** Controlled drugs: who witnessed the return. */
    witnessedBy?: string;
  }): Promise<void>;
  /**
   * Adds stock to the store. Idempotent on the key. SupplyTrack's own refusals
   * come back as an IntegrationError with their `body`.
   */
  abstract addStock(req: {
    storeId: string;
    hptCode: string;
    /** SupplyTrack's product, when it holds several for the medicine. */
    itemCode?: string;
    batchNumber: string;
    /** YYYY-MM-DD */
    expiryDate: string;
    quantity: number;
    unitCost?: number;
    source: string;
    addedBy: string;
    /** Controlled drugs: who witnessed it. */
    witnessedBy?: string;
    idempotencyKey: string;
  }): Promise<{ receiptNumber?: string; itemCode?: string; onHand?: number }>;
  /** Monthly stock-out report for a facility. Returns SupplyTrack's reference. */
  abstract submitStockOutReport(report: unknown, idempotencyKey: string): Promise<{ reference?: string }>;
}

interface BatchDto {
  batchNumber: string;
  expiryDate: string;
  quantityAvailable: number;
}

@Injectable()
export class HttpSupplyTrackClient extends SupplyTrackClient {
  private get base() {
    return connection('SUPPLYTRACK', 'pharmtrack-v1').baseUrl;
  }
  private get token() {
    return connection('SUPPLYTRACK', 'pharmtrack-v1').secret;
  }

  async getBatches(storeId: string, hptCode: string): Promise<StockBatch[]> {
    const res = await callJson<{ batches: BatchDto[] }>(
      this.base,
      'GET',
      `/stores/${encodeURIComponent(storeId)}/items/${encodeURIComponent(hptCode)}/batches`,
      { token: this.token },
    );
    return res.batches.map((b) => ({ ...b, expiryDate: new Date(b.expiryDate) }));
  }

  async reserve(req: Parameters<SupplyTrackClient['reserve']>[0]) {
    const { idempotencyKey, allocations, witnessedBy: _witness, ...rest } = req;
    return callJson<{ reservationId: string; expiresAt: string }>(this.base, 'POST', '/reservations', {
      idempotencyKey,
      token: this.token,
      body: {
        ...rest,
        lines: allocations.map((a) => ({
          batchNumber: a.batchNumber,
          expiryDate: a.expiryDate.toISOString().slice(0, 10),
          quantity: a.quantity,
        })),
      },
    });
  }

  async commit(reservationId: string, idempotencyKey: string) {
    await callJson(this.base, 'POST', `/reservations/${encodeURIComponent(reservationId)}/commit`, {
      idempotencyKey,
      token: this.token,
    });
  }

  async release(reservationId: string, idempotencyKey: string) {
    await callJson(this.base, 'POST', `/reservations/${encodeURIComponent(reservationId)}/release`, {
      idempotencyKey,
      token: this.token,
    });
  }

  async returnStock(req: Parameters<SupplyTrackClient['returnStock']>[0]) {
    const { idempotencyKey, ...body } = req;
    await callJson(this.base, 'POST', '/stock/returns', { idempotencyKey, token: this.token, body });
  }

  async addStock(req: Parameters<SupplyTrackClient['addStock']>[0]) {
    const { idempotencyKey, ...body } = req;
    return (await callJson<{ receiptNumber?: string; itemCode?: string; onHand?: number } | undefined>(this.base, 'POST', '/stock/receipts', { idempotencyKey, token: this.token, body })) ?? {};
  }

  async submitStockOutReport(report: unknown, idempotencyKey: string) {
    return callJson<{ reference?: string }>(this.base, 'POST', '/reports/stock-outs', { idempotencyKey, token: this.token, body: report });
  }
}
