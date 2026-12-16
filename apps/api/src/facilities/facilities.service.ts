import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { HmisConnector, Prisma } from '@prisma/client';
import { Actor } from '../common/auth';
import { AuditService } from '../common/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { fhirConfigFromEnv } from '../domain/fhir';
import { CreateFacilityDto, CreatePharmacyDto, UpdateFacilityDto, UpdatePharmacyDto } from './facilities.dto';
import { setRegisteredFacilities } from './registry';

const REFRESH_MS = 60_000;

/**
 * Facilities, their HMIS connector and their pharmacies. Set up by a system
 * administrator (Administration > Facilities); each person's sign-in is tied
 * to one facility and one pharmacy from here.
 */
@Injectable()
export class FacilitiesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Facilities');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    await this.importFromSettings().catch((e) => this.log.warn(`Facilities not imported from settings: ${(e as Error).message}`));
    await this.refresh().catch((e) => this.log.warn(`Facilities not loaded: ${(e as Error).message}`));
    this.timer = setInterval(() => void this.refresh().catch(() => undefined), REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * While no facility is set up, creates them from the older settings so
   * nothing changes on upgrade: CLINITRACK_FACILITIES (HMIS code → facility),
   * CLINITRACK_STORES (its pharmacy) and FHIR_FACILITIES (MFL code and name).
   */
  async importFromSettings(env: NodeJS.ProcessEnv = process.env) {
    if ((await this.prisma.facility.count()) > 0) return;
    const parse = (raw?: string) => {
      try {
        const v = raw?.trim() ? JSON.parse(raw) : {};
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };
    const codes = parse(env.CLINITRACK_FACILITIES);
    const stores = parse(env.CLINITRACK_STORES);
    let fhir: ReturnType<typeof fhirConfigFromEnv>['facilities'] = {};
    try {
      fhir = fhirConfigFromEnv(env).facilities;
    } catch {
      /* reported by the start-up check */
    }
    const connector: HmisConnector = env.CLINITRACK_PROTOCOL === 'synergyone' ? 'CLINITRACK_SYNERGYONE' : 'CLINITRACK_PHARMTRACK_V1';
    const ids = new Set<string>([...Object.values(codes).filter((v): v is string => typeof v === 'string' && !!v), ...Object.keys(fhir)]);
    for (const id of ids) {
      const code = Object.entries(codes).find(([, v]) => v === id)?.[0] ?? null;
      const s = stores[id] ?? stores['*'];
      const storeIds = [...new Set(typeof s === 'string' ? [s] : s && typeof s === 'object' ? Object.values(s as Record<string, unknown>).filter((v): v is string => typeof v === 'string') : [])].filter(Boolean);
      await this.prisma.facility.create({
        data: {
          id,
          name: fhir[id]?.name ?? id,
          mflCode: fhir[id]?.mfl ?? null,
          hmisConnector: code ? connector : 'NONE',
          hmisFacilityCode: code,
          pharmacies: { create: storeIds.map((sid, i) => ({ id: sid, name: sid, isDefault: i === 0 })) },
        },
      });
      this.log.log(`Set up facility ${id} from the settings${code ? ` (CliniTrack code ${code})` : ''}.`);
    }
  }

  /** Reloads the in-memory copy the synchronous lookups read. */
  async refresh() {
    const rows = await this.prisma.facility.findMany({ include: { pharmacies: true } });
    setRegisteredFacilities(
      rows.map((f) => ({
        id: f.id,
        name: f.name,
        mflCode: f.mflCode,
        hmisConnector: f.hmisConnector,
        hmisFacilityCode: f.hmisFacilityCode,
        active: f.active,
        defaultPharmacyId: (f.pharmacies.find((p) => p.active && p.isDefault) ?? f.pharmacies.find((p) => p.active))?.id ?? null,
      })),
    );
  }

  list() {
    return this.prisma.facility.findMany({
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      include: { pharmacies: { orderBy: [{ active: 'desc' }, { isDefault: 'desc' }, { name: 'asc' }] } },
    });
  }

  async get(id: string) {
    const f = await this.prisma.facility.findUnique({ where: { id }, include: { pharmacies: { orderBy: [{ active: 'desc' }, { name: 'asc' }] } } });
    if (!f) throw new NotFoundException(`No facility ${id}.`);
    return f;
  }

  async create(actor: Actor, dto: CreateFacilityDto) {
    this.checkConnector(dto.hmisConnector, dto.hmisFacilityCode);
    const f = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const f = await tx.facility.create({
          data: { id: dto.id, name: dto.name.trim(), mflCode: dto.mflCode || null, hmisConnector: dto.hmisConnector, hmisFacilityCode: dto.hmisFacilityCode || null, active: dto.active ?? true },
        });
        await this.audit.log(tx, actor, 'facility.create', 'Facility', f.id, undefined, f);
        return f;
      }),
    );
    await this.refresh();
    return this.get(f.id);
  }

  async update(actor: Actor, id: string, dto: UpdateFacilityDto) {
    const before = await this.get(id);
    const data: Prisma.FacilityUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.mflCode !== undefined) data.mflCode = dto.mflCode || null;
    if (dto.hmisConnector !== undefined) data.hmisConnector = dto.hmisConnector;
    if (dto.hmisFacilityCode !== undefined) data.hmisFacilityCode = dto.hmisFacilityCode || null;
    if (dto.active !== undefined) data.active = dto.active;
    this.checkConnector(
      (data.hmisConnector as HmisConnector | undefined) ?? before.hmisConnector,
      data.hmisFacilityCode !== undefined ? (data.hmisFacilityCode as string | null) : before.hmisFacilityCode,
    );
    await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const { pharmacies: _p, ...was } = before;
        const f = await tx.facility.update({ where: { id }, data });
        await this.audit.log(tx, actor, 'facility.update', 'Facility', id, was, f);
      }),
    );
    await this.refresh();
    return this.get(id);
  }

  async addPharmacy(actor: Actor, facilityId: string, dto: CreatePharmacyDto) {
    const facility = await this.get(facilityId);
    const first = !facility.pharmacies.some((p) => p.active);
    await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const isDefault = dto.isDefault ?? first;
        if (isDefault) await tx.pharmacy.updateMany({ where: { facilityId }, data: { isDefault: false } });
        const p = await tx.pharmacy.create({ data: { id: dto.id, facilityId, name: dto.name.trim(), isDefault } });
        await this.audit.log(tx, actor, 'pharmacy.create', 'Pharmacy', p.id, undefined, p);
      }),
    );
    await this.refresh();
    return this.get(facilityId);
  }

  async updatePharmacy(actor: Actor, facilityId: string, pharmacyId: string, dto: UpdatePharmacyDto) {
    const before = await this.prisma.pharmacy.findFirst({ where: { id: pharmacyId, facilityId } });
    if (!before) throw new NotFoundException(`No pharmacy ${pharmacyId} at facility ${facilityId}.`);
    await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) await tx.pharmacy.updateMany({ where: { facilityId, id: { not: pharmacyId } }, data: { isDefault: false } });
      const p = await tx.pharmacy.update({
        where: { id: pharmacyId },
        data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}), ...(dto.active !== undefined ? { active: dto.active } : {}) },
      });
      await this.audit.log(tx, actor, 'pharmacy.update', 'Pharmacy', pharmacyId, before, p);
    });
    await this.refresh();
    return this.get(facilityId);
  }

  /** The facility and pharmacy names for a sign-in, when they are set up here. */
  async names(facilityId?: string, pharmacyId?: string | null) {
    const [f, p] = await Promise.all([
      facilityId ? this.prisma.facility.findUnique({ where: { id: facilityId }, select: { name: true } }) : null,
      pharmacyId ? this.prisma.pharmacy.findUnique({ where: { id: pharmacyId }, select: { name: true } }) : null,
    ]);
    return { facilityName: f?.name ?? null, pharmacyName: p?.name ?? null };
  }

  private checkConnector(connector: HmisConnector, code: string | null | undefined) {
    if (connector !== 'NONE' && !code) throw new BadRequestException('A CliniTrack connector needs the facility\'s code in CliniTrack (for example DEMO).');
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const field = String((e.meta?.target as string[] | undefined)?.[0] ?? 'id');
        throw new ConflictException(field === 'hmisFacilityCode' ? 'Another facility already has that HMIS code.' : 'That id is already in use.');
      }
      throw e;
    }
  }
}
