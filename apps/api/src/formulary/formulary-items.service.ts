import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ClinitrackMedicine, FormularyItem, FormularyItemStatus, Prisma } from '@prisma/client';
import { AuditService } from '../common/audit.service';
import { Actor, Role } from '../common/auth';
import { jobsEnabled } from '../common/jobs';
import { normaliseAtc, normaliseHpt } from '../domain/codes';
import { compareStrength, draftDrug, DrugDraft, Medicine, MedicineIndex, SupplyItem } from '../domain/formulary-match';
import { connection, currentConnection, SYSTEM_NAME } from '../integrations/connectors/settings';
import { callJson, IntegrationError } from '../integrations/http';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDrugDto } from './formulary.dto';
import { FormularyItemsQuery, SetFormularyItemDto } from './formulary-items.dto';
import { FormularyService } from './formulary.service';

const PAGE = 500;
const SHOWN = 50;
const MAX_PAGES = 200;
/** A pull this old was cut off, e.g. by a restart. */
const STALE_MS = 15 * 60_000;
const LOCK = 7_426_101;
/** Hourly pulls, as the audit log names them. */
const JOB: Actor = { id: 'formulary-pull', roles: [Role.SYSTEM] };

const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

interface Outcome {
  clinitrackCode: string | null;
  matchedBy: string | null;
  hptCode: string | null;
  atcCode: string | null;
  status: FormularyItemStatus;
  note: string | null;
  drugId: string | null;
}

/**
 * The formulary as SupplyTrack's pharmaceutical items: each item's code is the
 * internal code, and its HPT and ATC codes are those CliniTrack keeps for the
 * medicine it is matched to. A matched item with both codes joins the drug
 * with that HPT code, which is added when PharmTrack does not have it. Nothing
 * already on a drug is changed by a pull, and no drug is discontinued by one.
 */
