import { subjectKey } from '../domain/dss-alert-key';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DispenseStatus, Drug, Prisma, PrescriptionItem } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Actor, assertFacilityAllowed } from '../common/auth';
import { BillingService } from '../billing/billing.service';
import { AuditService } from '../common/audit.service';
import { SafetyBlockedException } from '../common/errors';
import { normaliseHpt } from '../domain/codes';
import { allocateFefo, assertTransition, InvalidTransitionError, statusAfterDispense, StockBatch } from '../domain/dispensing';
import { isEarlyRefill } from '../domain/refills';
import type { SafetyAlert } from '../domain/types';
import { FormularyService } from '../formulary/formulary.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { OutboxService } from '../integrations/outbox.service';
import { IntegrationError } from '../integrations/http';
import { SupplyTrackClient } from '../integrations/supplytrack.client';
import { UNTRACKED_BATCH } from '../integrations/supplytrack-hmis.client';
import { PatientsService } from '../patients/patients.service';
import { num, PrismaService, Tx } from '../prisma/prisma.service';
import { NotificationsService } from '../refills/notifications.service';
import { RefillsService } from '../refills/refills.service';
import { ClinicalContextDto } from '../safety/safety.dto';
import { SafetyService } from '../safety/safety.service';
import { BillingStatusDto, DispenseDto, ReturnDto, ReturnsDto, VerifyDto } from './dispensing.dto';

type Item = PrescriptionItem & { drug: Drug };
type ReturnableLine = Prisma.DispenseLineGetPayload<{ include: { dispenseOrder: true; drug: true } }>;

/**
 * OK: enough to fill what is left. LOW: some, but not enough. OUT: none that
 * can be used. UNTRACKED: SupplyTrack picks the batches and does not say how
 * much there is. UNKNOWN: SupplyTrack could not answer.
 */
export type StockStatus = 'OK' | 'LOW' | 'OUT' | 'UNTRACKED' | 'UNKNOWN';
export interface StockOption {
  hptCode: string;
  drugId: string;
  /** A substitute from the same group, not the medicine prescribed. */
  substitute: boolean;
  status: StockStatus;
  /** In the store now, without recalled batches or stock already dispensed. */
  available: number | null;
  /** Of that, how much expires late enough for the course. */
  usable: number | null;
  nearestExpiry: string | null;
  message?: string;
}

@Injectable()
export class DispensingService {
  private readonly logger = new Logger(DispensingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly safety: SafetyService,
    private readonly supply: SupplyTrackClient,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly formulary: FormularyService,
    private readonly refills: RefillsService,
    private readonly notifications: NotificationsService,
    private readonly integrations: IntegrationsService,
    private readonly patients: PatientsService,
    private readonly billing: BillingService,
  ) {}

  /** Dispensing queue for a pharmacy store: STAT first, then oldest. */
  queue(storeId: string, statuses?: DispenseStatus[]) {
    return this.prisma.dispenseOrder.findMany({
      where: { storeId, status: { in: statuses ?? ['PENDING', 'IN_VERIFICATION', 'VERIFIED', 'PARTIALLY_DISPENSED'] } },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      include: { prescription: { select: { patientId: true, externalId: true, prescriberId: true, queueTokenNumber: true, channel: true, orderNumber: true } } },
      take: 200,
    });
  }

  async get(id: string) {
    const order = await this.prisma.dispenseOrder.findUnique({
      where: { id },
      include: {
        prescription: { include: { items: { include: { drug: true, safetyAlerts: true } } } },
        refillSchedule: true,
        lines: { include: { controlledEntry: true } },
        billingChecks: { orderBy: { checkedAt: 'asc' } },
      },
    });
    if (!order) throw new NotFoundException(`Dispense order ${id} not found.`);
    return order;
  }

  async startVerification(id: string, actor: Actor) {
    const order = await this.get(id);
    this.transition(order.status, 'IN_VERIFICATION');
    await this.prisma.dispenseOrder.update({ where: { id }, data: { status: 'IN_VERIFICATION' } });
    await this.audit.log(this.prisma, actor, 'dispense.start-verification', 'DispenseOrder', id);
    return this.get(id);
  }

