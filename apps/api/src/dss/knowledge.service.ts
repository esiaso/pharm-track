import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Actor } from '../common/auth';
import { AuditService } from '../common/audit.service';
import type { RuleKind } from '../domain/content';
import {
  buildRelease,
  canonicalJson,
  compareReleaseVersions,
  KnowledgeReleaseDocument,
  KnowledgeTier,
  nextReleaseVersion,
  ReleaseInput,
  ReleaseSource,
} from '../domain/knowledge-release';
import { num, PrismaService } from '../prisma/prisma.service';
import { dssSettings } from './settings';

type SetInfo = { source: string; version: string; tier: KnowledgeTier } | null;

/** Rows entered before rule sets existed: they have no set, and count as STARTER (any governed source wins over them). */
const UNMANAGED = { source: 'Entered before rule sets existed', version: 'unversioned', tier: 'STARTER' as const };

const row = (id: string, set: SetInfo, externalRef: string | null, rowSource?: string | null) => ({
  id,
  source: rowSource ?? set?.source ?? UNMANAGED.source,
  version: set ? set.version : null,
  tier: set?.tier ?? UNMANAGED.tier,
  externalRef,
});

/**
 * Knowledge releases (DSS §6.2): builds the canonical export of every active
 * medication rule, publishes it as an immutable, numbered release, and serves
 * it to CliniTrack.
 */