@Injectable()
export class FormularyItemsService {
  private readonly log = new Logger('Formulary');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly formulary: FormularyService,
  ) {}

  // ── Pulling ───────────────────────────────────────────────────────────────

  /** Starts a pull and returns at once; `done` settles when it has finished, whatever came of it. */
  async start(actor: Actor): Promise<{ id: string; done: Promise<void> }> {
    const blocked = this.notReady();
    if (blocked) throw new BadRequestException(blocked);
    const pull = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK})`;
      if (await tx.formularyPull.count({ where: this.running() })) throw new ConflictException('The items are being pulled already.');
      await tx.formularyPull.updateMany({ where: { status: 'RUNNING' }, data: { status: 'FAILED', error: 'It was cut off before it finished.', finishedAt: new Date() } });
      return tx.formularyPull.create({ data: { status: 'RUNNING', startedBy: actor.id } });
    });
    const done = this.run(actor)
      .then(async (counts) => {
        await this.prisma.formularyPull.update({ where: { id: pull.id }, data: { status: 'DONE', finishedAt: new Date(), counts } });
        if (actor !== JOB || counts.added || counts.drugsAdded) await this.audit.log(this.prisma, actor, 'formulary.pull', 'FormularyPull', pull.id, undefined, counts);
      })
      .catch(async (e: Error) => {
        this.log.warn(`Pull failed: ${e.message}`);
        await this.prisma.formularyPull.update({ where: { id: pull.id }, data: { status: 'FAILED', finishedAt: new Date(), error: e.message.slice(0, 1000) } });
      })
      .catch((e: Error) => this.log.error(e.message));
    return { id: pull.id, done };
  }

  /** Hourly, once somebody has pulled the items for the first time. */
  @Cron('20 * * * *')
  async onSchedule() {
    if (!jobsEnabled() || this.notReady() || !(await this.prisma.formularyPull.count({ where: { status: 'DONE' } }))) return;
    await this.prisma.formularyPull.deleteMany({ where: { startedAt: { lt: new Date(Date.now() - 30 * 86_400_000) }, startedBy: JOB.id } });
    await (await this.start(JOB)).done;
  }

  private running(): Prisma.FormularyPullWhereInput {
    return { status: 'RUNNING', startedAt: { gt: new Date(Date.now() - STALE_MS) } };
  }

  /** What is still to be set up before the items can be pulled. */
  private notReady(): string | null {
    for (const [system, protocol] of [['SUPPLYTRACK', 'hmis-api'], ['CLINITRACK', 'synergyone']] as const) {
      const c = currentConnection(system);
      if (c.problem) return `${SYSTEM_NAME[system]}: ${c.problem}`;
      if (!c.source) return `${SYSTEM_NAME[system]} is not connected yet: set it up under Administration > Connectors.`;
      if (c.protocol !== protocol) return `${SYSTEM_NAME[system]} is connected with PharmTrack's own contract, which has no list of items. Choose ${system === 'SUPPLYTRACK' ? 'the HMIS API' : 'SynergyOne messages'} under Administration > Connectors.`;
    }
    return null;
  }

  private async run(actor: Actor) {
    // Both lists are read in full before anything is written.
    const [supply, medicines] = await Promise.all([this.supplyItems(), this.medicines()]);
    await this.saveMedicines(medicines);
    const before = new Map((await this.prisma.formularyItem.findMany()).map((r) => [r.internalCode, r]));
    const added = supply.filter((i) => !before.has(i.internalCode));
    await this.prisma.formularyItem.createMany({ data: added, skipDuplicates: true });
    for (const i of supply) {
      const was = before.get(i.internalCode);
      if (was && (!was.listed || differs(was, i))) await this.prisma.formularyItem.update({ where: { internalCode: i.internalCode }, data: { ...i, listed: true } });
    }
    const gone = await this.prisma.formularyItem.updateMany({ where: { listed: true, internalCode: { notIn: supply.map((i) => i.internalCode) } }, data: { listed: false } });
    const drugsAdded = await this.settle(await this.prisma.formularyItem.findMany({ orderBy: { internalCode: 'asc' } }), new MedicineIndex(medicines), actor);
    return { items: supply.length, medicines: medicines.length, added: added.length, gone: gone.count, drugsAdded };
  }

  private async supplyItems(): Promise<SupplyItem[]> {
    const c = connection('SUPPLYTRACK');
    const out = new Map<string, SupplyItem>();
    let total = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await this.read<{ items: Record<string, unknown>[]; total: number }>('SUPPLYTRACK', () =>
        callJson(c.baseUrl, 'GET', `/integration/hmis/items?page=${page}&pageSize=${PAGE}`, { headers: { 'x-api-key': c.secret ?? '' }, timeoutMs: 30_000 }),
      );
      if (!Array.isArray(r?.items) || typeof r.total !== 'number') throw new IntegrationError('SupplyTrack answered, but not with a list of items.');
      total = r.total;
      for (const i of r.items) {
        const internalCode = str(i.itemCode, 100);
        if (!internalCode) continue;
        const g = (i.generic ?? {}) as Record<string, unknown>;
        out.set(internalCode, {
          internalCode,
          name: str(i.name) ?? internalCode,
          brandName: str(i.brandName),
          manufacturer: str(i.manufacturer),
          genericName: str(g.innName),
          strength: str(g.strength),
          dosageForm: str(g.dosageForm),
          route: str(g.route),
          unit: str(i.unit),
          packSize: str(i.packSize),
          controlled: i.isControlled === true,
          schedule: str(g.controlledSchedule),
          supplyHptCode: str(i.hptCode),
          supplyAtcCode: str(g.atcCode),
          active: i.isActive !== false,
        });
      }
      if (r.items.length < PAGE) break;
    }
    if (!out.size) throw new IntegrationError('SupplyTrack listed no pharmaceutical items, so nothing was changed.');
    // Items added or renumbered between two pages would look like items taken off.
    if (out.size < total) throw new IntegrationError(`SupplyTrack's items changed while they were read (${out.size} of ${total}). Nothing was changed: pull again.`);
    return [...out.values()];
  }

  private async medicines(): Promise<Medicine[]> {
    const c = connection('CLINITRACK');
    const r = await this.read<{ medicines: Record<string, unknown>[] }>('CLINITRACK', () => callJson(c.baseUrl, 'GET', '/integration/inbound/pharmtrack/medicines', { token: c.secret, timeoutMs: 30_000 }));
    if (!Array.isArray(r?.medicines)) throw new IntegrationError('CliniTrack answered, but not with a list of medicines.');
    if (!r.medicines.length) throw new IntegrationError('CliniTrack listed no medicines, so nothing was changed.');
    const out = new Map<string, Medicine>();
    for (const m of r.medicines) {
      const code = str(m.code, 100);
      if (!code) continue;
      const hpt = str(m.hptCode) ?? str(m.genericHptCode);
      const atc = str(m.atcCode);
      out.set(code, {
        code,
        name: str(m.name) ?? code,
        unit: str(m.unit),
        strength: str(m.strength),
        form: str(m.form),
        route: str(m.route),
        hptCode: hpt && normaliseHpt(hpt),
        atcCode: atc && normaliseAtc(atc),
        active: m.active !== false,
        supplyItemCode: str(m.supplyItemCode, 100),
      });
    }
    return [...out.values()];
  }

  private async read<T>(system: 'CLINITRACK' | 'SUPPLYTRACK', call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof IntegrationError)) throw e;
      const name = SYSTEM_NAME[system];
      if (e.status === 401 || e.status === 403) throw new IntegrationError(`${name} refused PharmTrack's key. Test the connection under Administration > Connectors.`, e.status, false);
      if (e.status === 404) throw new IntegrationError(`${name} does not offer its ${system === 'SUPPLYTRACK' ? 'items' : 'medicines'} to PharmTrack yet: it needs updating.`, 404, false);
      throw new IntegrationError(`${name} could not be read: ${e.message}`, e.status);
    }
  }

  /** CliniTrack's list as it is now. */
  private async saveMedicines(medicines: Medicine[]) {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.clinitrackMedicine.deleteMany({}),
      this.prisma.clinitrackMedicine.createMany({ data: medicines.map((m) => ({ ...m, updatedAt: now })) }),
    ]);
  }

  // ── Matching ──────────────────────────────────────────────────────────────

  /** Works out each item's medicine, codes and drug, and saves what changed. Returns how many drugs were added. */
  private async settle(items: FormularyItem[], index: MedicineIndex, actor: Actor): Promise<number> {
    const plans = items.map((item) => ({ item, ...this.plan(item, index) }));
    const codes = [...new Set(plans.flatMap((p) => (p.draft ? [p.draft.hptCode] : [])))];
    const drugs = new Map((await this.prisma.drug.findMany({ where: { hptCode: { in: codes } } })).map((d) => [d.hptCode, d]));
    const hpt = new Map((await this.prisma.hptCode.findMany({ where: { code: { in: codes } } })).map((h) => [h.code, h.description]));
    // One drug for all the brands of a generic code.
    const brands = new Map<string, Set<string>>();
    for (const { item, draft } of plans) if (draft && item.active && item.listed) for (const b of draft.brandNames) brands.set(draft.hptCode, (brands.get(draft.hptCode) ?? new Set()).add(b));

    let added = 0;
    for (const { item, outcome, draft } of plans) {
      if (draft) {
        const described = hpt.get(draft.hptCode);
        let drug = drugs.get(draft.hptCode);
        if (described && compareStrength(draft.strength, described) === 'differs') {
          outcome.note = `Strength differs: HPT ${draft.hptCode} is ${described}, and this item is ${draft.strength}. Correct the code in CliniTrack, or choose another medicine.`;
        } else if (drug && compareStrength(draft.strength, drug.strength) === 'differs') {
          outcome.note = `Strength differs: HPT ${draft.hptCode} is ${drug.genericName} ${drug.strength} here, and this item is ${draft.strength}.`;
        } else if (!drug && !(item.active && item.listed)) {
          outcome.note = 'Inactive in SupplyTrack.';
        } else {
          try {
            if (!drug) {
              drug = await this.formulary.createDrug({ ...draft, brandNames: [...(brands.get(draft.hptCode) ?? [])] } as CreateDrugDto, actor);
              drugs.set(drug.hptCode, drug);
              added++;
            }
            outcome.status = 'IN_FORMULARY';
            outcome.drugId = drug.id;
            outcome.note = drug.atcCode === draft.atcCode ? null : `The ATC code is ${drug.atcCode} here and ${draft.atcCode} in CliniTrack.`;
          } catch (e) {
            if (!(e instanceof HttpException)) throw e;
            outcome.note = `${e.message} Load it under Clinical content > Code sets, or correct the code in CliniTrack.`;
          }
        }
      }
      if ((Object.keys(outcome) as (keyof Outcome)[]).some((k) => item[k] !== outcome[k])) await this.prisma.formularyItem.update({ where: { internalCode: item.internalCode }, data: outcome });
    }
    return added;
  }

  private plan(item: FormularyItem, index: MedicineIndex): { outcome: Outcome; draft?: DrugDraft } {
    const outcome: Outcome = { clinitrackCode: null, matchedBy: null, hptCode: null, atcCode: null, status: 'UNMATCHED', note: null, drugId: null };
    if (item.leftOut) return { outcome: { ...outcome, status: 'LEFT_OUT' } };
    const found = index.match(item, item.chosenCode);
    if (!found) return { outcome: { ...outcome, note: item.chosenCode ? `${item.chosenCode}, chosen for it, is no longer in CliniTrack.` : null } };
    const { medicine, by } = found;
    Object.assign(outcome, { clinitrackCode: medicine.code, matchedBy: by, hptCode: medicine.hptCode, atcCode: medicine.atcCode, status: 'INCOMPLETE' });
    if (!medicine.active) return { outcome: { ...outcome, note: `${medicine.code} is inactive in CliniTrack.` } };
    const d = draftDrug(item, medicine);
    return 'missing' in d ? { outcome: { ...outcome, note: d.missing } } : { outcome, draft: d.drug };
  }

  // ── The screen ────────────────────────────────────────────────────────────

  async list(q: FormularyItemsQuery) {
    const current: Prisma.FormularyItemWhereInput = { active: true, listed: true };
    const old: Prisma.FormularyItemWhereInput = { OR: [{ active: false }, { listed: false }] };
    const like = q.q?.trim() ? { contains: q.q.trim(), mode: 'insensitive' as const } : null;
    const where: Prisma.FormularyItemWhereInput = {
      AND: [
        q.show === 'INACTIVE' ? old : q.show ? { ...current, status: q.show } : current,
        like ? { OR: [{ internalCode: like }, { name: like }, { brandName: like }, { genericName: like }, { hptCode: like }, { atcCode: like }, { clinitrackCode: like }] } : {},
      ],
    };
    const page = q.page ?? 1;
    const [groups, inactive, total, rows, medicines, last, lastDone] = await Promise.all([
      this.prisma.formularyItem.groupBy({ by: ['status'], where: current, _count: { _all: true } }),
      this.prisma.formularyItem.count({ where: old }),
      this.prisma.formularyItem.count({ where }),
      this.prisma.formularyItem.findMany({ where, orderBy: [{ name: 'asc' }, { internalCode: 'asc' }], skip: (page - 1) * SHOWN, take: SHOWN, include: { drug: { select: { id: true, atcCode: true } } } }),
      this.prisma.clinitrackMedicine.findMany(),
      this.prisma.formularyPull.findFirst({ orderBy: { startedAt: 'desc' } }),
      this.prisma.formularyPull.findFirst({ where: { status: 'DONE' }, orderBy: { startedAt: 'desc' } }),
    ]);
    const index = new MedicineIndex(medicines);
    return {
      notReady: this.notReady(),
      pull: last && last.status === 'RUNNING' && last.startedAt.getTime() < Date.now() - STALE_MS ? { ...last, status: 'FAILED', error: 'It was cut off before it finished.' } : last,
      lastPulledAt: lastDone?.finishedAt ?? null,
      counts: { ...Object.fromEntries(Object.values(FormularyItemStatus).map((s) => [s, groups.find((g) => g.status === s)?._count._all ?? 0])), INACTIVE: inactive },
      total,
      page,
      pageSize: SHOWN,
      items: rows.map((r) => ({
        ...r,
        medicine: r.clinitrackCode ? brief(index.get(r.clinitrackCode)) : null,
        suggestions: r.status === 'UNMATCHED' ? index.suggest(r).map(brief) : [],
      })),
    };
  }

  /** CliniTrack's medicines as last pulled, to choose from. */
  async searchMedicines(q: string) {
    const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const rows = await this.prisma.clinitrackMedicine.findMany({
      where: { active: true, AND: words.map((w) => ({ OR: [{ name: { contains: w, mode: 'insensitive' } }, { code: { contains: w, mode: 'insensitive' } }, { hptCode: { contains: w, mode: 'insensitive' } }] })) },
      orderBy: { name: 'asc' },
      take: 20,
    });
    return rows.map(brief);
  }

  /** A person chooses the medicine, leaves the item out, or (with neither) has it matched by its codes again. */
  async set(internalCode: string, dto: SetFormularyItemDto, actor: Actor) {
    if (dto.clinitrackCode && dto.leftOut) throw new BadRequestException('Choose a medicine, or leave the item out, not both.');
    const before = await this.prisma.formularyItem.findUnique({ where: { internalCode } });
    if (!before) throw new NotFoundException(`No SupplyTrack item ${internalCode}.`);
    if (await this.prisma.formularyPull.count({ where: this.running() })) throw new ConflictException('The items are being pulled. Try again when that has finished.');
    const medicines: ClinitrackMedicine[] = await this.prisma.clinitrackMedicine.findMany();
    const index = new MedicineIndex(medicines);
    const chosen = dto.clinitrackCode ? index.get(dto.clinitrackCode) : null;
    if (dto.clinitrackCode && !chosen) throw new BadRequestException(`CliniTrack has no medicine ${dto.clinitrackCode}.`);
    const decided = !!chosen || !!dto.leftOut;
    const item = await this.prisma.$transaction(async (tx) => {
      const row = await tx.formularyItem.update({ where: { internalCode }, data: { chosenCode: chosen?.code ?? null, leftOut: !!dto.leftOut, chosenBy: decided ? actor.id : null } });
      await this.audit.log(tx, actor, 'formulary-item.set', 'FormularyItem', internalCode, { medicine: before.clinitrackCode, leftOut: before.leftOut }, { medicine: chosen?.code ?? null, leftOut: row.leftOut });
      return row;
    });
    await this.settle([item], index, actor);
    return this.prisma.formularyItem.findUniqueOrThrow({ where: { internalCode } });
  }
}

const brief = (m: Medicine | null) => m && { code: m.code, name: m.name, hptCode: m.hptCode, atcCode: m.atcCode };

function differs(was: FormularyItem, now: SupplyItem): boolean {
  return (Object.keys(now) as (keyof SupplyItem)[]).some((k) => was[k] !== now[k]);
}
