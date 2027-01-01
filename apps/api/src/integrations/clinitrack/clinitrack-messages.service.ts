import { HttpException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Drug, Prisma } from '@prisma/client';
import { Actor, Role } from '../../common/auth';
import { normaliseHpt } from '../../domain/codes';
import { PrescriptionsService } from '../../prescriptions/prescriptions.service';
import { PatientsService } from '../../patients/patients.service';
import { SignedPrescriptionDto } from '../../prescriptions/prescriptions.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { AllergyIntakeService } from './allergy-intake.service';
import { IncomingAllergy, readAllergy } from './allergy-messages';
import {
  ageMonths,
  HPT_SYSTEMS,
  MessageRefused,
  OrderLine,
  PlacedOrder,
  readCancelledOrder,
  readEnvelope,
  readPlacedOrder,
  SynergyEnvelope,
} from './fhir-messages';
import { facilityFor, storeFor } from './settings';

export const CLINITRACK = 'CLINITRACK';
const ACTOR: Actor = { id: 'clinitrack', roles: [Role.SYSTEM] };

/** 422 with the reason, as CliniTrack's companions answer a message they refuse. */
export class Refused extends UnprocessableEntityException {
  constructor(reason: string) {
    super({ statusCode: 422, status: 'rejected', message: reason });
  }
}

/**
 * Messages CliniTrack sends PharmTrack on its SynergyOne companion protocol.
 * Each message is applied once: CliniTrack's message id is the key, so a
 * resend answers `duplicate` and changes nothing. A refused message is kept
 * with the reason; a corrected resend under the same id is applied.
 */
@Injectable()
export class ClinitrackMessagesService {
  private readonly log = new Logger('CliniTrack');

  constructor(
    private readonly prisma: PrismaService,
    private readonly prescriptions: PrescriptionsService,
    private readonly patients: PatientsService,
    private readonly allergies: AllergyIntakeService,
  ) {}

  async receive(body: unknown) {
    let env: SynergyEnvelope;
    try {
      env = readEnvelope(body);
    } catch (e) {
      throw new Refused((e as Error).message);
    }
    const where = { source_messageId: { source: CLINITRACK, messageId: env.messageId } };
    const seen = await this.prisma.inboundMessage.findUnique({ where });
    if (seen?.status === 'PROCESSED') return { status: 'duplicate', messageId: env.messageId, receivedAt: seen.createdAt };

    try {
      const summary = await this.apply(env);
      await this.record(env, 'PROCESSED', null, summary, !!seen);
      return { status: 'processed', messageId: env.messageId, ...summary };
    } catch (e) {
      const reason = refusalReason(e);
      if (reason === null) {
        // Our fault or a passing failure: CliniTrack retries with backoff.
        this.log.error(`${env.type} ${env.messageId}: ${(e as Error).message}`);
        throw e;
      }
      await this.record(env, 'REJECTED', reason, null, !!seen).catch((err) => this.log.error(err));
      throw new Refused(reason);
    }
  }

  private apply(env: SynergyEnvelope): Promise<Record<string, unknown>> {
    switch (env.type) {
      case 'order.placed':
        return this.placed(readPlacedOrder(env));
      case 'order.cancelled':
        return this.cancelled(env);
      case 'allergy.recorded':
        return this.allergy(env);
      default:
        throw new MessageRefused(`PharmTrack does not take CliniTrack message type "${env.type}".`);
    }
  }

