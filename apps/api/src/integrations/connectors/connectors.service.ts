import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IntegrationConnector, Prisma } from '@prisma/client';
import { AuditService } from '../../common/audit.service';
import { Actor } from '../../common/auth';
import { PrismaService } from '../../prisma/prisma.service';
import { SaveConnectorDto } from './connectors.dto';
import { CheckStep, overall, probe, ProbeSubjects } from './probe';
import { seal, SECRETS_KEY_HELP, secretsKey, unseal } from './seal';
import { Connection, currentConnection, originOf, PROTOCOLS, resolveConnection, SavedConnector, setSavedConnectors, System, SYSTEM_NAME, SYSTEMS } from './settings';

const REFRESH_MS = 10_000;

/**
 * The CliniTrack and SupplyTrack connections an administrator sets up in
 * PharmTrack instead of the server settings, which stay the fallback. Keys
 * are encrypted, never sent back, and appear in the audit log only as
 * "replaced" or "removed".
 */
@Injectable()
export class ConnectorsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Connectors');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    await this.refresh().catch((e) => this.log.warn(`Connectors not loaded: ${(e as Error).message}`));
    this.timer = setInterval(() => void this.refresh().catch(() => undefined), REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    setSavedConnectors({});
  }

  /** Reloads the in-memory copy every call reads (another process may have changed it). */
  async refresh() {
    const rows = await this.prisma.integrationConnector.findMany();
    setSavedConnectors(Object.fromEntries(rows.map((r) => [r.system, this.open(r)])));
  }

  private open(r: IntegrationConnector): SavedConnector {
    const base = { protocol: r.protocol, baseUrl: r.baseUrl, batches: r.batches };
    try {
      return {
        ...base,
        secret: r.secretSealed ? unseal(r.secretSealed, `${r.system}.secret`) : null,
        inboundSecret: r.inboundSecretSealed ? unseal(r.inboundSecretSealed, `${r.system}.inbound`) : null,
      };
    } catch {
      return { ...base, secret: null, inboundSecret: null, problem: 'the saved keys cannot be read, because CONNECTOR_SECRETS_KEY is missing or has changed. Put it back, or enter the keys again under Administration > Connectors.' };
    }
  }

  async list() {
    await this.refresh();
    const [rows, checks, traffic] = await Promise.all([
      this.prisma.integrationConnector.findMany(),
      this.prisma.connectorCheck.findMany(),
      Promise.all(SYSTEMS.map((s) => this.traffic(s))),
    ]);
    return {
      canSaveKeys: !!secretsKey(),
      saveKeysHelp: secretsKey() ? null : SECRETS_KEY_HELP,
      connectors: SYSTEMS.map((s, i) => {
        const c = currentConnection(s);
        const row = rows.find((r) => r.system === s);
        return {
          system: s,
          source: c.source,
          protocol: c.protocol,
          baseUrl: c.source ? c.baseUrl : '',
          batches: c.batches,
          // Where each key comes from; never the key.
          secret: row?.secretSealed ? 'saved' : c.secretFrom,
          inboundSecret: row?.inboundSecretSealed ? 'saved' : c.inboundFrom,
          problem: c.problem ?? null,
          updatedAt: row?.updatedAt ?? null,
          updatedBy: row?.updatedBy ?? null,
          lastCheck: checks.find((k) => k.system === s) ?? null,
          traffic: traffic[i],
        };
      }),
    };
  }

  private async traffic(system: System) {
    const [groups, delivered, failing, received] = await Promise.all([
      this.prisma.outboxEvent.groupBy({ by: ['status'], where: { destination: system }, _count: { _all: true } }),
      this.prisma.outboxEvent.aggregate({ where: { destination: system, status: 'DELIVERED' }, _max: { deliveredAt: true } }),
      this.prisma.outboxEvent.findFirst({
        where: { destination: system, status: { in: ['PENDING', 'DEAD'] }, lastError: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { type: true, lastError: true },
      }),
      system === 'CLINITRACK'
        ? this.prisma.inboundMessage.aggregate({ where: { source: 'CLINITRACK' }, _max: { updatedAt: true } }).then((r) => r._max.updatedAt)
        : Promise.all([
            this.prisma.batchRecall.aggregate({ _max: { receivedAt: true } }).then((r) => r._max.receivedAt),
            this.prisma.stockAlert.aggregate({ _max: { updatedAt: true } }).then((r) => r._max.updatedAt),
          ]).then((ds) => ds.filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null),
    ]);
    const count = (status: string) => groups.find((g) => g.status === status)?._count._all ?? 0;
    return {
      waiting: count('PENDING'),
      failed: count('DEAD'),
      lastSentAt: delivered._max.deliveredAt,
      lastReceivedAt: received,
      lastError: failing ? { type: failing.type, message: failing.lastError } : null,
    };
  }

  async save(actor: Actor, system: System, dto: SaveConnectorDto) {
    const before = await this.prisma.integrationConnector.findUnique({ where: { system } });
    const { next } = this.draft(system, dto, before);
    // Keys kept by this save are sealed as they are; an unreadable one was refused in draft().
    const sealed = (value: string | null, was: string | null | undefined, field: string, changed: boolean) => (value === null ? null : changed || !was ? seal(value, `${system}.${field}`) : was);
    if ((dto.secret || dto.inboundSecret) && !secretsKey()) throw new BadRequestException(SECRETS_KEY_HELP);
    const data = {
      protocol: next.protocol,
      baseUrl: next.baseUrl,
      batches: next.batches,
      secretSealed: sealed(next.secret, before?.secretSealed, 'secret', !!dto.secret),
      inboundSecretSealed: sealed(next.inboundSecret, before?.inboundSecretSealed, 'inbound', !!dto.inboundSecret),
      updatedBy: actor.id,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationConnector.upsert({ where: { system }, create: { system, ...data }, update: data });
      await tx.connectorCheck.deleteMany({ where: { system } }); // it was about the old settings
      const change = (set: string | undefined, was: string | null | undefined, now: string | null) => (set ? 'replaced' : was && !now ? 'removed' : undefined);
      await this.audit.log(tx, actor, 'connector.save', 'IntegrationConnector', system, before ? shown(before) : undefined, {
        ...shown(data),
        key: change(dto.secret, before?.secretSealed, data.secretSealed),
        inboundKey: change(dto.inboundSecret, before?.inboundSecretSealed, data.inboundSecretSealed),
      });
    });
    return this.list();
  }

  async reset(actor: Actor, system: System) {
    const before = await this.prisma.integrationConnector.findUnique({ where: { system } });
    if (before) {
      await this.prisma.$transaction(async (tx) => {
        await tx.integrationConnector.delete({ where: { system } });
        await tx.connectorCheck.deleteMany({ where: { system } });
        await this.audit.log(tx, actor, 'connector.reset', 'IntegrationConnector', system, shown(before));
      });
    }
    return this.list();
  }

  async test(actor: Actor, system: System) {
    await this.refresh();
    const c = currentConnection(system);
    if (!c.source) throw new BadRequestException(`${SYSTEM_NAME[system]} is not set up yet. Enter its address first.`);
    const steps: CheckStep[] = c.problem ? [{ name: 'Key', ok: false, detail: `${SYSTEM_NAME[system]}: ${c.problem}` }] : await this.probe(c);
    const data = { status: overall(steps), steps: steps as unknown as Prisma.InputJsonValue, checkedBy: actor.id, checkedAt: new Date() };
    return this.prisma.connectorCheck.upsert({ where: { system }, create: { system, ...data }, update: data });
  }

  async try(actor: Actor, system: System, dto: SaveConnectorDto) {
    const before = await this.prisma.integrationConnector.findUnique({ where: { system } });
    const { connection } = this.draft(system, dto, before);
    const steps = await this.probe(connection);
    await this.audit.log(this.prisma, actor, 'connector.try', 'IntegrationConnector', system, undefined, { baseUrl: connection.baseUrl, protocol: connection.protocol, status: overall(steps) });
    return { system, status: overall(steps), steps, checkedAt: new Date(), checkedBy: actor.id };
  }

  /** The connector the typed settings make, checked. */
  private draft(system: System, dto: SaveConnectorDto, row: IntegrationConnector | null): { next: SavedConnector; connection: Connection } {
    if (!PROTOCOLS[system].includes(dto.protocol)) throw new BadRequestException(`The connection type for ${SYSTEM_NAME[system]} is ${PROTOCOLS[system].join(' or ')}.`);
    const baseUrl = checkedUrl(dto.baseUrl);
    const was = row ? this.open(row) : null;
    const now = resolveConnection(system, was);
    if (was?.problem) {
      // The old keys are lost: each one that was set must be typed again or removed.
      if (row!.secretSealed && !dto.secret && !dto.clearSecret) throw new BadRequestException('The saved key cannot be read any more. Enter it again.');
      if (row!.inboundSecretSealed && !dto.inboundSecret && !dto.clearInboundSecret) throw new BadRequestException(`The saved token from ${SYSTEM_NAME[system]} cannot be read any more. Enter it again.`);
    }
    // A key is for one address (and, for SupplyTrack, one connection type). It never follows to another one by itself.
    const sameKeyUse = originOf(baseUrl) === originOf(now.baseUrl) && (system === 'CLINITRACK' || dto.protocol === now.protocol);
    const next: SavedConnector = {
      protocol: dto.protocol,
      baseUrl,
      secret: dto.secret || (dto.clearSecret || !sameKeyUse ? null : (was?.secret ?? null)),
      inboundSecret: dto.inboundSecret || (dto.clearInboundSecret ? null : (was?.inboundSecret ?? null)),
      batches: dto.protocol === 'hmis-api' ? (dto.batches ?? 'api') : null,
    };
    const connection = resolveConnection(system, next);
    if (!connection.secret && now.secret && !dto.clearSecret) {
      throw new BadRequestException(`Enter the key for ${SYSTEM_NAME[system]} again: the one in use is for ${now.baseUrl}${dto.protocol === now.protocol ? '' : ' and another connection type'}, and is not sent anywhere else.`);
    }
    if (dto.protocol === 'hmis-api' && !connection.secret) throw new BadRequestException("SupplyTrack's HMIS API needs an API key (SupplyTrack > API clients, with the hmis scope).");
    if (connection.inboundSecret && connection.inboundSecret.length < 16) throw new BadRequestException(`The token ${SYSTEM_NAME[system]} sends needs 16 or more characters.`);
    if (dto.protocol === 'synergyone' && !connection.inboundSecret) throw new BadRequestException('Enter the token CliniTrack sends with its prescriptions (PHARMTRACK_TOKEN in CliniTrack).');
    return { next, connection };
  }

  private async probe(c: Connection): Promise<CheckStep[]> {
    const subjects: ProbeSubjects = { facilityCodes: [], storeIds: [] };
    if (c.system === 'CLINITRACK') {
      const rows = await this.prisma.facility.findMany({ where: { active: true, hmisConnector: { not: 'NONE' }, hmisFacilityCode: { not: null } }, select: { hmisFacilityCode: true }, orderBy: { id: 'asc' } });
      subjects.facilityCodes = rows.map((f) => f.hmisFacilityCode!);
    } else {
      const [stores, drug] = await Promise.all([
        this.prisma.pharmacy.findMany({ where: { active: true, facility: { active: true } }, select: { id: true }, orderBy: { id: 'asc' } }),
        this.prisma.drug.findFirst({ select: { hptCode: true }, orderBy: { hptCode: 'asc' } }),
      ]);
      subjects.storeIds = stores.map((s) => s.id);
      subjects.hptCode = drug?.hptCode;
    }
    return probe(c, subjects);
  }
}

const shown = (r: { protocol: string; baseUrl: string; batches: string | null }) => ({ protocol: r.protocol, baseUrl: r.baseUrl, batches: r.batches });

/** The address as typed: http(s), nothing but host and path, no trailing slash. */
export function checkedUrl(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new BadRequestException('The address is not a web address, e.g. https://clinitrack.example.org/api/v1');
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) {
    throw new BadRequestException('The address must be a plain web address, e.g. https://clinitrack.example.org/api/v1');
  }
  if (/^169\.254\.|^\[fe80:/i.test(u.hostname)) throw new BadRequestException('That address cannot be used.');
  if (env.NODE_ENV === 'production' && /^(localhost|127\.|0\.0\.0\.0$|\[::1?\]$)/.test(u.hostname)) {
    throw new BadRequestException('In production the address must name the other system, not localhost.');
  }
  return u.href.replace(/\/+$/, '');
}