  /** Pharmacist verification: re-runs safety checks; WARNINGs need the pharmacist's own override. */
  async verify(id: string, dto: VerifyDto, actor: Actor) {
    const order = await this.get(id);
    if (order.status === 'PENDING') this.transition('PENDING', 'IN_VERIFICATION');
    else this.transition(order.status, 'VERIFIED');
    const rx = order.prescription;
    const items = this.itemsForOrder(order);
    const lines = items.map((i) => ({
      ref: i.id,
      drug: i.drug,
      dose: num(i.dose)!,
      doseUnit: i.doseUnit,
      frequencyPerDay: num(i.frequencyPerDay)!,
      route: i.route,
    }));
    const context = (rx.clinicalContext ?? {}) as ClinicalContextDto;
    const alerts: SafetyAlert[] = await this.safety.evaluate(rx.patientId, context, lines, rx.facilityId, rx.id);
    if (order.kind === 'REFILL' && order.refillSchedule && isEarlyRefill(order.refillSchedule)) {
      alerts.push({
        key: subjectKey('EARLY_REFILL', `${order.refillSchedule.id}/${order.fillSequence}`, lines.find((l) => l.ref === order.refillSchedule!.prescriptionItemId)?.drug.hptCode ?? 'UNKNOWN'),
        itemRef: order.refillSchedule.prescriptionItemId,
        type: 'EARLY_REFILL',
        severity: 'WARNING',
        message: `Refill requested before ${order.refillSchedule.earliestRefillDate!.toISOString().slice(0, 10)}, the earliest allowed date.`,
      });
    }
    const evaluation = await this.safety.evaluateOverrides(alerts, dto.overrides ?? [], rx.facilityId, actor.id);
    if (!evaluation.canProceed) throw new SafetyBlockedException(evaluation);
    const reasons = new Map(evaluation.overridden.map((o) => [o.key, o.reason]));
    const authorisedBy = new Map(evaluation.overridden.filter((o) => o.authorisedBy).map((o) => [o.key, o.authorisedBy!]));

    await this.prisma.$transaction(async (tx) => {
      if (alerts.length) {
        await tx.safetyAlert.createMany({
          data: alerts.map((a) => ({
            prescriptionItemId: a.itemRef,
            stage: 'VERIFICATION' as const,
            alertKey: a.key,
            type: a.type,
            severity: a.severity,
            message: a.message,
            ruleRef: a.evidence?.ruleRef ?? null,
            ruleSource: a.evidence ? [a.evidence.source, a.evidence.version].filter(Boolean).join(' ') : null,
            overriddenBy: reasons.has(a.key) ? actor.id : null,
            overrideReason: reasons.get(a.key) ?? null,
            overrideAuthorisedBy: authorisedBy.get(a.key) ?? null,
          })),
        });
      }
      await tx.dispenseOrder.update({ where: { id }, data: { status: 'VERIFIED', verifiedBy: actor.id, verifiedAt: new Date() } });
      await this.audit.log(tx, actor, 'dispense.verify', 'DispenseOrder', id, undefined, { alerts: alerts.length, overrides: evaluation.overridden });
      for (const o of evaluation.overridden.filter((x) => x.severity === 'HARD_STOP')) {
        await this.audit.log(tx, actor, 'safety.hard-stop-override', 'DispenseOrder', id, undefined, { alert: o.key, type: o.type, message: o.message, authorisedBy: o.authorisedBy, reason: o.reason });
      }
    });
    return { order: await this.get(id), alerts };
  }