  private async placed(order: PlacedOrder) {
    const facilityId = facilityFor(order.facilityCode);
    const drugs = await this.resolveDrugs(order.lines);
    const stores = new Set(order.lines.map((l) => storeFor(facilityId, l.category)));
    if (stores.has(null)) throw new MessageRefused(`No pharmacy store is set for facility ${facilityId}: add a pharmacy to it under Administration > Facilities, or list it in CLINITRACK_STORES.`);
    // One PharmTrack prescription per CliniTrack order; a mixed order (ward and take-home) fills from the take-home store.
    const storeId = storeFor(facilityId, order.lines.some((l) => l.category === 'discharge') ? 'discharge' : order.lines[0].category)!;

    const dto: SignedPrescriptionDto = {
      externalId: order.orderId,
      patientId: order.patient.id,
      encounterId: order.encounterId,
      prescriberId: order.prescriber.slice(0, 120),
      facilityId,
      storeId,
      signedAt: order.authoredOn,
      priority: order.priority,
      context: { ageMonths: ageMonths(order.patient.birthDate, new Date(order.authoredOn)) },
      items: order.lines.map((l) => this.item(l, drugs.get(l.ref)!)),
    };
    // Before the safety check, which reads them.
    const allergies = this.readable(order.allergies);
    const saved = await this.allergies.save(order.patient.id, allergies, ACTOR);
    const unread = order.allergies.length - allergies.length;
    const { prescription, duplicate } = await this.prescriptions.receiveSigned(dto, ACTOR, { safety: 'record' });
    await this.patients.remember({ ...order.patient, asOf: order.sentAt });
    const alerts = prescription.items.flatMap((i) => i.safetyAlerts).filter((a) => !a.overrideReason);
    return {
      summary: `${duplicate ? 'already queued' : 'queued for dispensing'}: ${order.lines.length} line(s)${alerts.length ? `, ${alerts.length} safety alert(s) for the pharmacist` : ''}${saved ? `, ${saved} allergy record(s) saved` : ''}${unread ? `, ${unread} allergy record(s) not readable` : ''}`,
      prescriptionId: prescription.id,
    };
  }

  /** An allergy added or changed in CliniTrack after the order. Orders not verified yet are checked against it then. */
  private async allergy(env: SynergyEnvelope) {
    const a = readAllergy(env.resource);
    const patientId = /^Patient\/(.+)$/.exec(String((env.resource.patient as { reference?: unknown } | undefined)?.reference ?? ''))?.[1];
    if (!patientId) throw new MessageRefused('The AllergyIntolerance names no patient.');
    const saved = await this.allergies.save(patientId, [a], ACTOR);
    return { summary: saved ? `allergy to ${a.text} saved` : `allergy to ${a.text}: already up to date` };
  }

  /** One bad allergy record does not hold up a patient's medicines; the reply says it was left out. */
  private readable(resources: Record<string, unknown>[]): IncomingAllergy[] {
    return resources.flatMap((r) => {
      try {
        return [readAllergy(r)];
      } catch (e) {
        this.log.warn(`Allergy left out of an order: ${(e as Error).message}`);
        return [];
      }
    });
  }

  /** The PharmTrack line for a CliniTrack MedicationRequest. Missing structure falls back to the drug master. */
  private item(l: OrderLine, drug: Drug): SignedPrescriptionDto['items'][number] {
    const perDay = l.frequency?.perDay ?? 1;
    const dose = l.dose ?? (drug.strengthValue && drug.strengthUnit ? { value: Number(drug.strengthValue), unit: drug.strengthUnit } : { value: 1, unit: drug.unitOfIssue });
    const guessed = [!l.dose && 'dose', !l.frequency && 'frequency', !l.durationDays && 'duration'].filter(Boolean);
    return {
      ref: l.ref,
      hptCode: drug.hptCode,
      atcCode: drug.atcCode,
      dose: dose.value,
      doseUnit: dose.unit,
      frequency: l.frequency?.code ?? 'AS DIRECTED',
      frequencyPerDay: perDay,
      route: (l.route ?? drug.route).toUpperCase(),
      durationDays: l.durationDays ?? Math.max(1, Math.ceil(l.quantity / perDay)),
      quantity: l.quantity,
      refills: l.refills,
      instructions:
        [l.instructions, guessed.length ? `CliniTrack sent no structured ${guessed.join(', ')}: check the directions.` : null].filter(Boolean).join(' ').slice(0, 1000) ||
        undefined,
    };
  }

  /**
   * The PharmTrack drug for each line: an HPT coding, else a mapped CliniTrack
   * item code (ExternalDrugCode), else a CliniTrack code that is itself an HPT code.
   */
  private async resolveDrugs(lines: OrderLine[]) {
    const out = new Map<string, Drug>();
    const missing: string[] = [];
    for (const l of lines) {
      const hpt = l.codings.find((c) => c.code && HPT_SYSTEMS.includes(c.system ?? ''))?.code;
      const codes = l.codings.map((c) => c.code!).filter(Boolean);
      let drug: Drug | null = hpt ? await this.prisma.drug.findUnique({ where: { hptCode: normaliseHpt(hpt) } }) : null;
      if (!drug) {
        const mapped = await this.prisma.externalDrugCode.findFirst({ where: { system: CLINITRACK, code: { in: codes } }, include: { drug: true } });
        drug = mapped?.drug ?? null;
      }
      drug ??= await this.prisma.drug.findFirst({ where: { hptCode: { in: codes.map(normaliseHpt) } } });
      if (drug) out.set(l.ref, drug);
      else missing.push(`${l.name} (${codes.join(', ')})`);
    }
    if (missing.length) {
      throw new MessageRefused(`No PharmTrack drug for CliniTrack item ${missing.join('; ')}. Map the code under Integrations → CliniTrack drug codes, then resend.`);
    }
    return out;
  }

