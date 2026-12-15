/**
 * DSS phase 1 (shared foundations) against a real PostgreSQL database:
 * starter knowledge, knowledge releases and their pull API, new rule kinds
 * through the rule-set importer, and the shared alert keys on a live check.
 * Opt-in like flow.e2e.spec.ts: runs only with E2E_DATABASE_URL and TRUNCATES it.
 *
 * The starter knowledge is demo content, not clinical guidance.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { verifyRelease } from '../src/domain/knowledge-release';
import { ClinitrackClient } from '../src/integrations/clinitrack.client';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { seedDssStarter } from '../src/seed/dss-starter';
import { seedSampleData } from '../src/seed/sample-data';
import { contractErrors } from './contracts';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

const H = (roles: string, user: string) => ({ 'x-user-id': user, 'x-user-roles': roles, 'x-facility-id': 'FAC-1' });
const PHARM_A = H('PHARMACIST', 'u-pharm-a');
const PHARM_B = H('PHARMACIST', 'u-pharm-b');
const CLINITRACK = H('SYSTEM', 'clinitrack');
const PRESCRIBER = H('PRESCRIBER', 'dr-1');

run('DSS shared foundations end-to-end', () => {
  let app: INestApplication;
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupplyTrackClient).useValue({})
      .overrideProvider(ClinitrackClient).useValue({ deliverEvent: async () => ({}) })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    delete process.env.DSS_KNOWLEDGE_PUBLISH;
    await app?.close();
    await prisma?.$disconnect();
  });

  const api = () => request(app.getHttpServer());
  const check = (items: { hptCode: string }[], patientId = 'PAT-DSS') =>
    api()
      .post('/api/v1/safety/check')
      .set(PRESCRIBER)
      .send({ patientId, context: { ageMonths: 480, weightKg: 70 }, items: items.map((i, n) => ({ ref: `r${n}`, ...i, dose: 1, doseUnit: 'mg', frequencyPerDay: 1, route: 'ORAL' })) })
      .expect(200);

  it('has no release before one is published', async () => {
    await api().get('/api/v1/dss/knowledge/releases/latest').set(CLINITRACK).expect(404);
    expect((await api().get('/api/v1/dss/knowledge/releases').set(PHARM_A).expect(200)).body).toEqual([]);
  });

  it('keys live-check alerts in the format shared with CliniTrack, naming the rule source', async () => {
    const r = await check([{ hptCode: 'GE10586' }, { hptCode: 'GE10403' }]);
    const ddi = r.body.alerts.find((a: { type: string }) => a.type === 'INTERACTION');
    expect(ddi).toMatchObject({ key: 'INTERACTION:GE10403+GE10586', severity: 'WARNING', evidence: { source: expect.stringMatching(/before sources/) } });
  });

  it('loads the starter knowledge once, and the sample rules move into it', async () => {
    const first = await seedDssStarter(prisma);
    expect(first.map((c) => c.kind).sort()).toEqual(['ALLERGY_CROSS_REACTIVITY', 'CONTRAINDICATION', 'DOSE_LIMIT', 'DUPLICATE_GROUP', 'INTERACTION']);
    expect(await seedDssStarter(prisma)).toEqual([]);
    const sets = (await api().get('/api/v1/content/rule-sets?status=ACTIVE').set(PHARM_A).expect(200)).body;
    expect(sets.ruleSets.every((s: { tier: string; source: string }) => s.tier === 'STARTER' && /not for clinical use/.test(s.source))).toBe(true);
    expect(sets.unmanaged).toEqual({ INTERACTION: 0, CONTRAINDICATION: 0, DOSE_LIMIT: 0, ALLERGY_CROSS_REACTIVITY: 0, DUPLICATE_GROUP: 0 });

    // Warfarin + ibuprofen now comes from the starter row, which names its reference.
    const r = await check([{ hptCode: 'GE10586' }, { hptCode: 'GE10403' }]);
    expect(r.body.alerts.find((a: { type: string }) => a.type === 'INTERACTION').evidence).toMatchObject({ source: expect.stringMatching(/^Starter, not for clinical use: Warfarin prescribing information/), version: '2026.12-starter' });
  });

  it('applies the merged allergy classes on a live check', async () => {
    const amox = await prisma.drug.findUniqueOrThrow({ where: { hptCode: 'GE10160' } });
    await prisma.allergy.create({ data: { patientId: 'PAT-ALG', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', severity: 'SEVERE', verificationStatus: 'CONFIRMED', recordedBy: 'u', source: 'PHARMTRACK' } });
    const r = await check([{ hptCode: amox.hptCode }], 'PAT-ALG');
    expect(r.body.alerts).toEqual([expect.objectContaining({ type: 'ALLERGY', severity: 'HARD_STOP', key: expect.stringMatching(/^ALLERGY:[0-9a-f-]+:GE10160$/) })]);
    expect(r.body.canSign).toBe(false);
  });

  it('grades allergies by the facility setting', async () => {
    await prisma.allergy.create({ data: { patientId: 'PAT-MILD', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', severity: 'MILD', verificationStatus: 'UNCONFIRMED', recordedBy: 'u', source: 'PHARMTRACK' } });
    const grade = () =>
      api()
        .post('/api/v1/safety/check')
        .set(PRESCRIBER)
        .send({ patientId: 'PAT-MILD', facilityId: 'FAC-1', context: {}, items: [{ ref: 'r0', hptCode: 'GE10160', dose: 1, doseUnit: 'mg', frequencyPerDay: 1, route: 'ORAL' }] })
        .expect(200)
        .then((r) => r.body.alerts.find((a: { type: string }) => a.type === 'ALLERGY').severity);
    expect(await grade()).toBe('WARNING');
    const ADMIN = H('ADMINISTRATOR', 'u-admin');
    await api().put('/api/v1/facilities/FAC-1/profile').set(ADMIN).send({ name: 'Clinic', allergyGrading: 'SOMETIMES' }).expect(400);
    await api().put('/api/v1/facilities/FAC-1/profile').set(ADMIN).send({ name: 'Clinic', allergyGrading: 'ANY_MATCH' }).expect(200);
    expect(await grade()).toBe('HARD_STOP');
    const preview = (await api().get('/api/v1/dss/knowledge/releases/preview').set(PHARM_A).expect(200)).body;
    expect(preview.changedSinceLatest).toBe(true);
    await api().put('/api/v1/facilities/FAC-1/profile').set(ADMIN).send({ name: 'Clinic', allergyGrading: 'CONFIRMED_SEVERE' }).expect(200);
    expect(await grade()).toBe('WARNING');
  });

  let latest: { version: string; sha256: string };

  it('previews and publishes a release; nothing new means 409', async () => {
    const preview = (await api().get('/api/v1/dss/knowledge/releases/preview').set(PHARM_A).expect(200)).body;
    expect(preview).toMatchObject({ version: expect.stringMatching(/^\d{4}\.\d{2}\.1$/), changedSinceLatest: true, latestVersion: null });
    expect(preview.rowCounts.INTERACTION).toBeGreaterThanOrEqual(16);

    await api().post('/api/v1/dss/knowledge/releases').set(PRESCRIBER).send({ reason: 'First release' }).expect(403);
    await api().post('/api/v1/dss/knowledge/releases').set(PHARM_A).send({ reason: 'no' }).expect(400);
    const pub = (await api().post('/api/v1/dss/knowledge/releases').set(PHARM_A).send({ reason: 'First demo release' }).expect(201)).body;
    expect(pub).toMatchObject({ version: preview.version, status: 'PUBLISHED', createdBy: 'u-pharm-a', rowCounts: preview.rowCounts });
    expect(pub.content).toBeUndefined();
    latest = pub;

    await api().post('/api/v1/dss/knowledge/releases').set(PHARM_B).send({ reason: 'Again, nothing changed' }).expect(409);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'dss.knowledge.publish', entityId: pub.id } });
    expect(audit?.after).toMatchObject({ version: pub.version, sha256: pub.sha256 });
  });

  it('serves the release to CliniTrack as canonical JSON with its sha256 as ETag', async () => {
    const res = await api().get('/api/v1/dss/knowledge/releases/latest').set(CLINITRACK).buffer(true).parse((r, cb) => {
      let data = '';
      r.on('data', (c: Buffer) => (data += c.toString('utf8')));
      r.on('end', () => cb(null, data));
    }).expect(200);
    const body = res.body as string;
    expect(res.headers['etag']).toBe(`"${latest.sha256}"`);
    expect(res.headers['x-knowledge-release-version']).toBe(latest.version);
    expect(createHash('sha256').update(body, 'utf8').digest('hex')).toBe(latest.sha256);
    expect(verifyRelease(body, latest.sha256)).toEqual([]);
    expect(contractErrors('knowledge.release', JSON.parse(body))).toEqual([]);
    const doc = JSON.parse(body);
    expect(doc.sources.length).toBe(5);
    expect(doc.policy).toEqual({ majorInteractionBlocks: false, allergyGrading: 'CONFIRMED_SEVERE', facilities: {} });
    expect(doc.allergyClasses.find((c: { classCode: string; relation: string }) => c.classCode === 'PENICILLINS' && c.relation === 'CROSS_REACTIVE')).toBeTruthy();

    await api().get('/api/v1/dss/knowledge/releases/latest').set(CLINITRACK).set('If-None-Match', `"${latest.sha256}"`).expect(304);
    await api().get(`/api/v1/dss/knowledge/releases/${latest.version}`).set(CLINITRACK).expect(200);
    await api().get('/api/v1/dss/knowledge/releases/2099.01.1').set(CLINITRACK).expect(404);
    await api().get('/api/v1/dss/knowledge/releases/not-a-version').set(CLINITRACK).expect(400);
    await api().get('/api/v1/dss/knowledge/releases/latest').set(PRESCRIBER).expect(403);
  });

  it('imports a facility MTC allergy-class set, and activation publishes a release when DSS_KNOWLEDGE_PUBLISH is on', async () => {
    const csv = 'class_code,class_name,relation,atc,cross_name,note,terms,ref\nPENICILLINS,Penicillins,CROSS_REACTIVE,J01DH,carbapenems,MTC: avoid carbapenems after a severe penicillin reaction.,,MTC-7\n';
    const dry = (await api().post('/api/v1/content/rule-sets/import').set(PHARM_A).send({ kind: 'ALLERGY_CROSS_REACTIVITY', name: 'MTC allergy classes', source: 'Facility MTC', version: '2026-12', tier: 'FACILITY_MTC', csv, dryRun: true }).expect(201)).body;
    // J01DH was not in the sample ATC set: the importer checks codes as for other rule kinds.
    expect(dry.errors).toEqual([{ line: 2, message: 'ATC J01DH is not in the loaded WHO ATC code set' }]);
    await prisma.atcCode.createMany({ data: [{ code: 'J01D', level: 3, name: 'Other beta-lactam antibacterials', parentCode: 'J01', release: 'TEST' }, { code: 'J01DH', level: 4, name: 'Carbapenems', parentCode: 'J01D', release: 'TEST' }] });
    const imp = (await api().post('/api/v1/content/rule-sets/import').set(PHARM_A).send({ kind: 'ALLERGY_CROSS_REACTIVITY', name: 'MTC allergy classes', source: 'Facility MTC', version: '2026-12', tier: 'FACILITY_MTC', csv }).expect(201)).body;
    expect(imp.ruleSet).toMatchObject({ status: 'DRAFT', tier: 'FACILITY_MTC' });

    process.env.DSS_KNOWLEDGE_PUBLISH = 'on';
    await api().post(`/api/v1/content/rule-sets/${imp.ruleSet.id}/activate`).set(PHARM_A).expect(403);
    const act = (await api().post(`/api/v1/content/rule-sets/${imp.ruleSet.id}/activate`).set(PHARM_B).expect(201)).body;
    expect(act.knowledgeRelease).toMatchObject({ version: expect.stringMatching(/\.2$/) });

    const doc = JSON.parse((await api().get('/api/v1/dss/knowledge/releases/latest').set(CLINITRACK).expect(200)).text);
    // The MTC row replaces the starter row for the same class and prefix (precedence).
    const rows = doc.allergyClasses.filter((c: { classCode: string; atcPrefix: string; relation: string }) => c.classCode === 'PENICILLINS' && c.atcPrefix === 'J01DH');
    expect(rows).toEqual([expect.objectContaining({ tier: 'FACILITY_MTC', source: 'Facility MTC', note: 'MTC: avoid carbapenems after a severe penicillin reaction.', externalRef: 'MTC-7' })]);

    const exported = await api().get(`/api/v1/content/rule-sets/${imp.ruleSet.id}/export`).set(PHARM_A).expect(200);
    expect(exported.text).toContain('PENICILLINS,Penicillins,CROSS_REACTIVE,J01DH,carbapenems');
    delete process.env.DSS_KNOWLEDGE_PUBLISH;
  });

  it('withdraws a release; latest falls back to the one before', async () => {
    const list = (await api().get('/api/v1/dss/knowledge/releases').set(PHARM_A).expect(200)).body;
    expect(list).toHaveLength(2);
    const newest = list[0].version;
    await api().post(`/api/v1/dss/knowledge/releases/${newest}/withdraw`).set(PHARM_A).send({ reason: 'Wrong file' }).expect(200);
    await api().post(`/api/v1/dss/knowledge/releases/${newest}/withdraw`).set(PHARM_A).send({ reason: 'Wrong file' }).expect(409);
    const res = await api().get('/api/v1/dss/knowledge/releases/latest').set(CLINITRACK).expect(200);
    expect(res.headers['x-knowledge-release-version']).toBe(latest.version);
    // A withdrawn release can still be read by version, for rollback and audit.
    const old = await api().get(`/api/v1/dss/knowledge/releases/${newest}`).set(CLINITRACK).expect(200);
    expect(old.headers['x-knowledge-release-status']).toBe('WITHDRAWN');
  });
});