  /**
   * Live stock for what is left to dispense on an order, and for the approved
   * substitutes. If SupplyTrack cannot answer, the item says so and the order
   * can still be worked on.
   */
  async stockForOrder(id: string, actor: Actor) {
    const order = await this.get(id);
    assertFacilityAllowed(actor, { query: { facilityId: order.facilityId } });
    const open = this.itemsForOrder(order)
      .map((item) => ({ item, needed: num(item.quantity)! - this.dispensedInOrder(order.lines, item.id) }))
      .filter((x) => x.needed > 0);
    const groups = [...new Set(open.map((x) => x.item.drug.substitutionGroupId).filter((g): g is string => !!g))];
    const substitutes = groups.length
      ? await this.prisma.drug.findMany({ where: { substitutionGroupId: { in: groups }, formularyStatus: { in: ['ACTIVE', 'RESTRICTED'] } } })
      : [];
    // Two items can share a medicine or a substitute: SupplyTrack is asked once for each.
    const asked = new Map<string, Promise<{ batches: StockBatch[] } | { message: string }>>();
    const ask = (hptCode: string) => {
      const known = asked.get(hptCode);
      if (known) return known;
      const answer = this.availableBatches(order.storeId, hptCode).then(
        (batches) => ({ batches }),
        (e: unknown) => {
          this.logger.warn(`Stock of ${hptCode} in ${order.storeId} not read: ${(e as Error).message}`);
          if (!(e instanceof IntegrationError)) throw e;
          return { message: e.status === 404 ? 'SupplyTrack does not know this medicine or store. Check the mappings there.' : 'SupplyTrack did not answer.' };
        },
      );
      asked.set(hptCode, answer);
      return answer;
    };
    const items = await Promise.all(
      open.map(async ({ item, needed }) => {
        const drugs = [item.drug, ...substitutes.filter((d) => d.id !== item.drugId && d.substitutionGroupId === item.drug.substitutionGroupId)];
        const options = await Promise.all(
          drugs.map(async (d): Promise<StockOption> => {
            const base = { hptCode: d.hptCode, drugId: d.id, substitute: d.id !== item.drugId };
            const answer = await ask(d.hptCode);
            if ('message' in answer) return { ...base, status: 'UNKNOWN', available: null, usable: null, nearestExpiry: null, message: answer.message };
            if (answer.batches.some((b) => b.batchNumber === UNTRACKED_BATCH)) return { ...base, status: 'UNTRACKED', available: null, usable: null, nearestExpiry: null };
            const available = answer.batches.reduce((s, b) => s + b.quantityAvailable, 0);
            // The same rule dispensing uses, so the screen never promises stock that would then be refused.
            const { allocations, allocated: usable } = allocateFefo(answer.batches, available, { minDaysToExpiry: item.durationDays });
            return {
              ...base,
              status: usable <= 0 ? 'OUT' : usable < needed ? 'LOW' : 'OK',
              available,
              usable,
              nearestExpiry: allocations[0]?.expiryDate.toISOString().slice(0, 10) ?? null,
            };
          }),
        );
        return { prescriptionItemId: item.id, needed, options };
      }),
    );
    return { storeId: order.storeId, checkedAt: new Date().toISOString(), items };
  }

  /** Where what is left to dispense stands with billing in CliniTrack, as it is now. Nothing is recorded. */
  async billingForOrder(id: string, actor: Actor) {
    const order = await this.get(id);
    assertFacilityAllowed(actor, { query: { facilityId: order.facilityId } });
    const open = this.itemsForOrder(order).filter((i) => num(i.quantity)! - this.dispensedInOrder(order.lines, i.id) > 0);
    return this.billing.check(order, open);
  }

