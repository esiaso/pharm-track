import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import type { Drug } from '@prisma/client';
import { BillingService } from '../billing/billing.service';
import { Actor, assertFacilityAllowed } from '../common/auth';
import { allocateFefo } from '../domain/dispensing';
import { DispensingService } from '../dispensing/dispensing.service';
import { ClinitrackClient } from '../integrations/clinitrack.client';
import { missing, type Sale } from '../integrations/clinitrack/billing-calls';
import { ageMonths, parseFrequency } from '../integrations/clinitrack/fhir-messages';
import { facilityCodeFor } from '../integrations/clinitrack/settings';
import { IntegrationError } from '../integrations/http';
import { UNTRACKED_BATCH } from '../integrations/supplytrack-hmis.client';
import { PatientsService } from '../patients/patients.service';
import { PrescriptionsService } from '../prescriptions/prescriptions.service';
import { num, PrismaService } from '../prisma/prisma.service';
import { SafetyService } from '../safety/safety.service';
import { SalesQuery, SellDto } from './otc.dto';

const OLD_CLINITRACK = 'CliniTrack needs its pharmacy billing update before medicines can be sold over the counter here. Ask the administrator to update it.';

/** Medicines sold over the counter: billed in CliniTrack, paid at its cashier, then verified and dispensed like a prescription. */
@Injectable()
export class OtcService {
  private readonly log = new Logger(OtcService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clinitrack: ClinitrackClient,
    private readonly billing: BillingService,
    private readonly dispensing: DispensingService,
    private readonly prescriptions: PrescriptionsService,
    private readonly patients: PatientsService,
    private readonly safety: SafetyService,
  ) {}

  async customers(facilityId: string, q: string, actor: Actor) {
    assertFacilityAllowed(actor, { query: { facilityId } });
    const found = await this.ask(() => this.clinitrack.customers(facilityCodeFor(facilityId), q.trim()));
    return found.map(({ id, ...c }) => ({ patientId: id, ...c }));
  }

  async sell(dto: SellDto, actor: Actor) {
    assertFacilityAllowed(actor, { query: { facilityId: dto.facilityId } });
    if (!!dto.patientId === !!dto.newCustomer) throw new BadRequestException('Choose a customer on file, or enter a new one.');
    const c = dto.newCustomer;
    if (c && !c.dateOfBirth && c.ageYears === undefined) throw new BadRequestException('Enter the age or the date of birth.');
    const before = await this.prisma.prescription.findUnique({ where: { saleId: dto.saleId }, select: { id: true } });
    if (before) return this.one(before.id);

    const lines = await this.lines(dto);
    // Before anything is billed: what the pharmacist could not verify afterwards is not sold.
    const age = c ? (c.dateOfBirth ? ageMonths(c.dateOfBirth, new Date()) : c.ageYears! * 12) : undefined;
    const context = { ...(age === undefined ? {} : { ageMonths: age }), ...(dto.pregnant ? { pregnant: true } : {}), ...(dto.lactating ? { lactating: true } : {}) };
    const alerts = await this.safety.evaluate(
      dto.patientId ?? `new:${dto.saleId}`,
      context,
      lines.map((l) => ({ ref: l.ref, drug: l.drug, dose: l.item.dose, doseUnit: l.item.doseUnit, frequencyPerDay: l.frequency.perDay, route: l.drug.route })),
      dto.facilityId,
    );
    const stops = alerts.filter((a) => a.severity === 'HARD_STOP');
    if (stops.length) throw new UnprocessableEntityException({ statusCode: 422, error: 'SAFETY_CHECK_FAILED', message: `Not sold: ${stops.map((a) => a.message).join(' ')}`, blocking: stops });
    await this.assertStock(dto.storeId, lines);

    const codes = await this.prisma.externalDrugCode.findMany({ where: { system: 'CLINITRACK', hptCode: { in: lines.map((l) => l.drug.hptCode) } } });
    const sale = await this.ask(() =>
      this.clinitrack.sell({
        saleId: dto.saleId,
        facilityCode: facilityCodeFor(dto.facilityId),
        soldBy: (actor.staff?.name ?? actor.id).slice(0, 200),
        ...(c ? { newPatient: { ...c, phone: c.phone?.trim() || undefined } } : { patientId: dto.patientId }),
        items: lines.map((l) => ({
          ref: l.ref,
          codes: codes.filter((x) => x.hptCode === l.drug.hptCode).map((x) => x.code).slice(0, 20),
          hptCode: l.drug.hptCode,
          name: nameOf(l.drug),
          quantity: l.item.quantity,
          dose: `${l.item.dose} ${l.item.doseUnit}`,
          frequency: l.frequency.code,
          route: l.drug.route.toLowerCase().slice(0, 30),
          durationDays: l.item.durationDays,
          ...(l.item.instructions?.trim() ? { instructions: l.item.instructions.trim() } : {}),
        })),
      }),
    );
    return this.one(await this.keep(dto, sale, lines, context, actor));
  }

