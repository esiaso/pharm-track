import type { StockBatch } from '../../domain/dispensing';
import type { PrismaService } from '../../prisma/prisma.service';
import { ClinitrackClient, HttpClinitrackClient } from '../clinitrack.client';
import { SynergyClinitrackClient } from '../clinitrack/synergy-clinitrack.client';
import { HmisApiSupplyTrackClient } from '../supplytrack-hmis.client';
import { HttpSupplyTrackClient, SupplyTrackClient } from '../supplytrack.client';
import { currentConnection } from './settings';

/** CliniTrack in the protocol its connector is set to now, so a change needs no restart. */
export class SwitchingClinitrackClient extends ClinitrackClient {
  private readonly v1 = new HttpClinitrackClient();
  private readonly synergy: SynergyClinitrackClient;

  constructor(prisma: PrismaService) {
    super();
    this.synergy = new SynergyClinitrackClient(prisma);
  }

  private get now(): ClinitrackClient {
    return currentConnection('CLINITRACK').protocol === 'synergyone' ? this.synergy : this.v1;
  }

  deliverEvent(type: string, payload: unknown, idempotencyKey: string) {
    return this.now.deliverEvent(type, payload, idempotencyKey);
  }
  billing(refs: string[]) {
    return this.now.billing(refs);
  }
  customers(facilityCode: string, q: string) {
    return this.now.customers(facilityCode, q);
  }
  sell(sale: Parameters<ClinitrackClient['sell']>[0]) {
    return this.now.sell(sale);
  }
}

/** SupplyTrack in the protocol its connector is set to now. */
export class SwitchingSupplyTrackClient extends SupplyTrackClient {
  private readonly v1 = new HttpSupplyTrackClient();
  private readonly hmis = new HmisApiSupplyTrackClient();

  private get now(): SupplyTrackClient {
    return currentConnection('SUPPLYTRACK').protocol === 'hmis-api' ? this.hmis : this.v1;
  }

  getBatches(storeId: string, hptCode: string): Promise<StockBatch[]> {
    return this.now.getBatches(storeId, hptCode);
  }
  reserve(req: Parameters<SupplyTrackClient['reserve']>[0]) {
    return this.now.reserve(req);
  }
  commit(reservationId: string, idempotencyKey: string) {
    return this.now.commit(reservationId, idempotencyKey);
  }
  release(reservationId: string, idempotencyKey: string) {
    return this.now.release(reservationId, idempotencyKey);
  }
  unreportedStock(reservationId: string) {
    return this.now.unreportedStock(reservationId);
  }
  returnStock(req: Parameters<SupplyTrackClient['returnStock']>[0]) {
    return this.now.returnStock(req);
  }
  addStock(req: Parameters<SupplyTrackClient['addStock']>[0]) {
    return this.now.addStock(req);
  }
  submitStockOutReport(report: unknown, idempotencyKey: string) {
    return this.now.submitStockOutReport(report, idempotencyKey);
  }
}
