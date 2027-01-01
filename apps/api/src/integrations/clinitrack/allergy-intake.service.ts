import { Injectable } from '@nestjs/common';
import { Allergy, Drug, Prisma } from '@prisma/client';
import { Actor } from '../../common/auth';
import { AuditService } from '../../common/audit.service';
import { normaliseHpt } from '../../domain/codes';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { IncomingAllergy } from './allergy-messages';
import { Coding, HPT_SYSTEMS } from './fhir-messages';

/** Saves the allergies CliniTrack sends, so PharmTrack's safety check uses them. They are never echoed back. */
@Injectable()
export class AllergyIntakeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Adds or updates each allergy by its CliniTrack id. Returns how many were added or changed. */
  async save(patientId: string, incoming: IncomingAllergy[], actor: Actor): Promise<number> {
    if (!incoming.length) return 0;
    const agents = await Promise.all(incoming.map((a) => this.agent(a)));
    return this.prisma.$transaction(async (tx) => {
      // An order and an allergy change can arrive together: one at a time per patient.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`allergy:${patientId}`}))`;
      let changed = 0;
      for (const [i, a] of incoming.entries()) if (await this.saveOne(tx, patientId, a, agents[i], actor)) changed++;
      return changed;
    });
  }

  private async saveOne(tx: Tx, patientId: string, a: IncomingAllergy, agent: Agent, actor: Actor): Promise<boolean> {
    const linked = await tx.allergy.findUnique({ where: { externalId: a.clinitrackId } });
    const own = a.pharmtrackId ? await tx.allergy.findFirst({ where: { id: a.pharmtrackId, patientId } }) : null;
    if (linked && own && own.id !== linked.id && own.status === 'ACTIVE') {
      // Recorded here and in CliniTrack before either heard of the other: one is enough.
      const closed = await tx.allergy.update({ where: { id: own.id }, data: { status: 'INACTIVE' } });
      await this.audit.log(tx, actor, 'allergy.merge', 'Allergy', own.id, own, { ...closed, mergedInto: linked.id });
    }
    const before = linked ?? own ?? (a.status === 'ACTIVE' ? await this.sameHere(tx, patientId, agent) : null);
    if (before && before.patientId !== patientId) return false;
    if (before?.clinitrackUpdatedAt && before.clinitrackUpdatedAt >= a.updatedAt) return false;

    const state = {
      reaction: a.reaction ?? null,
      // CliniTrack grades up to severe, so "severe" from there does not lower a life-threatening one.
      severity: before?.severity === 'LIFE_THREATENING' && a.severity === 'SEVERE' ? before.severity : a.severity,
      verificationStatus: a.verificationStatus,
      status: a.status,
      externalId: a.clinitrackId,
      clinitrackUpdatedAt: a.updatedAt,
    } satisfies Prisma.AllergyUncheckedUpdateInput;
    // What it is an allergy to stays as the pharmacy recorded it.
    const row = before
      ? await tx.allergy.update({ where: { id: before.id }, data: before.source === 'PHARMTRACK' ? state : { ...agent, ...state } })
      : await tx.allergy.create({ data: { patientId, ...agent, ...state, source: 'CLINITRACK', recordedBy: a.recorder.slice(0, 200) } });
    await this.audit.log(tx, actor, before ? 'allergy.update' : 'allergy.record', 'Allergy', row.id, before ?? undefined, row);
    return true;
  }

  /** The same allergy, recorded here and not linked to CliniTrack's yet. */
  private sameHere(tx: Tx, patientId: string, agent: Agent): Promise<Allergy | null> {
    return tx.allergy.findFirst({
      where: {
        patientId,
        externalId: null,
        status: 'ACTIVE',
        verificationStatus: { not: 'REFUTED' },
        OR: [{ agentText: { equals: agent.agentText, mode: 'insensitive' } }, ...(agent.drugId ? [{ drugId: agent.drugId }] : [])],
      },
      orderBy: { recordedAt: 'asc' },
    });
  }

  /**
   * What the safety check can match: a drug in the drug master, else the ATC
   * codes CliniTrack sent, else a medicine named in the text. Anything else is
   * kept as text for the pharmacist to read. An allergy is never refused for
   * an unmapped code, unlike an order line: a warning must not be lost.
   */
  private async agent(a: IncomingAllergy): Promise<Agent> {
    const drug = a.nonDrug ? null : ((await this.drugByCode(a.codings)) ?? (a.atc.length ? null : await this.drugInText(a.text)));
    if (drug) return { agentType: 'DRUG', drugId: drug.id, atcPrefix: null, atcPrefixes: a.atc.filter((x) => x !== drug.atcCode.toUpperCase()), agentText: a.text };
    if (a.atc.length) return { agentType: 'DRUG_CLASS', drugId: null, atcPrefix: a.atc[0], atcPrefixes: a.atc, agentText: a.text };
    return { agentType: 'NON_DRUG', drugId: null, atcPrefix: null, atcPrefixes: [], agentText: a.text };
  }

  private async drugByCode(codings: Coding[]): Promise<Drug | null> {
    if (!codings.length) return null;
    const hpt = codings.find((c) => HPT_SYSTEMS.includes(c.system ?? ''))?.code;
    const codes = codings.map((c) => c.code!);
    return (
      (hpt ? await this.prisma.drug.findUnique({ where: { hptCode: normaliseHpt(hpt) } }) : null) ??
      (await this.prisma.externalDrugCode.findFirst({ where: { system: 'CLINITRACK', code: { in: codes } }, include: { drug: true } }))?.drug ??
      (await this.prisma.drug.findFirst({ where: { hptCode: { in: codes.map(normaliseHpt) } } }))
    );
  }

  /** "Paracetamol syrup, rash in 2019" names a medicine in the drug master. The longest name wins. */
  private async drugInText(text: string): Promise<Drug | null> {
    const words = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Drug"
      WHERE length("genericName") > 3 AND position(' ' || btrim(regexp_replace(lower("genericName"), '[^a-z0-9]+', ' ', 'g')) || ' ' IN ${words}) > 0
      ORDER BY length("genericName") DESC, "hptCode" LIMIT 1`;
    return rows[0] ? this.prisma.drug.findUnique({ where: { id: rows[0].id } }) : null;
  }
}

type Agent = { agentType: 'DRUG' | 'DRUG_CLASS' | 'NON_DRUG'; drugId: string | null; atcPrefix: string | null; atcPrefixes: string[]; agentText: string };