  /**
   * Dispenses (fully or partly). The bill is checked in CliniTrack first. For each line: pick batches FEFO from SupplyTrack,
   * reserve them, then in one transaction record the lines and queue the stock
   * deduction (SupplyTrack) and the billable items (CliniTrack) on the outbox.
   */
  async dispense(id: string, dto: DispenseDto, actor: Actor, idempotencyKey: string = randomUUID()) {
    const order = await this.get(id);
    if (order.status !== 'VERIFIED' && order.status !== 'PARTIALLY_DISPENSED') {
      throw new ConflictException(`Order must be verified before dispensing (status ${order.status}).`);
    }
    const items = this.itemsForOrder(order);
    const rx = order.prescription;
    for (const req of dto.lines) if (!items.some((i) => i.id === req.prescriptionItemId)) throw new BadRequestException(`Item ${req.prescriptionItemId} is not part of this order.`);
    // Before any stock is taken. What was checked is kept with the order and goes to CliniTrack with the dispense.
    const billing = await this.billing.assertCleared(order, items.filter((i) => dto.lines.some((l) => l.prescriptionItemId === i.id)), dto.billingReason);

    type Planned = {
      item: Item;
      drug: Drug;
      req: DispenseDto['lines'][number];
      reservationId: string;
      allocations: ReturnType<typeof allocateFefo>['allocations'];
      unitPrice: number;
      currency: string;
    };
    const planned: Planned[] = [];
    try {
      for (const [idx, req] of dto.lines.entries()) {
        const item = items.find((i) => i.id === req.prescriptionItemId)!;
        const remaining = num(item.quantity)! - this.dispensedInOrder(order.lines, item.id);
        if (req.quantity > remaining) throw new BadRequestException(`Only ${remaining} left to dispense for ${item.drug.genericName}.`);
        // The customer has paid for all of it, and CliniTrack would credit the rest.
        const wholeOnly = rx.channel === 'OTC';
        if (wholeOnly && req.quantity < remaining) throw new BadRequestException(`${item.drug.genericName} was sold over the counter and is paid for: hand over all ${remaining}, or cancel the sale.`);
        if (wholeOnly && req.substituteHptCode) throw new BadRequestException('The customer paid for this medicine: cancel the sale and sell the other one instead.');
        const drug = await this.resolveDrug(item, req);
        if (drug.controlledSchedule !== 'NONE') {
          if (!req.witnessedBy) throw new BadRequestException(`${drug.genericName} is a controlled drug and needs a witness.`);
          if (req.witnessedBy === actor.id) throw new BadRequestException('The witness must be a different person from the dispenser.');
        }
        const batches = await this.availableBatches(order.storeId, drug.hptCode, planned.map((p) => p.reservationId));
        const fefo = allocateFefo(batches, req.quantity, { minDaysToExpiry: item.durationDays });
        if (fefo.allocated === 0) throw new ConflictException(`${drug.genericName} (${drug.hptCode}) is out of stock in store ${order.storeId}.`);
        if (wholeOnly && fefo.allocated < req.quantity) throw new ConflictException(`Only ${fefo.allocated} of ${drug.genericName} can be dispensed now, and ${req.quantity} were sold. Add stock first, or cancel the sale.`);
        const reservation = await this.supply.reserve({
          storeId: order.storeId,
          hptCode: drug.hptCode,
          allocations: fefo.allocations,
          reference: `dispense-order:${order.id}`,
          idempotencyKey: `${idempotencyKey}:${idx}`,
          witnessedBy: drug.controlledSchedule !== 'NONE' ? req.witnessedBy : undefined,
        });
        const price = await this.formulary.currentPrice(this.prisma, drug.id, dto.priceListCode ?? 'DEFAULT');
        planned.push({
          item,
          drug,
          req,
          reservationId: reservation.reservationId,
          allocations: fefo.allocations,
          unitPrice: num(price?.unitPrice) ?? 0,
          currency: price?.currency ?? 'KES',
        });
      }
    } catch (e) {
      await this.releaseAll(planned.map((p) => p.reservationId), idempotencyKey);
      throw e;
    }

    const dispensedAt = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        const created: { id: string; p: Planned; batchNumber: string; expiryDate: Date; quantity: number }[] = [];
        for (const p of planned) {
          for (const a of p.allocations) {
            const line = await tx.dispenseLine.create({
              data: {
                dispenseOrderId: order.id,
                prescriptionItemId: p.item.id,
                drugId: p.drug.id,
                substitutedFromDrugId: p.drug.id !== p.item.drugId ? p.item.drugId : null,
                substitutionNote: p.drug.id !== p.item.drugId ? p.req.substitutionNote : null,
                atcCode: p.drug.atcCode,
                hptCode: p.drug.hptCode,
                quantity: a.quantity,
                batchNumber: a.batchNumber,
                expiryDate: a.expiryDate,
                supplyReservationId: p.reservationId,
                unitPrice: p.unitPrice,
                currency: p.currency,
                labelText: p.req.labelText ?? defaultLabel(p.item, p.drug),
                counsellingNotes: p.req.counsellingNotes,
                dispensedBy: actor.id,
                dispensedAt,
              },
            });
            if (p.drug.controlledSchedule !== 'NONE') {
              await tx.controlledDrugRegisterEntry.create({
                data: {
                  dispenseLineId: line.id,
                  drugId: p.drug.id,
                  patientId: rx.patientId,
                  quantity: a.quantity,
                  dispensedBy: actor.id,
                  witnessedBy: p.req.witnessedBy!,
                },
              });
            }
            created.push({ id: line.id, p, batchNumber: a.batchNumber, expiryDate: a.expiryDate, quantity: a.quantity });
          }
          await tx.prescriptionItem.update({
            where: { id: p.item.id },
            data: { quantityDispensed: { increment: p.allocations.reduce((s, a) => s + a.quantity, 0) } },
          });
          await this.outbox.enqueue(tx, 'SUPPLYTRACK', 'stock.commit', `stock.commit:${p.reservationId}`, {
            reservationId: p.reservationId,
            reference: `dispense-order:${order.id}`,
          });
        }

        // Billable items to CliniTrack (initial fills and refills alike).
        const eventId = randomUUID();
        const billingCheck = await this.billing.record(tx, order.id, billing, dto.billingReason, actor);
        await this.outbox.enqueue(tx, 'CLINITRACK', 'dispense.completed', `dispense.completed:${eventId}`, {
          dispenseEventId: eventId,
          dispenseOrderId: order.id,
          prescriptionId: rx.id,
          prescriptionExternalId: rx.externalId,
          patientId: rx.patientId,
          encounterId: rx.encounterId,
          facilityId: rx.facilityId,
          storeId: order.storeId,
          fillType: order.kind,
          fillSequence: order.fillSequence,
          priceListCode: dto.priceListCode ?? 'DEFAULT',
          dispensedAt: dispensedAt.toISOString(),
          dispensedBy: actor.id,
          ...(billingCheck ? { billingCheck } : {}),
          lines: created.map((c) => ({
            dispenseLineId: c.id,
            hptCode: c.p.drug.hptCode,
            atcCode: c.p.drug.atcCode,
            genericName: c.p.drug.genericName,
            strength: c.p.drug.strength,
            unitOfIssue: c.p.drug.unitOfIssue,
            quantity: c.quantity,
            batchNumber: c.batchNumber,
            expiryDate: c.expiryDate.toISOString().slice(0, 10),
            unitPrice: c.p.unitPrice,
            currency: c.p.currency,
            substitutedFromHptCode: c.p.drug.id !== c.p.item.drugId ? c.p.item.hptCode : null,
          })),
        });

        // Order status and refill schedules.
        const progress = items.map((i) => {
          const before = this.dispensedInOrder(order.lines, i.id);
          const now = planned.filter((p) => p.item.id === i.id).reduce((s, p) => s + p.allocations.reduce((t, a) => t + a.quantity, 0), 0);
          return { item: i, ordered: num(i.quantity)!, before, dispensed: before + now };
        });
        const status = statusAfterDispense(progress);
        this.transition(order.status, status);
        await tx.dispenseOrder.update({ where: { id: order.id }, data: { status } });
        for (const pr of progress) {
          // The fill counts once the item's quantity for this fill is fully supplied.
          if (pr.before < pr.ordered && pr.dispensed >= pr.ordered) {
            await this.refills.onFillDispensed(tx, pr.item, order.kind === 'REFILL', dispensedAt);
          }
        }
        await this.completePrescriptionIfDone(tx, rx.id);
        await this.audit.log(tx, actor, 'dispense.dispense', 'DispenseOrder', order.id, undefined, {
          lines: created.map((c) => ({ id: c.id, hpt: c.p.drug.hptCode, qty: c.quantity, batch: c.batchNumber })),
          status,
          billing: billing.outcome,
          ...(billingCheck?.reason ? { billingReason: billingCheck.reason } : {}),
        });
      });
    } catch (e) {
      await this.releaseAll(planned.map((p) => p.reservationId), idempotencyKey);
      throw e;
    }
    return this.get(order.id);
  }

  /** Medicine comes back on one line: restock via SupplyTrack and reverse the bill in CliniTrack. */
  async returnLine(lineId: string, dto: ReturnDto, actor: Actor) {
    const [line] = await this.returnLines([{ dispenseLineId: lineId, quantity: dto.quantity }], dto.reason, dto.witnessedBy, actor);
    return this.get(line.dispenseOrderId);
  }

  /** Several medicines come back together, from a ward or the patient. All are recorded, or none. */
  async returnMany(dto: ReturnsDto, actor: Actor) {
    const ward = dto.ward?.trim();
    if (dto.source === 'WARD' && !ward) throw new BadRequestException('Say which ward the medicines came back from.');
    const reason = dto.source === 'WARD' ? `Ward return (${ward}): ${dto.reason.trim()}` : dto.reason.trim();
    const lines = await this.returnLines(dto.lines, reason, dto.witnessedBy, actor);
    return { returned: lines.length, dispenseOrderIds: [...new Set(lines.map((l) => l.dispenseOrderId))] };
  }

  /** Dispensed lines with something left to return. Matches only a full file number, patient id or prescription number, like the search box. */
  async returnable(q: string, facilityId?: string) {
    const term = q.trim();
    const exact = [...new Set([term, term.toUpperCase()])];
    const patientIds = await this.patients.idsFor(term);
    const lines = await this.prisma.dispenseLine.findMany({
      where: {
        quantityReturned: { lt: this.prisma.dispenseLine.fields.quantity },
        dispenseOrder: { facilityId, prescription: { OR: [{ externalId: { in: exact } }, { patientId: { in: patientIds } }] } },
      },
      include: { drug: true, dispenseOrder: { include: { prescription: { select: { externalId: true, patientId: true } } } } },
      orderBy: [{ dispensedAt: 'desc' }, { id: 'asc' }],
      take: 200,
    });
    return lines.map((l) => ({
      dispenseLineId: l.id,
      dispenseOrderId: l.dispenseOrderId,
      patientId: l.dispenseOrder.prescription.patientId,
      prescriptionExternalId: l.dispenseOrder.prescription.externalId,
      storeId: l.dispenseOrder.storeId,
      genericName: l.drug.genericName,
      strength: l.drug.strength,
      unitOfIssue: l.drug.unitOfIssue,
      hptCode: l.hptCode,
      batchNumber: l.batchNumber,
      expiryDate: l.expiryDate.toISOString().slice(0, 10),
      dispensedAt: l.dispensedAt.toISOString(),
      quantity: num(l.quantity)!,
      quantityReturned: num(l.quantityReturned)!,
      returnable: num(l.quantity)! - num(l.quantityReturned)!,
      controlled: l.drug.controlledSchedule !== 'NONE',
      /** False when the batch was SupplyTrack's own pick: the stock must be put back there by hand. */
      restocks: l.batchNumber !== UNTRACKED_BATCH,
    }));
  }

  private async returnLines(wanted: { dispenseLineId: string; quantity: number }[], reason: string, witnessedBy: string | undefined, actor: Actor) {
    if (new Set(wanted.map((w) => w.dispenseLineId)).size !== wanted.length) throw new BadRequestException('A dispensed line is listed twice in this return.');
    const found = await this.prisma.dispenseLine.findMany({
      where: { id: { in: wanted.map((w) => w.dispenseLineId) } },
      include: { dispenseOrder: true, drug: true },
    });
    const witness = witnessedBy?.trim();
    const returns = wanted.map(({ dispenseLineId, quantity }) => {
      const line = found.find((l) => l.id === dispenseLineId);
      if (!line) throw new NotFoundException(`Dispense line ${dispenseLineId} not found.`);
      assertFacilityAllowed(actor, { query: { facilityId: line.dispenseOrder.facilityId } });
      const returnable = num(line.quantity)! - num(line.quantityReturned)!;
      if (quantity > returnable) throw new BadRequestException(`Only ${returnable} can be returned on this line (${line.drug.genericName}, batch ${line.batchNumber}).`);
      // Controlled drugs come back to stock with a second person, as they went out.
      if (line.drug.controlledSchedule !== 'NONE') {
        if (!witness) throw new BadRequestException(`${line.drug.genericName} is a controlled drug: a witness must confirm the return.`);
        if (witness === actor.id) throw new BadRequestException('The witness must be a different person from the one recording the return.');
      }
      return { line, quantity };
    });
    await this.prisma.$transaction(async (tx) => {
      for (const r of returns) await this.recordReturn(tx, r.line, r.quantity, reason, witness, actor);
      for (const id of new Set(returns.map((r) => r.line.dispenseOrderId))) {
        const order = await tx.dispenseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } });
        // A part-filled order still owes the rest of the fill: returning what was handed over must not close it.
        if (order.status !== 'DISPENSED' || !order.lines.every((l) => num(l.quantityReturned)! >= num(l.quantity)!)) continue;
        this.transition(order.status, 'RETURNED');
        await tx.dispenseOrder.update({ where: { id }, data: { status: 'RETURNED' } });
      }
    });
    return returns.map((r) => r.line);
  }

  private async recordReturn(tx: Tx, line: ReturnableLine, quantity: number, reason: string, witness: string | undefined, actor: Actor) {
    // Only if nobody returned part of the line since it was read, so the same units never come back twice.
    const claimed = await tx.dispenseLine.updateMany({
      where: { id: line.id, quantityReturned: line.quantityReturned },
      data: { quantityReturned: { increment: quantity } },
    });
    if (!claimed.count) throw new ConflictException(`${line.drug.genericName}, batch ${line.batchNumber}, was returned by someone else just now. Reload and check what is left.`);
    await tx.prescriptionItem.update({ where: { id: line.prescriptionItemId }, data: { quantityDispensed: { decrement: quantity } } });
    const returnId = randomUUID();
    await this.outbox.enqueue(tx, 'SUPPLYTRACK', 'stock.return', `stock.return:${returnId}`, {
      storeId: line.dispenseOrder.storeId,
      hptCode: line.hptCode,
      batchNumber: line.batchNumber,
      quantity,
      reason,
      reference: `dispense-line:${line.id}`,
      ...(line.drug.controlledSchedule !== 'NONE' ? { witnessedBy: witness } : {}),
    });
    await this.outbox.enqueue(tx, 'CLINITRACK', 'dispense.returned', `dispense.returned:${returnId}`, {
      returnId,
      dispenseLineId: line.id,
      dispenseOrderId: line.dispenseOrderId,
      billingRef: line.billingRef,
      hptCode: line.hptCode,
      atcCode: line.atcCode,
      quantity,
      unitPrice: num(line.unitPrice),
      currency: line.currency,
      reason,
    });
    await this.audit.log(tx, actor, 'dispense.return', 'DispenseLine', line.id, undefined, { quantity, reason, witnessedBy: witness });
  }

  async cancel(id: string, reason: string, actor: Actor) {
    const order = await this.get(id);
    this.transition(order.status, 'CANCELLED');
    const rx = order.prescription;
    // What is left undispensed in this fill, so the prescriber hears why.
    const outstanding = this.itemsForOrder(order)
      .map((i) => ({ i, left: num(i.quantity)! - this.dispensedInOrder(order.lines, i.id) }))
      .filter((x) => x.left > 0);
    const cancelledAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.dispenseOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } });
      await this.audit.log(tx, actor, 'dispense.cancel', 'DispenseOrder', id, undefined, { reason });
      if (outstanding.length) {
        await this.outbox.enqueue(tx, 'CLINITRACK', 'dispense.cancelled', `dispense.cancelled:${id}`, {
          dispenseOrderId: id,
          prescriptionId: rx.id,
          prescriptionExternalId: rx.externalId,
          fillType: order.kind,
          fillSequence: order.fillSequence,
          reason,
          cancelledAt: cancelledAt.toISOString(),
          cancelledBy: actor.id,
          items: outstanding.map(({ i, left }) => ({
            prescriptionItemId: i.id,
            externalRef: i.externalRef ?? null,
            hptCode: i.hptCode,
            atcCode: i.atcCode,
            quantityOutstanding: left,
          })),
        });
      }
    });
    return this.get(id);
  }

  /** "Ready for collection" SMS to the patient. */
  async notifyReady(id: string) {
    const order = await this.get(id);
    return this.notifications.queue({
      patientId: order.prescription.patientId,
      facilityId: order.facilityId,
      purpose: 'READY_FOR_COLLECTION',
      dispenseOrderId: order.id,
      dedupeKey: `READY_FOR_COLLECTION:${order.id}`,
      vars: {},
    });
  }

  /** CliniTrack reports billing outcomes for dispensed lines. */
  async updateBilling(dto: BillingStatusDto) {
    let updated = 0;
    for (const l of dto.lines) {
      const r = await this.prisma.dispenseLine.updateMany({
        where: { id: l.dispenseLineId },
        data: { billingRef: l.billingRef, billingStatus: l.status },
      });
      updated += r.count;
    }
    return { updated };
  }

  controlledRegister(filter: { drugId?: string; from?: Date; to?: Date }) {
    return this.prisma.controlledDrugRegisterEntry.findMany({
      where: { drugId: filter.drugId, recordedAt: { gte: filter.from, lte: filter.to } },
      include: { drug: true, dispenseLine: { select: { batchNumber: true, dispenseOrderId: true } } },
      orderBy: { recordedAt: 'desc' },
      take: 500,
    });
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /**
   * What the store can dispense from now: SupplyTrack's batches, without any
   * under recall, and without what PharmTrack dispensed but SupplyTrack has not
   * been told about yet (`reservations`: also taken earlier in this request).
   */
  async availableBatches(storeId: string, hptCode: string, reservations: string[] = []): Promise<StockBatch[]> {
    // Read first: a deduction that lands in between is then counted twice for a moment, never missed.
    const waiting = await this.prisma.outboxEvent.findMany({ where: { destination: 'SUPPLYTRACK', type: 'stock.commit', status: 'PENDING' }, select: { payload: true } });
    const taken = new Map<string, number>();
    for (const id of [...waiting.map((w) => (w.payload as { reservationId: string }).reservationId), ...reservations]) {
      const u = this.supply.unreportedStock(id);
      if (u?.storeId !== storeId || u.hptCode !== hptCode) continue;
      for (const b of u.batches) taken.set(b.batchNumber, (taken.get(b.batchNumber) ?? 0) + b.quantity);
    }
    const [recalled, batches] = await Promise.all([this.integrations.recalledBatches(hptCode), this.supply.getBatches(storeId, hptCode)]);
    return batches
      .filter((b) => !recalled.has(b.batchNumber))
      .map((b) => ({ ...b, quantityAvailable: Math.max(0, b.quantityAvailable - (taken.get(b.batchNumber) ?? 0)) }));
  }

  /** INITIAL orders cover every item; REFILL orders cover only the refill's item. */
  private itemsForOrder(order: Awaited<ReturnType<DispensingService['get']>>): Item[] {
    // Lines CliniTrack cancelled on their own are not filled.
    const all = order.prescription.items.filter((i) => !i.cancelledAt);
    if (order.kind === 'REFILL') return all.filter((i) => i.id === order.refillSchedule?.prescriptionItemId);
    return all;
  }

  private dispensedInOrder(lines: { prescriptionItemId: string; quantity: Prisma.Decimal; quantityReturned: Prisma.Decimal }[], itemId: string) {
    return lines.filter((l) => l.prescriptionItemId === itemId).reduce((s, l) => s + num(l.quantity)! - num(l.quantityReturned)!, 0);
  }

  private async resolveDrug(item: Item, req: DispenseDto['lines'][number]): Promise<Drug> {
    if (!req.substituteHptCode || normaliseHpt(req.substituteHptCode) === item.hptCode) return item.drug;
    if (!req.substitutionNote) throw new BadRequestException('A substitution needs a note.');
    const sub = await this.prisma.drug.findUnique({ where: { hptCode: normaliseHpt(req.substituteHptCode) } });
    if (!sub) throw new BadRequestException(`Unknown HPT code ${req.substituteHptCode}.`);
    if (!item.drug.substitutionGroupId || sub.substitutionGroupId !== item.drug.substitutionGroupId) {
      throw new BadRequestException(`${sub.genericName} is not an approved substitute for ${item.drug.genericName}.`);
    }
    if (sub.formularyStatus === 'DISCONTINUED') throw new BadRequestException(`${sub.genericName} is discontinued.`);
    return sub;
  }

  private async completePrescriptionIfDone(tx: Prisma.TransactionClient, prescriptionId: string) {
    const rx = await tx.prescription.findUniqueOrThrow({
      where: { id: prescriptionId },
      include: { dispenseOrders: true, items: { include: { refillSchedule: true } } },
    });
    const initialDone = rx.dispenseOrders.some((o) => o.kind === 'INITIAL' && o.status === 'DISPENSED');
    const refillsOpen = rx.items.some((i) => i.refillSchedule && ['UPCOMING', 'DUE', 'OVERDUE'].includes(i.refillSchedule.status));
    const ordersOpen = rx.dispenseOrders.some((o) => ['PENDING', 'IN_VERIFICATION', 'VERIFIED', 'PARTIALLY_DISPENSED'].includes(o.status));
    if (rx.status === 'SIGNED' && initialDone && !refillsOpen && !ordersOpen) {
      await tx.prescription.update({ where: { id: rx.id }, data: { status: 'COMPLETED' } });
    }
  }

  private async releaseAll(reservationIds: string[], key: string) {
    for (const r of reservationIds) {
      try {
        await this.supply.release(r, `release:${key}:${r}`);
      } catch (e) {
        // SupplyTrack reservations also expire on their own (see contract).
        this.logger.error(`Could not release reservation ${r}: ${(e as Error).message}`);
      }
    }
  }

  private transition(from: DispenseStatus, to: DispenseStatus) {
    try {
      assertTransition(from, to);
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new ConflictException(e.message);
      throw e;
    }
  }
}

function defaultLabel(item: PrescriptionItem, drug: Drug): string {
  return [
    `${drug.genericName} ${drug.strength} ${drug.dosageForm.toLowerCase()}`,
    `${num(item.dose)} ${item.doseUnit} ${item.route.toLowerCase()} ${item.frequency} for ${item.durationDays} days`,
    item.instructions ?? '',
  ]
    .filter(Boolean)
    .join('. ');
}
