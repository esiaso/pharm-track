import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ATC_SYSTEM,
  DrugRow,
  FhirConfig,
  FhirResource,
  FhirResourceType,
  NotificationRow,
  PHARMACY_RETURN_MEASURE,
  fhirConfigFromEnv,
  pharmacyReturnMeasure,
  parseDateParam,
  parsePatientParam,
  parseReference,
  parseToken,
  provenanceForDispense,
  provenanceForRequest,
  toAdverseEvent,
  toAllergyIntolerance,
  toCommunication,
  toDetectedIssue,
  toMeasureReport,
  toMedication,
  toMedicationDispense,
  toMedicationRequest,
} from '../domain/fhir';
import { PrismaService } from '../prisma/prisma.service';
import { activeComponentName, DHA_CS, DHA_NS, isGenericProductCode } from './dha/dha';

export const DEFAULT_COUNT = 50;
export const MAX_COUNT = 200;

export type SearchParams = Record<string, string | undefined>;
export type Page = { resources: FhirResource[]; total: number };

const PT_ITEM_SYSTEM = 'urn:synergyone:pharmtrack:prescription-item';
/** Reporting months start at midnight in Nairobi (UTC+3); periodFrom is stored in UTC. */
const EAT_OFFSET_MS = 3 * 3_600_000;
const ALERT_REFS = { select: { id: true, stage: true }, orderBy: { raisedAt: 'asc' } } satisfies Prisma.PrescriptionItem$safetyAlertsArgs;

/** What the mappers need of a drug: its PPB and ATC names, and the generic code of its substitution group. */
const DRUG_INCLUDE = {
  hpt: { select: { description: true } },
  atc: { select: { name: true } },
  substitutionGroup: { select: { drugs: { select: { hptCode: true } } } },
} satisfies Prisma.DrugInclude;
type DrugWithIncludes = Prisma.DrugGetPayload<{ include: typeof DRUG_INCLUDE }>;

function drugRow(d: DrugWithIncludes): DrugRow;
function drugRow(d: DrugWithIncludes | null | undefined): DrugRow | null;
function drugRow(d: DrugWithIncludes | null | undefined): DrugRow | null {
  if (!d) return null;
  const generic = isGenericProductCode(d.hptCode) ? null : (d.substitutionGroup?.drugs.map((x) => x.hptCode).find(isGenericProductCode) ?? null);
  return { ...d, genericHptCode: generic };
}

const badRequest = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
};

/**
 * Read-only FHIR R4 views. Searches on patient data need a patient (or an id),
 * so the facade cannot be used to pull every patient's records at once.
 */
@Injectable()
export class FhirService {
  readonly cfg: FhirConfig = fhirConfigFromEnv();

  constructor(private readonly prisma: PrismaService) {}

  async read(type: FhirResourceType, id: string): Promise<FhirResource> {
    const page = await this.search(type, { _id: id }, 1, 0);
    if (!page.resources.length) throw new NotFoundException(`${type}/${id} is not known.`);
    return page.resources[0];
  }

  search(type: FhirResourceType, q: SearchParams, count: number, offset: number): Promise<Page> {
    switch (type) {
      case 'Medication':
        return this.medications(q, count, offset);
      case 'MedicationRequest':
        return this.requests(q, count, offset);
      case 'MedicationDispense':
        return this.dispenses(q, count, offset);
      case 'AllergyIntolerance':
        return this.allergies(q, count, offset);
      case 'AdverseEvent':
        return this.adverseEvents(q, count, offset);
      case 'Provenance':
        return this.provenance(q, count, offset);
      case 'DetectedIssue':
        return this.detectedIssues(q, count, offset);
      case 'Communication':
        return this.communications(q, count, offset);
      case 'Measure':
        return this.measures(q);
      case 'MeasureReport':
        return this.measureReports(q, count, offset);
    }
  }