  /** The sale as a prescription here, on CliniTrack's ids, so dispensing, returns and cancelling work as for any other. */
  private async keep(dto: SellDto, sale: Sale, lines: SaleLine[], context: Record<string, unknown>, actor: Actor) {
    const items = sale.items.map((s) => {
      const l = lines.find((x) => x.ref === s.ref);
      if (!l) throw new BadGatewayException('CliniTrack billed this sale with other medicines. Cancel it there and start a new sale.');
      return {
        ref: s.id,
        hptCode: l.drug.hptCode,
        atcCode: l.drug.atcCode,
        dose: l.item.dose,
        doseUnit: l.item.doseUnit,
        frequency: l.frequency.code,
        frequencyPerDay: l.frequency.perDay,
        route: l.drug.route,
        durationDays: l.item.durationDays,
        quantity: s.quantity,
        ...(l.item.instructions?.trim() ? { instructions: l.item.instructions.trim() } : {}),
      };
    });
    const age = ageMonths(sale.patient.dateOfBirth, new Date());
    await this.patients.remember({ id: sale.patient.id, name: sale.patient.name, fileNumber: sale.patient.fileNumber, asOf: new Date(sale.order.orderedAt) });
    const { prescription } = await this.prescriptions.receiveSigned(
      {
        externalId: sale.order.id,
        patientId: sale.patient.id,
        encounterId: sale.visit.id,
        prescriberId: actor.id,
        facilityId: dto.facilityId,
        storeId: dto.storeId,
        signedAt: sale.order.orderedAt,
        context: { ...context, ...(age === undefined ? {} : { ageMonths: age }) },
        items,
      },
      actor,
      { safety: 'record', sale: { saleId: dto.saleId, orderNumber: sale.order.number, cashierTicket: sale.cashierTicket } },
    );
    return prescription.id;
  }

  private async lines(dto: SellDto): Promise<SaleLine[]> {
    const wanted = dto.items.map((i) => i.hptCode.trim().toUpperCase());
    if (new Set(wanted).size !== wanted.length) throw new BadRequestException('Each medicine can be on the sale only once.');
    const drugs = await this.prisma.drug.findMany({ where: { hptCode: { in: wanted } }, include: { facilityEntries: { where: { facilityId: dto.facilityId } } } });
    return dto.items.map((item, i) => {
      const drug = drugs.find((d) => d.hptCode === wanted[i]);
      if (!drug) throw new BadRequestException(`Unknown HPT code ${item.hptCode}.`);
      const status = drug.facilityEntries[0]?.status ?? drug.formularyStatus;
      if (!drug.overTheCounter || drug.controlledSchedule !== 'NONE' || drug.formularyStatus !== 'ACTIVE' || status !== 'ACTIVE') {
        throw new BadRequestException(`${nameOf(drug)} cannot be sold over the counter: it needs a prescription.`);
      }
      const frequency = parseFrequency(item.frequency);
      if (!frequency) throw new BadRequestException(`${nameOf(drug)}: "${item.frequency}" is not a frequency PharmTrack knows, such as OD, BD, TDS or Q8H.`);
      return { ref: String(i + 1), item, drug, frequency };
    });
  }

  /** The customer pays before the medicine is handed over, so it has to be there. */
  private async assertStock(storeId: string, lines: SaleLine[]) {
    await Promise.all(
      lines.map(async (l) => {
        const batches = await this.dispensing.availableBatches(storeId, l.drug.hptCode).catch((e: unknown) => {
          if (!(e instanceof IntegrationError)) throw e;
          this.log.warn(`Stock of ${l.drug.hptCode} in ${storeId} not read: ${e.message}`);
          throw new BadGatewayException(`SupplyTrack could not say whether ${nameOf(l.drug)} is in stock, so nothing was billed. Try again in a moment.`);
        });
        if (batches.some((b) => b.batchNumber === UNTRACKED_BATCH)) return;
        const { allocated } = allocateFefo(batches, l.item.quantity, { minDaysToExpiry: l.item.durationDays });
        if (allocated < l.item.quantity) throw new ConflictException(`${nameOf(l.drug)}: ${allocated > 0 ? `only ${allocated} can be dispensed now` : 'out of stock'}. Nothing was billed.`);
      }),
    );
  }