  private async cancelled(env: SynergyEnvelope) {
    const { orderId, refs, reason } = readCancelledOrder(env);
    try {
      const r = await this.prescriptions.cancelItems(orderId, refs, reason, ACTOR);
      return {
        summary: `${r.cancelled.length} line(s) cancelled${r.alreadyDispensed.length ? `; ${r.alreadyDispensed.length} already dispensed, not cancelled` : ''}`,
        ...r,
      };
    } catch (e) {
      // An order PharmTrack never took (its order.placed was refused): nothing to cancel.
      if (e instanceof NotFoundException) return { summary: 'order not known to PharmTrack; nothing to cancel' };
      throw e;
    }
  }

  private async record(env: SynergyEnvelope, status: 'PROCESSED' | 'REJECTED', reason: string | null, response: Record<string, unknown> | null, again: boolean) {
    const data = {
      type: env.type,
      status,
      reason,
      payload: env as unknown as Prisma.InputJsonValue,
      response: (response ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    };
    await this.prisma.inboundMessage.upsert({
      where: { source_messageId: { source: CLINITRACK, messageId: env.messageId } },
      create: { source: CLINITRACK, messageId: env.messageId, ...data },
      update: { ...data, ...(again ? { attempts: { increment: 1 } } : {}) },
    });
  }

  /** Recent messages, refused first, for the Integrations screen. */
  list(status?: string) {
    return this.prisma.inboundMessage.findMany({
      where: { source: CLINITRACK, ...(status ? { status } : {}) },
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      take: 100,
      select: { id: true, messageId: true, type: true, status: true, reason: true, attempts: true, createdAt: true, updatedAt: true },
    });
  }

  listDrugCodes() {
    return this.prisma.externalDrugCode.findMany({ where: { system: CLINITRACK }, orderBy: { code: 'asc' }, include: { drug: { select: { genericName: true, strength: true, dosageForm: true } } } });
  }

  /** Adds or changes CliniTrack item code → HPT code mappings. Unknown HPT codes are refused as a whole. */
  async upsertDrugCodes(rows: { code: string; hptCode: string }[], actor: Actor) {
    const hpts = [...new Set(rows.map((r) => normaliseHpt(r.hptCode)))];
    const known = new Set((await this.prisma.drug.findMany({ where: { hptCode: { in: hpts } }, select: { hptCode: true } })).map((d) => d.hptCode));
    const unknown = hpts.filter((h) => !known.has(h));
    if (unknown.length) throw new UnprocessableEntityException(`Unknown HPT code(s): ${unknown.join(', ')}.`);
    await this.prisma.$transaction(
      rows.map((r) =>
        this.prisma.externalDrugCode.upsert({
          where: { system_code: { system: CLINITRACK, code: r.code.trim() } },
          create: { system: CLINITRACK, code: r.code.trim(), hptCode: normaliseHpt(r.hptCode), updatedBy: actor.id },
          update: { hptCode: normaliseHpt(r.hptCode), updatedBy: actor.id },
        }),
      ),
    );
    return { saved: rows.length };
  }
}

/** The reason to give CliniTrack for a message that will never apply as sent; null for a failure worth retrying. */
function refusalReason(e: unknown): string | null {
  if (e instanceof MessageRefused) return e.message;
  if (e instanceof HttpException && e.getStatus() >= 400 && e.getStatus() < 500) {
    const r = e.getResponse() as { message?: unknown } | string;
    const m = typeof r === 'string' ? r : r.message;
    return (Array.isArray(m) ? m.join('; ') : String(m ?? e.message)).slice(0, 1000);
  }
  return null;
}