  private requirePatient(q: SearchParams, param: string, alternatives: string[]): string | undefined {
    const p = q[param];
    if (!p && !alternatives.some((a) => q[a])) {
      throw new BadRequestException(`Search needs ${param}${alternatives.length ? ` or ${alternatives.join(' or ')}` : ''}. Searching across all patients is not allowed.`);
    }
    return p ? parsePatientParam(p) : undefined;
  }

  /** A medicine code search (DHA generic product, PPB HPT or ATC) as a filter on the stored codes. */
  private codeFilter(value: string): { hptCode?: string; atcCode?: string; none?: true; either?: string } {
    const { system, code } = parseToken(value);
    if (system === ATC_SYSTEM) return { atcCode: code };
    if (system === this.cfg.hptSystem || system === DHA_CS.genericProducts) return { hptCode: code };
    if (system) return { none: true };
    return { either: code };
  }

  private async medications(q: SearchParams, take: number, skip: number): Promise<Page> {
    const and: Prisma.DrugWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (q.code) {
      const f = this.codeFilter(q.code);
      if (f.none) and.push({ id: '__none__' });
      else if (f.either) and.push({ OR: [{ hptCode: f.either }, { atcCode: f.either }] });
      else and.push({ hptCode: f.hptCode, atcCode: f.atcCode });
    }
    if (q.status === 'inactive') and.push({ formularyStatus: 'DISCONTINUED' });
    else if (q.status === 'active') and.push({ formularyStatus: { not: 'DISCONTINUED' } });
    const where: Prisma.DrugWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.drug.findMany({ where, include: DRUG_INCLUDE, orderBy: { genericName: 'asc' }, take, skip }),
      this.prisma.drug.count({ where }),
    ]);
    return { resources: rows.map((d) => toMedication(this.cfg, drugRow(d))), total };
  }

  private requestRows(where: Prisma.PrescriptionItemWhereInput) {
    return this.prisma.prescriptionItem.findMany({
      where,
      include: {
        drug: { include: DRUG_INCLUDE },
        refillSchedule: true,
        safetyAlerts: ALERT_REFS,
        prescription: { include: { dispenseOrders: { where: { kind: 'INITIAL' }, select: { priority: true }, orderBy: { createdAt: 'asc' }, take: 1 } } },
      },
      orderBy: [{ prescription: { signedAt: 'desc' } }, { id: 'asc' }],
    });
  }

  private toRequest(i: Awaited<ReturnType<FhirService['requestRows']>>[number]) {
    const rx = { ...i.prescription, priority: i.prescription.dispenseOrders[0]?.priority ?? null };
    return { rx, item: { ...i, drug: drugRow(i.drug) } };
  }

  private async requests(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'patient', ['_id', 'identifier']);
    const and: Prisma.PrescriptionItemWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (q.identifier) {
      const { system, code } = parseToken(q.identifier);
      if (system === PT_ITEM_SYSTEM) and.push({ id: code });
      else if (system === this.cfg.prescriptionSystem || system === DHA_NS.prescription) and.push({ prescription: { externalId: code } });
      else if (system) and.push({ id: '__none__' });
      else and.push({ OR: [{ id: code }, { prescription: { externalId: code } }] });
    }
    if (patientId) and.push({ prescription: { patientId } });
    if (q.encounter) and.push({ prescription: { encounterId: parseToken(q.encounter).code.replace(/^Encounter\//, '') } });
    if (q.authoredon) and.push({ prescription: { signedAt: badRequest(() => parseDateParam(q.authoredon!)) as Prisma.DateTimeFilter } });
    if (q.medication) {
      const f = this.codeFilter(q.medication);
      if (f.none) and.push({ id: '__none__' });
      else if (f.either) and.push({ OR: [{ hptCode: f.either }, { atcCode: f.either }] });
      else and.push({ hptCode: f.hptCode, atcCode: f.atcCode });
    }
    const rows = await this.requestRows({ AND: and });
    let resources = rows.map((i) => {
      const { rx, item } = this.toRequest(i);
      return toMedicationRequest(this.cfg, rx, item);
    });
    // Status is derived (quantities, refills), so it is filtered after mapping.
    if (q.status) {
      const wanted = q.status.split(',');
      resources = resources.filter((r) => wanted.includes(r.status as string));
    }
    return { resources: resources.slice(skip, skip + take), total: resources.length };
  }

  private dispenseRows(where: Prisma.DispenseLineWhereInput, take: number, skip: number) {
    return this.prisma.dispenseLine.findMany({
      where,
      include: { drug: { include: DRUG_INCLUDE }, prescriptionItem: { include: { safetyAlerts: ALERT_REFS } }, dispenseOrder: { include: { prescription: true } } },
      orderBy: [{ dispensedAt: 'desc' }, { id: 'asc' }],
      take,
      skip,
    });
  }

  /** The latest "ready for collection" message per fill. */
  private async collectionNotices(orderIds: string[]): Promise<Map<string, NotificationRow>> {
    if (!orderIds.length) return new Map();
    const rows = await this.prisma.notification.findMany({
      where: { dispenseOrderId: { in: orderIds }, purpose: 'READY_FOR_COLLECTION' },
      select: { dispenseOrderId: true, channel: true, status: true, sentAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    return new Map(rows.map((n) => [n.dispenseOrderId!, n]));
  }

  private async dispenses(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'patient', ['_id', 'prescription']);
    const and: Prisma.DispenseLineWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (q.prescription) and.push({ prescriptionItemId: parseReference(q.prescription, 'MedicationRequest') });
    if (patientId) and.push({ dispenseOrder: { prescription: { patientId } } });
    if (q.whenhandedover) and.push({ dispensedAt: badRequest(() => parseDateParam(q.whenhandedover!)) as Prisma.DateTimeFilter });
    if (q.status) {
      const wanted = q.status.split(',');
      const or: Prisma.DispenseLineWhereInput[] = [];
      if (wanted.includes('cancelled')) or.push({ dispenseOrder: { status: 'CANCELLED' } });
      if (wanted.includes('completed')) or.push({ dispenseOrder: { status: { not: 'CANCELLED' } } });
      and.push(or.length ? { OR: or } : { id: '__none__' });
    }
    const where: Prisma.DispenseLineWhereInput = { AND: and };
    const [rows, total] = await Promise.all([this.dispenseRows(where, take, skip), this.prisma.dispenseLine.count({ where })]);
    const notices = await this.collectionNotices([...new Set(rows.map((l) => l.dispenseOrderId))]);
    return {
      resources: rows.map((l) =>
        toMedicationDispense(
          this.cfg,
          l.dispenseOrder.prescription,
          { ...l.dispenseOrder, collectionNotice: notices.get(l.dispenseOrderId) },
          { ...l, drug: drugRow(l.drug) },
          l.prescriptionItem,
        ),
      ),
      total,
    };
  }

  private async allergies(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'patient', ['_id']);
    const cs = q['clinical-status'];
    const and: Prisma.AllergyWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (patientId) and.push({ patientId });
    if (cs) and.push({ status: { in: cs.split(',').map((s) => (s === 'inactive' ? 'INACTIVE' : 'ACTIVE')) } });
    if (q.code) {
      const { system, code } = parseToken(q.code);
      const ingredient = (!system || system === DHA_CS.activeComponents) && activeComponentName(code);
      const or: Prisma.AllergyWhereInput[] = [];
      if (ingredient) or.push({ drug: { genericName: { equals: ingredient, mode: 'insensitive' } } }, { agentText: { equals: ingredient, mode: 'insensitive' } });
      if (!system || system === ATC_SYSTEM) or.push({ atcPrefix: code }, { drug: { atcCode: code } });
      if (!system || system === this.cfg.hptSystem || system === DHA_CS.genericProducts) or.push({ drug: { hptCode: code } });
      and.push(or.length ? { OR: or } : { id: '__none__' });
    }
    const where: Prisma.AllergyWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.allergy.findMany({ where, include: { drug: { include: DRUG_INCLUDE } }, orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }], take, skip }),
      this.prisma.allergy.count({ where }),
    ]);
    return { resources: rows.map((a) => toAllergyIntolerance(this.cfg, { ...a, drug: drugRow(a.drug) })), total };
  }

  private async adverseEvents(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'subject', ['_id', 'patient']) ?? (q.patient ? parsePatientParam(q.patient) : undefined);
    const where: Prisma.AdverseDrugReactionWhereInput = {
      ...(q._id ? { id: q._id } : {}),
      ...(patientId ? { patientId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.adverseDrugReaction.findMany({ where, include: { drug: true }, orderBy: [{ reportedAt: 'desc' }, { id: 'asc' }], take, skip }),
      this.prisma.adverseDrugReaction.count({ where }),
    ]);
    return { resources: rows.map((r) => toAdverseEvent(this.cfg, r)), total };
  }

  /**
   * Provenance is derived: one for each prescription line (who prescribed it)
   * and one for each dispense line (who dispensed and verified it). A search
   * names its target, so it never lists every patient's records.
   */
  private async provenance(q: SearchParams, take: number, skip: number): Promise<Page> {
    let requestId: string | undefined;
    let dispenseId: string | undefined;
    if (q._id) {
      const m = /^(mr|md)-(.+)$/.exec(q._id);
      if (!m) return { resources: [], total: 0 };
      if (m[1] === 'mr') requestId = m[2];
      else dispenseId = m[2];
    } else if (q.target) {
      const t = q.target.trim();
      if (/(?:^|\/)MedicationRequest\//.test(t)) requestId = parseReference(t, 'MedicationRequest');
      else if (/(?:^|\/)MedicationDispense\//.test(t)) dispenseId = parseReference(t, 'MedicationDispense');
      else throw new BadRequestException('target must be MedicationRequest/<id> or MedicationDispense/<id>.');
    } else {
      throw new BadRequestException('Search needs target or _id. Searching across all patients is not allowed.');
    }
    const resources: FhirResource[] = [];
    if (requestId) {
      for (const i of await this.requestRows({ id: requestId })) {
        const { rx, item } = this.toRequest(i);
        resources.push(provenanceForRequest(this.cfg, rx, item));
      }
    }
    if (dispenseId) {
      for (const l of await this.dispenseRows({ id: dispenseId }, 1, 0)) resources.push(provenanceForDispense(this.cfg, l.dispenseOrder.prescription, l.dispenseOrder, l));
    }
    return { resources: resources.slice(skip, skip + take), total: resources.length };
  }

  /** Safety alerts raised by decision support (DetectedIssue), on one patient's prescription lines. */
  private async detectedIssues(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'patient', ['_id', 'implicated']);
    const and: Prisma.SafetyAlertWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (patientId) and.push({ prescriptionItem: { prescription: { patientId } } });
    if (q.implicated) and.push({ prescriptionItemId: parseReference(q.implicated, 'MedicationRequest') });
    if (q.identified) and.push({ raisedAt: badRequest(() => parseDateParam(q.identified!)) as Prisma.DateTimeFilter });
    const where: Prisma.SafetyAlertWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.safetyAlert.findMany({
        where,
        include: { prescriptionItem: { select: { prescription: { select: { patientId: true } } } } },
        orderBy: [{ raisedAt: 'desc' }, { id: 'asc' }],
        take,
        skip,
      }),
      this.prisma.safetyAlert.count({ where }),
    ]);
    return { resources: rows.map((a) => toDetectedIssue(this.cfg, { ...a, patientId: a.prescriptionItem.prescription.patientId })), total };
  }

  /** Messages to patients (refill reminders, ready for collection) as Communication. */
  private async communications(q: SearchParams, take: number, skip: number): Promise<Page> {
    const patientId = this.requirePatient(q, 'patient', ['_id']);
    const and: Prisma.NotificationWhereInput[] = [];
    if (q._id) and.push({ id: q._id });
    if (patientId) and.push({ patientId });
    if (q.category) {
      const wanted = q.category.split(',');
      const purposes = [
        ...(wanted.includes('reminder') ? (['REFILL_REMINDER', 'REFILL_DUE', 'REFILL_OVERDUE'] as const) : []),
        ...(wanted.includes('notification') ? (['READY_FOR_COLLECTION'] as const) : []),
      ];
      and.push({ purpose: { in: purposes } });
    }
    if (q.sent) and.push({ sentAt: badRequest(() => parseDateParam(q.sent!)) as Prisma.DateTimeFilter });
    const where: Prisma.NotificationWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        include: { refillSchedule: { select: { facilityId: true, prescriptionItemId: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take,
        skip,
      }),
      this.prisma.notification.count({ where }),
    ]);
    const orderIds = [...new Set(rows.map((n) => n.dispenseOrderId).filter((x): x is string => !!x))];
    const orders = new Map(
      (orderIds.length ? await this.prisma.dispenseOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, facilityId: true, lines: { select: { id: true } } } }) : []).map((o) => [o.id, o]),
    );
    return {
      resources: rows.map((n) => {
        const order = n.dispenseOrderId ? orders.get(n.dispenseOrderId) : undefined;
        const about = order ? order.lines.map((l) => `MedicationDispense/${l.id}`) : n.refillSchedule ? [`MedicationRequest/${n.refillSchedule.prescriptionItemId}`] : [];
        return toCommunication(this.cfg, { ...n, facilityId: n.refillSchedule?.facilityId ?? order?.facilityId ?? null, about });
      }),
      total,
    };
  }

  /** The Measure for the monthly pharmacy return (a definition, not patient data). */
  private async measures(q: SearchParams): Promise<Page> {
    const hit = (!q._id || q._id === PHARMACY_RETURN_MEASURE.id) && (!q.url || q.url.split('|')[0] === PHARMACY_RETURN_MEASURE.url);
    return hit ? { resources: [pharmacyReturnMeasure()], total: 1 } : { resources: [], total: 0 };
  }

  /** Monthly pharmacy returns (MeasureReport). Aggregates, not patient data; stock-out reports go to SupplyTrack and are not shown. */
  private async measureReports(q: SearchParams, take: number, skip: number): Promise<Page> {
    const and: Prisma.ReportRunWhereInput[] = [{ kind: 'PHARMACY_RETURN' }];
    if (q._id) and.push({ id: q._id });
    if (q.reporter) {
      const v = parseToken(q.reporter.replace(/^Organization\//, '')).code;
      const byMfl = Object.entries(this.cfg.facilities)
        .filter(([, f]) => f.mfl === v)
        .map(([id]) => id);
      // FHIR_FACILITIES wins over Administration > Facilities where both name a facility.
      const registered = await this.prisma.facility.findMany({ where: { mflCode: v }, select: { id: true } });
      and.push({ facilityId: { in: [v, ...byMfl, ...registered.map((f) => f.id).filter((id) => !this.cfg.facilities[id])] } });
    }
    if (q.period) {
      const r = badRequest(() => parseDateParam(q.period!)) as { gte?: Date; lt?: Date };
      and.push({ periodFrom: { gte: r.gte && new Date(r.gte.getTime() - EAT_OFFSET_MS), lt: r.lt && new Date(r.lt.getTime() - EAT_OFFSET_MS) } });
    }
    if (q.status) {
      const wanted = q.status.split(',');
      const statuses = [...(wanted.includes('complete') ? (['SUBMITTED', 'SUPERSEDED'] as const) : []), ...(wanted.includes('pending') ? (['DRAFT'] as const) : [])];
      and.push({ status: { in: statuses } });
    }
    if (q.measure && q.measure.split('|')[0] !== PHARMACY_RETURN_MEASURE.url && q.measure !== `Measure/${PHARMACY_RETURN_MEASURE.id}`) and.push({ id: '__none__' });
    const where: Prisma.ReportRunWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.reportRun.findMany({ where, orderBy: [{ period: 'desc' }, { version: 'desc' }], take, skip }),
      this.prisma.reportRun.count({ where }),
    ]);
    return { resources: rows.map((r) => toMeasureReport(this.cfg, r)), total };
  }
}
