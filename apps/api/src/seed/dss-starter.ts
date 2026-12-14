import { Prisma, PrismaClient } from '@prisma/client';
import type { RuleKind } from '../domain/content';
import {
  STARTER_SOURCE,
  STARTER_VERSION,
  starterAllergyClasses,
  starterContraindications,
  starterDoseLimits,
  starterDuplicateGroups,
  starterInteractions,
} from '../domain/dss-starter';

/**
 * Loads the starter medication knowledge (DSS build prompt §11) as ACTIVE rule
 * sets of tier STARTER: PharmTrack's sample rules merged with CliniTrack's
 * starter interactions, allergy classes and duplicate-therapy groups.
 *
 * FOR DEMOS AND TESTS ONLY: every set and row is marked "Starter, not for
 * clinical use". Any licensed, national or facility MTC rule set takes
 * precedence over it. Run with `npm run seed:dss -w apps/api`; running it
 * again changes nothing.
 *
 * The sample rules seed/sample-data.ts writes without a rule set are retired
 * here, because the starter sets now hold them.
 */
export const STARTER_ACTOR = 'seed:dss-starter';

export async function seedDssStarter(prisma: PrismaClient) {
  const created: { kind: RuleKind; ruleSetId: string; rows: number }[] = [];
  const sets: [RuleKind, string, unknown[]][] = [
    ['INTERACTION', 'Starter interactions', starterInteractions()],
    ['CONTRAINDICATION', 'Starter contraindications', starterContraindications()],
    ['DOSE_LIMIT', 'Starter dose limits', starterDoseLimits()],
    ['ALLERGY_CROSS_REACTIVITY', 'Starter allergy classes and cross-reactivity', starterAllergyClasses()],
    ['DUPLICATE_GROUP', 'Starter duplicate-therapy groups', starterDuplicateGroups()],
  ];
  await prisma.$transaction(async (tx) => {
    for (const [kind, name, rows] of sets) {
      if (await tx.ruleSet.findFirst({ where: { kind, source: STARTER_SOURCE, version: STARTER_VERSION, status: { not: 'RETIRED' } } })) continue;
      const set = await tx.ruleSet.create({
        data: {
          kind,
          name,
          source: STARTER_SOURCE,
          version: STARTER_VERSION,
          tier: 'STARTER',
          status: 'ACTIVE',
          notes: 'Demo content merged from PharmTrack samples and CliniTrack starter knowledge. Not for clinical use.',
          rowsTotal: rows.length,
          rowsFailed: 0,
          importedBy: STARTER_ACTOR,
          approvedBy: `${STARTER_ACTOR}:approval`,
          approvedAt: new Date(),
        },
      });
      const base = { status: 'ACTIVE' as const, ruleSetId: set.id };
      const data = rows.map((r) => ({ ...(r as object), ...base }));
      if (kind === 'INTERACTION') await tx.drugInteraction.createMany({ data: data as Prisma.DrugInteractionCreateManyInput[] });
      else if (kind === 'CONTRAINDICATION') await tx.contraindication.createMany({ data: data as Prisma.ContraindicationCreateManyInput[] });
      else if (kind === 'DOSE_LIMIT') await tx.doseLimitRule.createMany({ data: data as Prisma.DoseLimitRuleCreateManyInput[] });
      else if (kind === 'ALLERGY_CROSS_REACTIVITY') await tx.allergyClassRule.createMany({ data: data as Prisma.AllergyClassRuleCreateManyInput[] });
      else await tx.duplicateGroupRule.createMany({ data: data as Prisma.DuplicateGroupRuleCreateManyInput[] });
      created.push({ kind, ruleSetId: set.id, rows: rows.length });
      await tx.auditLog.create({ data: { actorId: STARTER_ACTOR, actorRole: 'SYSTEM', action: 'ruleset.seed-starter', entityType: 'RuleSet', entityId: set.id, after: { kind, rows: rows.length } } });
    }
    if (created.length) {
      // The unmanaged sample rows are now in the starter sets.
      await tx.drugInteraction.updateMany({ where: { ruleSetId: null, status: 'ACTIVE', atcPrefixA: 'B01AA', atcPrefixB: 'M01A' }, data: { status: 'RETIRED' } });
      await tx.contraindication.updateMany({ where: { ruleSetId: null, status: 'ACTIVE', atcPrefix: 'M01A', diagnosisPrefix: 'K25' }, data: { status: 'RETIRED' } });
      await tx.doseLimitRule.updateMany({ where: { ruleSetId: null, status: 'ACTIVE', atcPrefix: 'N02BE01', drugId: null, maxDailyDose: 4000 }, data: { status: 'RETIRED' } });
    }
  });
  return created;
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedDssStarter(prisma)
    .then((c) => console.log(c.length ? `Starter knowledge loaded: ${c.map((x) => `${x.kind} ${x.rows}`).join(', ')}.` : 'Starter knowledge already loaded.'))
    .finally(() => prisma.$disconnect());
}
