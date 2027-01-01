import { Injectable } from '@nestjs/common';
import { PatientLabel, PatientsService } from '../patients/patients.service';
import { PrismaService } from '../prisma/prisma.service';

export type SearchResults = {
  patients: { patientId: string; patient: PatientLabel | null }[];
  prescriptions: { externalId: string; patientId: string; patient: PatientLabel | null; orderId: string | null; status: string }[];
  drugs: { id: string; genericName: string; strength: string; dosageForm: string; hptCode: string }[];
};

const EMPTY: SearchResults = { patients: [], prescriptions: [], drugs: [] };
const MAX_DRUGS = 6;

/**
 * The search box. Patients (by file number or id) and prescriptions match only on the exact number
 * (so the box cannot be used to list patients); medicines match on part of the
 * name, the start of the HPT code, or the whole internal code.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly patients: PatientsService,
  ) {}

  async search(q: string, facilityId?: string): Promise<SearchResults> {
    const term = q.trim().slice(0, 80);
    if (term.length < 2) return EMPTY;
    const exact = [...new Set([term, term.toUpperCase()])];
    const patientIds = await this.patients.idsFor(term);
    const atFacility = facilityId ? { facilityId } : {};

    const [patient, prescriptions, drugs] = await Promise.all([
      this.prisma.prescription.findFirst({ where: { patientId: { in: patientIds }, ...atFacility }, select: { patientId: true } }),
      this.prisma.prescription.findMany({
        where: { externalId: { in: exact }, ...atFacility },
        select: {
          externalId: true,
          patientId: true,
          status: true,
          dispenseOrders: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
        take: 2,
      }),
      this.prisma.drug.findMany({
        where: {
          OR: [
            { genericName: { contains: term, mode: 'insensitive' } },
            { hptCode: { startsWith: term.toUpperCase() } },
            { brandNames: { has: term } },
            { formularyItems: { some: { listed: true, internalCode: { in: exact } } } },
          ],
        },
        select: { id: true, genericName: true, strength: true, dosageForm: true, hptCode: true },
        orderBy: [{ genericName: 'asc' }, { strength: 'asc' }],
        take: MAX_DRUGS,
      }),
    ]);

    return {
      patients: patient ? await this.patients.attach([patient]) : [],
      prescriptions: (await this.patients.attach(prescriptions)).map((p) => ({
        externalId: p.externalId,
        patientId: p.patientId,
        patient: p.patient,
        status: p.status,
        orderId: p.dispenseOrders[0]?.id ?? null,
      })),
      drugs,
    };
  }
}
