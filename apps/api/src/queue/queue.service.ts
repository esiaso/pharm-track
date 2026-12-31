import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { MareziQueueServing, MareziQueueSettings } from '@prisma/client';
import { AuditService } from '../common/audit.service';
import type { Actor } from '../common/auth';
import { PatientLabel, PatientsService } from '../patients/patients.service';
import { PrismaService } from '../prisma/prisma.service';
import { MareziRelayClient, RelayError, type RelayCalled } from './marezi-relay.client';
import type { ChooseCounterDto, HoldDto, QueueSettingsDto, SendOnDto } from './queue.dto';

export interface Counter {
  counterId: number;
  name: string;
}
export interface SendOnPoint {
  code: string;
  name: string;
}

/** Fills that are still to be worked: what a called patient is at the pharmacy for. */
const OPEN = ['PENDING', 'IN_VERIFICATION', 'VERIFIED', 'PARTIALLY_DISPENSED'] as const;

type OrderRef = { orderId: string; externalId: string; patientId: string; patient: PatientLabel | null; status: string; kind: string; fillSequence: number; storeId: string };

/**
 * The Marezi eQMS panel on the dispensing screen. Staff pick the counter they are at, then call, recall,
 * complete, park and send on Marezi tokens. Every call goes through CliniTrack's relay, which audits it as
 * PharmTrack and keeps the patient's CliniTrack ticket in step; PharmTrack audits it as the member of staff.
 * The relay does not say which token a counter is serving, so PharmTrack keeps that (MareziQueueServing).
 */