@Injectable()
export class KnowledgeService {
  private readonly log = new Logger(KnowledgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Every active rule, with its source, version and tier, ready for buildRelease. */
  async releaseInput(version: string): Promise<ReleaseInput> {
    const withSet = { ruleSet: { select: { id: true, source: true, version: true, tier: true } } } as const;
    const active = { status: 'ACTIVE' as const };
    const [graded, sets, interactions, contraindications, doseLimits, allergyClasses, duplicateGroups] = await Promise.all([
      this.prisma.facilityProfile.findMany({ where: { allergyGrading: { not: 'CONFIRMED_SEVERE' } }, select: { facilityId: true, allergyGrading: true } }),
      this.prisma.ruleSet.findMany({ where: { status: 'ACTIVE' } }),
      this.prisma.drugInteraction.findMany({ where: active, include: withSet }),
      this.prisma.contraindication.findMany({ where: active, include: withSet }),
      this.prisma.doseLimitRule.findMany({ where: active, include: { ...withSet, drug: { select: { hptCode: true } } } }),
      this.prisma.allergyClassRule.findMany({ where: active, include: withSet }),
      this.prisma.duplicateGroupRule.findMany({ where: active, include: withSet }),
    ]);
    const sources: ReleaseSource[] = sets.map((s) => ({
      ruleSetId: s.id,
      kind: s.kind as RuleKind,
      name: s.name,
      source: s.source,
      version: s.version,
      tier: s.tier,
      approvedBy: s.approvedBy,
      approvedAt: s.approvedAt?.toISOString() ?? null,
    }));
    const unmanaged = (kind: RuleKind, rows: { ruleSetId: string | null }[]) =>
      rows.some((r) => !r.ruleSetId) ? [{ ruleSetId: null, kind, name: 'Rules entered before rule sets existed', ...UNMANAGED, approvedBy: null, approvedAt: null }] : [];
    sources.push(
      ...unmanaged('INTERACTION', interactions),
      ...unmanaged('CONTRAINDICATION', contraindications),
      ...unmanaged('DOSE_LIMIT', doseLimits),
      ...unmanaged('ALLERGY_CROSS_REACTIVITY', allergyClasses),
      ...unmanaged('DUPLICATE_GROUP', duplicateGroups),
    );
    return {
      version,
      policy: {
        majorInteractionBlocks: dssSettings().majorInteractionBlocks,
        allergyGrading: 'CONFIRMED_SEVERE',
        facilities: Object.fromEntries(graded.map((f) => [f.facilityId, { allergyGrading: f.allergyGrading }])),
      },
      sources,
      interactions: interactions.map((r) => ({
        ...row(r.id, r.ruleSet, r.externalRef, r.source),
        atcPrefixA: r.atcPrefixA,
        atcPrefixB: r.atcPrefixB,
        severity: r.severity,
        description: r.description,
        management: r.management,
      })),
      contraindications: contraindications.map((r) => ({
        ...row(r.id, r.ruleSet, r.externalRef),
        atcPrefix: r.atcPrefix,
        diagnosisSystem: r.diagnosisSystem,
        diagnosisPrefix: r.diagnosisPrefix,
        severity: r.severity,
        rationale: r.rationale,
      })),
      doseLimits: doseLimits.map((r) => ({
        ...row(r.id, r.ruleSet, r.externalRef),
        hptCode: r.drug?.hptCode ?? null,
        atcPrefix: r.atcPrefix,
        route: r.route,
        minAgeMonths: r.minAgeMonths,
        maxAgeMonths: r.maxAgeMonths,
        minWeightKg: num(r.minWeightKg) ?? null,
        maxWeightKg: num(r.maxWeightKg) ?? null,
        crClBelow: num(r.crClBelow) ?? null,
        hepaticImpairment: r.hepaticImpairment,
        doseUnit: r.doseUnit,
        perKg: r.perKg,
        maxSingleDose: num(r.maxSingleDose) ?? null,
        maxDailyDose: num(r.maxDailyDose) ?? null,
        severity: r.severity,
        note: r.note,
      })),
      allergyClasses: allergyClasses.map((r) => ({
        ...row(r.id, r.ruleSet, r.externalRef),
        classCode: r.classCode,
        className: r.className,
        relation: r.relation,
        atcPrefix: r.atcPrefix,
        crossName: r.crossName,
        note: r.note,
        terms: r.terms,
      })),
      duplicateGroups: duplicateGroups.map((r) => ({ ...row(r.id, r.ruleSet, r.externalRef), groupName: r.groupName, atcPrefix: r.atcPrefix, exempt: r.exempt })),
    };
  }

  /** What a release built now would hold, without saving it. */
  async preview() {
    const versions = (await this.prisma.knowledgeRelease.findMany({ select: { version: true } })).map((r) => r.version);
    const built = buildRelease(await this.releaseInput(nextReleaseVersion(versions, new Date())));
    const latest = await this.latestRecord();
    return {
      version: built.document.version,
      rowCounts: built.rowCounts,
      superseded: built.superseded,
      sources: built.document.sources,
      changedSinceLatest: !latest || !sameRules(latest.content, built.document),
      latestVersion: latest?.version ?? null,
    };
  }

  /**
   * Publishes a release of the active rules. Refuses when nothing changed since
   * the latest release, unless `force` (for example after withdrawing one).
   */
  async publish(actor: Actor, reason: string, opts: { force?: boolean } = {}) {
    for (let attempt = 0; ; attempt++) {
      const versions = (await this.prisma.knowledgeRelease.findMany({ select: { version: true } })).map((r) => r.version);
      const built = buildRelease(await this.releaseInput(nextReleaseVersion(versions, new Date())));
      const latest = await this.latestRecord();
      if (latest && !opts.force && sameRules(latest.content, built.document))
        throw new ConflictException(`Nothing has changed since release ${latest.version}. Activate or retire a rule set first, or publish with force.`);
      try {
        return await this.prisma.$transaction(async (tx) => {
          const rec = await tx.knowledgeRelease.create({
            data: {
              version: built.document.version,
              createdBy: actor.id,
              reason,
              ruleSetIds: built.document.sources.map((s) => s.ruleSetId).filter((id): id is string => !!id),
              rowCounts: built.rowCounts as unknown as Prisma.InputJsonValue,
              sha256: built.sha256,
              content: built.content,
            },
            omit: { content: true },
          });
          await this.audit.log(tx, actor, 'dss.knowledge.publish', 'KnowledgeRelease', rec.id, latest ? { version: latest.version, sha256: latest.sha256 } : undefined, {
            version: rec.version,
            sha256: rec.sha256,
            rowCounts: built.rowCounts,
            superseded: built.superseded.length,
            reason,
          });
          return { ...rec, superseded: built.superseded };
        });
      } catch (e) {
        // Two publishes at once picked the same version: try again with the next one.
        if (attempt < 2 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
  }

  /** Called after a rule set is activated or retired: publishes when DSS_KNOWLEDGE_PUBLISH is on. Never fails the activation. */
  async publishAfterRuleChange(actor: Actor, why: string) {
    if (!dssSettings().knowledgePublish) return null;
    try {
      return await this.publish(actor, why);
    } catch (e) {
      if (e instanceof ConflictException) return null;
      this.log.error(`Could not publish a knowledge release after "${why}": ${(e as Error).message}`);
      return null;
    }
  }

  list() {
    return this.prisma.knowledgeRelease.findMany({ orderBy: { createdAt: 'desc' }, take: 100, omit: { content: true } });
  }

  /** The newest published (not withdrawn) release. */
  private async latestRecord() {
    const all = await this.prisma.knowledgeRelease.findMany({ where: { status: 'PUBLISHED' }, select: { id: true, version: true } });
    if (!all.length) return null;
    const newest = all.sort((a, b) => compareReleaseVersions(b.version, a.version))[0]!;
    return this.prisma.knowledgeRelease.findUniqueOrThrow({ where: { id: newest.id } });
  }

  async latest() {
    const rec = await this.latestRecord();
    if (!rec) throw new NotFoundException('No knowledge release has been published yet.');
    return rec;
  }

  async get(version: string) {
    const rec = await this.prisma.knowledgeRelease.findUnique({ where: { version } });
    if (!rec) throw new NotFoundException(`Knowledge release ${version} not found.`);
    return rec;
  }

  /** Withdraws a release: CliniTrack stops being offered it as latest. The record and its content stay. */
  async withdraw(version: string, reason: string, actor: Actor) {
    const rec = await this.get(version);
    if (rec.status === 'WITHDRAWN') throw new ConflictException(`Release ${version} is already withdrawn.`);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.knowledgeRelease.update({ where: { id: rec.id }, data: { status: 'WITHDRAWN', withdrawnBy: actor.id, withdrawnAt: new Date() }, omit: { content: true } });
      await this.audit.log(tx, actor, 'dss.knowledge.withdraw', 'KnowledgeRelease', rec.id, { status: 'PUBLISHED' }, { status: 'WITHDRAWN', reason });
      return updated;
    });
  }
}

/** Whether a stored release holds the same rules as a new document (everything but the version). */
function sameRules(storedContent: string, doc: KnowledgeReleaseDocument): boolean {
  const stored = JSON.parse(storedContent) as KnowledgeReleaseDocument;
  const strip = (d: KnowledgeReleaseDocument) => canonicalJson({ ...d, version: '', sources: d.sources.map((s) => ({ ...s, approvedAt: null, approvedBy: null })) });
  return strip(stored) === strip(doc);
}
