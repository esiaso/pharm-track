import { Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../prisma/prisma.service';

export type Identity = { fullName?: string | null; fileNumber?: string | null };

/**
 * Who a patient is, for staff to confirm before dispensing: the full name and
 * file number CliniTrack sends with each prescription. CliniTrack owns both.
 */
@Injectable()
export class PatientsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Keeps what CliniTrack sent. A part it did not send leaves what is held unchanged. */
  async save(tx: Tx, patientId: string, sent: Identity) {
    const fullName = sent.fullName?.trim().replace(/\s+/g, ' ').slice(0, 200) || undefined;
    const fileNumber = sent.fileNumber?.trim().slice(0, 60) || undefined;
    if (!fullName && !fileNumber) return;
    await tx.patientIdentity.upsert({ where: { patientId }, create: { patientId, fullName, fileNumber }, update: { fullName, fileNumber } });
  }

  async get(patientId: string) {
    const p = await this.prisma.patientIdentity.findUnique({ where: { patientId } });
    return { patientId, patientName: p?.fullName ?? null, patientFileNumber: p?.fileNumber ?? null };
  }

  /** Patient ids for a number typed in full: the CliniTrack id itself, or the file number. */
  async idsFor(number: string): Promise<string[]> {
    const term = number.trim();
    const exact = [...new Set([term, term.toUpperCase()])];
    const rows = await this.prisma.patientIdentity.findMany({ where: { fileNumber: { in: exact } }, select: { patientId: true } });
    return [...new Set([...exact, ...rows.map((r) => r.patientId)])];
  }
}
