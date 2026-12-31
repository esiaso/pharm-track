import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Who a patient is, as CliniTrack last sent it. Null parts were never sent. */
export interface PatientLabel {
  name: string | null;
  fileNumber: string | null;
}

/**
 * Patients' names and file numbers, copied from CliniTrack's orders so staff
 * see who a prescription is for. CliniTrack masters them; everything else in
 * PharmTrack still goes by the CliniTrack patient id.
 */
@Injectable()
export class PatientsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Keeps what CliniTrack sent, unless something newer is already held (messages can be resent late). */
  async remember(p: { id: string; name?: string; fileNumber?: string; asOf: Date }) {
    if (!p.name && !p.fileNumber) return;
    const data = { name: p.name ?? null, fileNumber: p.fileNumber ?? null, asOf: p.asOf };
    await this.prisma.patient.createMany({ data: [{ id: p.id, ...data }], skipDuplicates: true });
    await this.prisma.patient.updateMany({ where: { id: p.id, asOf: { lt: p.asOf } }, data });
  }

  async labels(ids: string[]): Promise<Map<string, PatientLabel>> {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return new Map();
    const rows = await this.prisma.patient.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, fileNumber: true } });
    return new Map(rows.map(({ id, ...label }) => [id, label]));
  }

  /** The rows with each patient's name and file number beside `patientId`; null for a patient CliniTrack never named. */
  async attach<T extends { patientId: string }>(rows: T[]): Promise<(T & { patient: PatientLabel | null })[]> {
    const labels = await this.labels(rows.map((r) => r.patientId));
    return rows.map((r) => ({ ...r, patient: labels.get(r.patientId) ?? null }));
  }

  /** The same for one row. */
  async attachOne<T extends { patientId: string }>(row: T) {
    return (await this.attach([row]))[0]!;
  }

  /** What a typed number can stand for: itself, or the patients with that exact file number. */
  async idsFor(term: string): Promise<string[]> {
    const exact = [...new Set([term.trim(), term.trim().toUpperCase()])];
    const rows = await this.prisma.patient.findMany({ where: { fileNumber: { in: exact } }, select: { id: true }, take: 20 });
    return [...new Set([...exact, ...rows.map((r) => r.id)])];
  }

  async get(id: string) {
    const label = (await this.labels([id])).get(id);
    if (!label) throw new NotFoundException(`No name is held for patient ${id}.`);
    return { patientId: id, ...label };
  }
}