@Injectable()
export class QueueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly relay: MareziRelayClient,
    private readonly patients: PatientsService,
    private readonly audit: AuditService,
  ) {}

  // ── Settings ───────────────────────────────────────────────────────────────

  async getSettings(facilityId: string) {
    const s = await this.prisma.mareziQueueSettings.findUnique({ where: { facilityId } });
    return s ? view(s) : null;
  }

  async setSettings(facilityId: string, dto: QueueSettingsDto, actor: Actor) {
    const ids = dto.counters.map((c) => c.counterId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Each Marezi counter can be listed once.');
    const codes = dto.sendOnPoints.map((p) => p.code.toUpperCase());
    if (new Set(codes).size !== codes.length) throw new BadRequestException('Each service point can be listed once.');
    if (dto.enabled && dto.counters.length === 0) throw new BadRequestException('List at least one Marezi counter before switching the panel on.');
    const data = {
      enabled: dto.enabled,
      clinitrackCode: dto.clinitrackCode.trim(),
      counters: dto.counters.map((c) => ({ counterId: c.counterId, name: c.name.trim() })),
      sendOnPoints: dto.sendOnPoints.map((p) => ({ code: p.code.trim().toUpperCase(), name: p.name.trim() })),
      pollSeconds: dto.pollSeconds ?? 8,
      updatedBy: actor.id,
    };
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.mareziQueueSettings.findUnique({ where: { facilityId } });
      const after = await tx.mareziQueueSettings.upsert({ where: { facilityId }, create: { facilityId, ...data }, update: data });
      await this.audit.log(tx, actor, 'queue-settings.update', 'MareziQueueSettings', facilityId, before, after);
      return view(after);
    });
  }

  // ── The panel ──────────────────────────────────────────────────────────────

  /** What the panel shows: on or off, the counter chosen, the token served there, and Marezi's queue. */
  async panel(actor: Actor) {
    const facilityId = facilityOf(actor);
    const s = await this.prisma.mareziQueueSettings.findUnique({ where: { facilityId } });
    if (!s?.enabled) return { on: false as const };
    const settings = view(s);
    const seat = await this.prisma.mareziQueueSeat.findUnique({ where: { facilityId_userId: { facilityId, userId: actor.id } } });
    const counter = seat ? counterOf(settings.counters, seat.counterId) : null;
    const base = { on: true as const, pollSeconds: settings.pollSeconds, counters: settings.counters, sendOnPoints: settings.sendOnPoints, counter };
    if (!counter) return { ...base, servicePoint: null, serving: null, waiting: [], held: [], error: null };

    const servingRow = await this.prisma.mareziQueueServing.findUnique({ where: { facilityId_counterId: { facilityId, counterId: counter.counterId } } });
    let error: string | null = null;
    let q: Awaited<ReturnType<MareziRelayClient['queue']>> | null = null;
    try {
      q = await this.relay.queue(s.clinitrackCode, counter.counterId);
    } catch (e) {
      error = (e as Error).message;
    }
    const waiting = q?.waiting ?? [];
    const held = q?.held ?? [];
    const byToken = await this.ordersByToken(facilityId, [...waiting.map((w) => w.tokenId), ...held.map((h) => h.tokenId)]);
    return {
      ...base,
      // Counters CliniTrack maps to the pharmacy that are not named here yet are offered under their number.
      counters: [...settings.counters, ...(q?.counters ?? []).filter((id) => !settings.counters.some((c) => c.counterId === id)).map((id) => counterOf([], id))],
      servicePoint: q?.servicePoint ?? null,
      serving: servingRow ? await this.servingView(facilityId, servingRow) : null,
      waiting: waiting.map((w) => ({ ...w, orders: w.tokenId ? (byToken.get(w.tokenId) ?? []) : [] })),
      held: held.map((h) => ({ ...h, orders: byToken.get(h.tokenId) ?? [] })),
      error,
    };
  }

  async chooseCounter(actor: Actor, dto: ChooseCounterDto) {
    const facilityId = facilityOf(actor);
    const s = await this.enabled(facilityId);
    const counters = view(s).counters;
    if (!counters.some((c) => c.counterId === dto.counterId)) throw new BadRequestException(`Counter ${dto.counterId} is not one of the pharmacy's Marezi counters. An administrator lists them under Settings.`);
    const seat = await this.prisma.mareziQueueSeat.findUnique({ where: { facilityId_userId: { facilityId, userId: actor.id } } });
    if (seat && seat.counterId !== dto.counterId) {
      const serving = await this.prisma.mareziQueueServing.findUnique({ where: { facilityId_counterId: { facilityId, counterId: seat.counterId } } });
      if (serving && serving.calledBy === actor.id) throw new ConflictException(`Finish token ${serving.tokenNumber ?? serving.tokenId} before you change counter.`);
    }
    await this.prisma.mareziQueueSeat.upsert({
      where: { facilityId_userId: { facilityId, userId: actor.id } },
      create: { facilityId, userId: actor.id, counterId: dto.counterId },
      update: { counterId: dto.counterId },
    });
    return { counter: counterOf(counters, dto.counterId) };
  }

  /** Calls the next token in Marezi's queue to the user's counter. */
  callNext(actor: Actor) {
    return this.call(actor, null);
  }

  /** Calls a token out of turn, or back from On hold. */
  callToken(actor: Actor, tokenId: number) {
    return this.call(actor, tokenId);
  }

  private async call(actor: Actor, tokenId: number | null) {
    const at = await this.seat(actor);
    const busy = await this.servingAt(at);
    if (busy) throw new ConflictException(`Counter ${at.counter.name} is serving ${busy.tokenNumber ?? `token ${busy.tokenId}`}. Complete, park or send it on first.`);
    const called = await this.relayed(() => (tokenId ? this.relay.callToken(at.code, at.counter.counterId, tokenId) : this.relay.callNext(at.code, at.counter.counterId)));
    const row = await this.prisma.mareziQueueServing.upsert({
      where: { facilityId_counterId: { facilityId: at.facilityId, counterId: at.counter.counterId } },
      create: { facilityId: at.facilityId, counterId: at.counter.counterId, ...servingData(called), calledBy: actor.id },
      update: { ...servingData(called), calledBy: actor.id, calledAt: new Date() },
    });
    await this.audit.log(this.prisma, actor, tokenId ? 'queue.call-token' : 'queue.call-next', 'MareziToken', String(called.tokenId), undefined, { counter: at.counter, ...servingData(called) });
    return { serving: await this.servingView(at.facilityId, row), message: called.message };
  }

  async callAgain(actor: Actor) {
    const at = await this.seat(actor);
    const s = await this.mustServe(at);
    await this.relayed(() => this.relay.callAgain(at.code, at.counter.counterId));
    await this.audit.log(this.prisma, actor, 'queue.call-again', 'MareziToken', String(s.tokenId), undefined, { counter: at.counter });
    return { reannounced: true };
  }

  async complete(actor: Actor) {
    const at = await this.seat(actor);
    const s = await this.mustServe(at);
    await this.relayed(() => this.relay.complete(at.code, at.counter.counterId, s.tokenId));
    await this.finish(actor, at, s, 'queue.complete', {});
    return { completed: s.tokenNumber ?? s.tokenId };
  }

  async hold(actor: Actor, kind: 'standby' | 'no-show', dto: HoldDto) {
    const at = await this.seat(actor);
    const s = await this.mustServe(at);
    const remarks = dto.remarks?.trim() || undefined;
    await this.relayed(() => this.relay.hold(at.code, kind, at.counter.counterId, s.tokenId, remarks));
    await this.finish(actor, at, s, `queue.${kind}`, { remarks });
    return { held: s.tokenNumber ?? s.tokenId, state: kind === 'standby' ? 'standby' : 'noshow' };
  }

  async sendOn(actor: Actor, dto: SendOnDto) {
    const at = await this.seat(actor);
    const s = await this.mustServe(at);
    const code = dto.servicePointCode.toUpperCase();
    const r = await this.relayed(() => this.relay.transfer(at.code, { counterId: at.counter.counterId, tokenId: s.tokenId, servicePointCode: code, ...(dto.remarks?.trim() ? { remarks: dto.remarks.trim() } : {}) }));
    await this.finish(actor, at, s, 'queue.send-on', { to: r.sentTo, marezi: r.marezi });
    return r;
  }

  /**
   * Forgets the token served at the user's counter without telling Marezi, for when it was already finished
   * elsewhere (closing the visit at CliniTrack completes it, for example) and Marezi refuses to finish it again.
   */
  async release(actor: Actor) {
    const at = await this.seat(actor);
    const s = await this.mustServe(at);
    await this.finish(actor, at, s, 'queue.release', {});
    return { released: s.tokenNumber ?? s.tokenId };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async enabled(facilityId: string) {
    const s = await this.prisma.mareziQueueSettings.findUnique({ where: { facilityId } });
    if (!s?.enabled) throw new BadRequestException('The Marezi queue panel is off at this facility.');
    return s;
  }

  private async seat(actor: Actor) {
    const facilityId = facilityOf(actor);
    const s = await this.enabled(facilityId);
    const seat = await this.prisma.mareziQueueSeat.findUnique({ where: { facilityId_userId: { facilityId, userId: actor.id } } });
    const counter = seat ? view(s).counters.find((c) => c.counterId === seat.counterId) : undefined;
    if (!counter) throw new BadRequestException('Choose the counter you are at first.');
    return { facilityId, code: s.clinitrackCode, counter };
  }

  private servingAt(at: { facilityId: string; counter: Counter }) {
    return this.prisma.mareziQueueServing.findUnique({ where: { facilityId_counterId: { facilityId: at.facilityId, counterId: at.counter.counterId } } });
  }

  private async mustServe(at: { facilityId: string; counter: Counter }) {
    const s = await this.servingAt(at);
    if (!s) throw new NotFoundException(`No token is being served at ${at.counter.name}.`);
    return s;
  }

  private async finish(actor: Actor, at: { facilityId: string; counter: Counter }, s: MareziQueueServing, action: string, after: Record<string, unknown>) {
    await this.prisma.$transaction(async (tx) => {
      await tx.mareziQueueServing.deleteMany({ where: { facilityId: at.facilityId, counterId: at.counter.counterId, tokenId: s.tokenId } });
      await this.audit.log(tx, actor, action, 'MareziToken', String(s.tokenId), { counter: at.counter, tokenNumber: s.tokenNumber, ticket: s.ticket, encounterId: s.encounterId }, after);
    });
  }

  /** Runs a relay call; CliniTrack's refusals (4xx) come back as 400s with its words, an outage as 503. */
  private async relayed<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof RelayError) {
        if (e.status && e.status < 500) throw new BadRequestException(e.message);
        throw new ServiceUnavailableException(`Marezi could not be reached through CliniTrack: ${e.message}`);
      }
      throw e;
    }
  }

  /** The served token with the patient's open fills here: by the visit CliniTrack named, else by the token. */
  private async servingView(facilityId: string, s: MareziQueueServing) {
    const rx = await this.prisma.prescription.findMany({
      where: { facilityId, status: { not: 'CANCELLED' }, OR: [...(s.encounterId ? [{ encounterId: s.encounterId }] : []), { queueTokenId: s.tokenId }] },
      select: { externalId: true, patientId: true, dispenseOrders: { where: { status: { in: [...OPEN] } }, select: { id: true, status: true, kind: true, fillSequence: true, storeId: true } } },
      orderBy: { signedAt: 'asc' },
    });
    const orders: OrderRef[] = (await this.patients.attach(rx)).flatMap((p) => p.dispenseOrders.map((o) => ({ orderId: o.id, externalId: p.externalId, patientId: p.patientId, patient: p.patient, status: o.status, kind: o.kind, fillSequence: o.fillSequence, storeId: o.storeId })));
    return {
      tokenId: s.tokenId,
      tokenNumber: s.tokenNumber,
      fileNumber: s.fileNumber,
      ticket: s.ticket,
      encounterId: s.encounterId,
      since: s.calledAt.toISOString(),
      calledBy: s.calledBy,
      patientId: rx[0]?.patientId ?? null,
      orders,
    };
  }

  /** Open fills for prescriptions that came with a Marezi token, so the waiting list says who is here for what. */
  private async ordersByToken(facilityId: string, tokenIds: Array<number | null>) {
    const ids = [...new Set(tokenIds.filter((t): t is number => typeof t === 'number'))];
    const out = new Map<number, OrderRef[]>();
    if (ids.length === 0) return out;
    const rx = await this.prisma.prescription.findMany({
      where: { facilityId, status: { not: 'CANCELLED' }, queueTokenId: { in: ids } },
      select: { queueTokenId: true, externalId: true, patientId: true, dispenseOrders: { where: { status: { in: [...OPEN] } }, select: { id: true, status: true, kind: true, fillSequence: true, storeId: true } } },
    });
    for (const p of await this.patients.attach(rx)) {
      const list = out.get(p.queueTokenId!) ?? [];
      list.push(...p.dispenseOrders.map((o) => ({ orderId: o.id, externalId: p.externalId, patientId: p.patientId, patient: p.patient, status: o.status, kind: o.kind, fillSequence: o.fillSequence, storeId: o.storeId })));
      out.set(p.queueTokenId!, list);
    }
    return out;
  }
}

function facilityOf(actor: Actor): string {
  if (!actor.facilityId) throw new BadRequestException('Choose a facility first.');
  return actor.facilityId;
}

function counterOf(counters: Counter[], counterId: number): Counter {
  return counters.find((c) => c.counterId === counterId) ?? { counterId, name: `Counter ${counterId}` };
}

function view(s: MareziQueueSettings) {
  return {
    facilityId: s.facilityId,
    enabled: s.enabled,
    clinitrackCode: s.clinitrackCode,
    counters: (Array.isArray(s.counters) ? s.counters : []) as unknown as Counter[],
    sendOnPoints: (Array.isArray(s.sendOnPoints) ? s.sendOnPoints : []) as unknown as SendOnPoint[],
    pollSeconds: s.pollSeconds,
    updatedBy: s.updatedBy,
    updatedAt: s.updatedAt,
  };
}

function servingData(c: RelayCalled) {
  return {
    tokenId: c.tokenId,
    tokenNumber: c.tokenNumber ?? null,
    fileNumber: c.fileNumber ?? null,
    ticket: c.ticket ?? null,
    encounterId: c.encounterId ?? null,
    orderItemIds: Array.isArray(c.orderItemIds) ? c.orderItemIds : [],
  };
}
