import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../common/audit.service';
import { Actor, assertFacilityAllowed, Role } from '../common/auth';
import { normaliseHpt } from '../domain/codes';
import { IntegrationError } from '../integrations/http';
import { IntegrationsService } from '../integrations/integrations.service';
import { UNTRACKED_BATCH } from '../integrations/supplytrack-hmis.client';
import { SupplyTrackClient } from '../integrations/supplytrack.client';
import { PrismaService } from '../prisma/prisma.service';
import { AddStockDto } from './dispensing.dto';
import { DispensingService } from './dispensing.service';

/** Stock that reaches the pharmacy, added to SupplyTrack from PharmTrack. */
@Injectable()
export class StockService {
  private readonly logger = new Logger(StockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supply: SupplyTrackClient,
    private readonly integrations: IntegrationsService,
    private readonly dispensing: DispensingService,
    private readonly audit: AuditService,
  ) {}

  /** What the store holds of one medicine now. `batches` is null when SupplyTrack picks batches itself and does not say. */
  async inStore(storeId: string, hptCode: string, actor: Actor) {
    await this.assertStore(storeId, actor);
    const drug = await this.drug(hptCode);
    try {
      const batches = await this.dispensing.availableBatches(storeId, drug.hptCode);
      if (batches.some((b) => b.batchNumber === UNTRACKED_BATCH)) return { available: null, batches: null };
      return {
        available: batches.reduce((s, b) => s + b.quantityAvailable, 0),
        batches: batches.map((b) => ({ batchNumber: b.batchNumber, expiryDate: b.expiryDate.toISOString().slice(0, 10), quantity: b.quantityAvailable })),
      };
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      this.logger.warn(`Stock of ${drug.hptCode} in ${storeId} not read: ${e.message}`);
      throw e.status === 404 ? new NotFoundException('SupplyTrack does not know this medicine or store. Check the mappings there.') : new BadGatewayException('SupplyTrack did not answer.');
    }
  }

  /**
   * Adds stock straight away rather than through the outbox, so a refusal
   * (wrong expiry date, a batch on hold…) reaches the person holding the box.
   * The key makes a second try after a lost answer safe: SupplyTrack adds it once.
   */
  async add(dto: AddStockDto, actor: Actor, idempotencyKey: string = randomUUID()) {
    await this.assertStore(dto.storeId, actor);
    const drug = await this.drug(dto.hptCode);
    const batchNumber = dto.batchNumber.trim();
    const source = dto.source.trim();
    if (!batchNumber) throw new BadRequestException('Give the batch number on the pack.');
    if (source.length < 3) throw new BadRequestException('Say where the stock came from.');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
    if (dto.expiryDate <= today) throw new BadRequestException('This batch has expired: it cannot be added to stock.');
    const witness = dto.witnessedBy?.trim();
    if (drug.controlledSchedule !== 'NONE' && !witness) throw new BadRequestException(`${drug.genericName} is a controlled drug: a witness must confirm the stock added.`);
    if (witness === actor.id) throw new BadRequestException('The witness must be a different person from the one adding the stock.');
    if ((await this.integrations.recalledBatches(drug.hptCode)).has(batchNumber)) {
      throw new ConflictException(`Batch ${batchNumber} of ${drug.genericName} is recalled: keep it apart and do not add it to stock.`);
    }

    const added = await this.supply
      .addStock({
        storeId: dto.storeId,
        hptCode: drug.hptCode,
        itemCode: dto.itemCode,
        batchNumber,
        expiryDate: dto.expiryDate,
        quantity: dto.quantity,
        unitCost: dto.unitCost,
        source,
        addedBy: actor.id,
        witnessedBy: witness || undefined,
        idempotencyKey: `stock.add:${actor.id}:${idempotencyKey}`,
      })
      .catch((e: unknown) => {
        throw this.explain(e);
      });
    await this.audit.log(this.prisma, actor, 'stock.add', 'Stock', `${dto.storeId}/${drug.hptCode}/${batchNumber}`, undefined, {
      quantity: dto.quantity, expiryDate: dto.expiryDate, unitCost: dto.unitCost, source, witnessedBy: witness, itemCode: added.itemCode, receiptNumber: added.receiptNumber,
    });
    return { storeId: dto.storeId, hptCode: drug.hptCode, batchNumber, quantity: dto.quantity, receiptNumber: added.receiptNumber ?? null, onHand: added.onHand ?? null };
  }

  /** SupplyTrack's refusals in its own words; anything unclear says that trying again is safe. */
  private explain(e: unknown): unknown {
    if (!(e instanceof IntegrationError)) return e;
    this.logger.warn(`Stock not added: ${e.message}`);
    if (e.retryable || e.status === undefined) {
      return new BadGatewayException('SupplyTrack did not answer, so it is not certain the stock was added. Press Add stock again: it is never added twice.');
    }
    if (e.status === 401 || e.status === 403) return new BadGatewayException("SupplyTrack does not let PharmTrack add stock to this store. Its administrator must give PharmTrack's service user this store and the permission to add stock.");
    if (e.status === 404 && /Cannot POST/i.test(e.message)) return new BadGatewayException('This SupplyTrack cannot take stock added from PharmTrack yet: it must be updated first.');
    const { message, code, candidates } = e.body ?? {};
    const text = Array.isArray(message) ? message.join('; ') : message;
    if (code === 'UNKNOWN_ITEM') return new BadRequestException('SupplyTrack does not know this medicine. Check the mappings there.');
    if (code === 'SECOND_SIGNATURE_REQUIRED') return new BadRequestException({ statusCode: 400, message: 'SupplyTrack holds this as a controlled drug: a witness must confirm the stock added.', code });
    return new HttpException({ statusCode: e.status, message: text ?? 'SupplyTrack refused the stock.', code, candidates }, e.status);
  }

  private async drug(hptCode: string) {
    const drug = await this.prisma.drug.findUnique({ where: { hptCode: normaliseHpt(hptCode) } });
    if (!drug) throw new NotFoundException(`No medicine with HPT code ${hptCode}.`);
    return drug;
  }

  /** A pharmacy of a facility the person may work at. A store not set up here is left to SupplyTrack, but only for people not limited to some facilities. */
  private async assertStore(storeId: string, actor: Actor) {
    const pharmacy = await this.prisma.pharmacy.findUnique({ where: { id: storeId } });
    if (pharmacy) {
      if (!pharmacy.active) throw new BadRequestException(`${pharmacy.name} is switched off under Facilities.`);
      return assertFacilityAllowed(actor, { query: { facilityId: pharmacy.facilityId } });
    }
    if (actor.staff?.facilityIds.length && !actor.roles.includes(Role.ADMINISTRATOR)) throw new ForbiddenException(`Pharmacy ${storeId} is not set up under Facilities.`);
  }
}