  /** CliniTrack's refusals, in its words, with what the screen needs to go on. */
  private async ask<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      if (missing(e)) throw new BadGatewayException(OLD_CLINITRACK);
      const said = [e.body?.message].flat().filter(Boolean).join(' ');
      if (e.status && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) {
        const duplicates = Array.isArray(e.body?.duplicates) ? e.body.duplicates : undefined;
        throw new HttpException(
          {
            statusCode: e.status === 409 ? 409 : 422,
            ...(duplicates ? { code: 'POSSIBLE_DUPLICATE', duplicates } : {}),
            // A new customer whose sale was refused is on file now: the next try names them.
            ...(typeof e.body?.patientId === 'string' ? { patientId: e.body.patientId } : {}),
            message: duplicates ? 'CliniTrack already has a customer like this one.' : said || 'CliniTrack refused the sale.',
          },
          e.status === 409 ? 409 : 422,
        );
      }
      this.log.warn(`CliniTrack: ${e.message}`);
      throw new BadGatewayException('CliniTrack did not answer. Try again: the sale will not be billed twice.');
    }
  }

  private async one(prescriptionId: string) {
    return (await this.view({ id: prescriptionId }))[0]!;
  }

  /** A day's sales at a pharmacy, newest first, each with its billing in CliniTrack now. */
  async list(q: SalesQuery, actor: Actor) {
    const day = q.date ?? new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const from = new Date(`${day}T00:00:00+03:00`);
    const sales = await this.view({ storeId: q.storeId, signedAt: { gte: from, lt: new Date(from.getTime() + 86_400_000) } });
    for (const facilityId of new Set(sales.map((s) => s.facilityId))) assertFacilityAllowed(actor, { query: { facilityId } });
    return { date: day, sales };
  }

  private async view(where: { id: string } | { storeId: string; signedAt: { gte: Date; lt: Date } }) {
    const rows = await this.prisma.prescription.findMany({
      where: { channel: 'OTC', ...where },
      include: { items: { include: { drug: true } }, dispenseOrders: { select: { id: true, status: true } } },
      orderBy: { signedAt: 'desc' },
      take: 100,
    });
    const named = await this.patients.attach(rows);
    const open = (r: (typeof rows)[number]) => r.status !== 'CANCELLED' && ['PENDING', 'IN_VERIFICATION', 'VERIFIED', 'PARTIALLY_DISPENSED'].includes(r.dispenseOrders[0]?.status ?? '');
    const bills = await this.billing.many(rows.filter(open).flatMap((r) => r.items.filter((i) => i.externalRef && !i.cancelledAt && num(i.quantityDispensed) === 0).map((i) => i.externalRef!)));
    return named.map((r) => {
      const lines = open(r) && bills ? r.items.flatMap((i) => bills.get(i.externalRef ?? '') ?? []) : [];
      return {
        saleId: r.saleId,
        prescriptionId: r.id,
        dispenseOrderId: r.dispenseOrders[0]?.id ?? null,
        status: r.dispenseOrders[0]?.status ?? r.status,
        facilityId: r.facilityId,
        storeId: r.storeId,
        orderNumber: r.orderNumber,
        cashierTicket: r.cashierTicket,
        soldBy: r.prescriberId,
        soldAt: r.signedAt,
        patientId: r.patientId,
        patient: r.patient,
        items: r.items.map((i) => ({ id: i.id, name: nameOf(i.drug), quantity: num(i.quantity)!, unitOfIssue: i.drug.unitOfIssue })),
        /** Null once it is dispensed or cancelled, or when CliniTrack could not say. */
        billing: lines.length
          ? {
              paid: lines.every((l) => l.clear),
              patientKes: lines.reduce((s, l) => s + l.patientKes, 0),
              dueKes: lines.reduce((s, l) => s + l.dueKes, 0),
              unpriced: lines.some((l) => l.state === 'UNPRICED'),
              receipts: [...new Map(lines.flatMap((l) => l.receipts).map((x) => [x.number ?? x.at, x])).values()],
            }
          : null,
      };
    });
  }
}

interface SaleLine {
  ref: string;
  item: SellDto['items'][number];
  drug: Drug;
  frequency: { code: string; perDay: number };
}
const nameOf = (d: Drug) => `${d.genericName} ${d.strength}`;
