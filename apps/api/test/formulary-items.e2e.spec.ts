/**
 * The formulary from SupplyTrack's items and CliniTrack's codes, against small
 * local stand-ins for both (same answers as their real endpoints).
 * Opt-in like flow.e2e.spec.ts: runs only with E2E_DATABASE_URL and TRUNCATES it.
 */
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { FormularyItemsService } from '../src/formulary/formulary-items.service';
import { Role } from '../src/common/auth';
import { seedSampleData } from '../src/seed/sample-data';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
const as = (role: string) => ({ 'x-user-id': 'u-pharm-1', 'x-user-roles': role, 'x-facility-id': 'FAC-1' });
const PHARMACIST = as('PHARMACIST');

const supplyItem = (itemCode: string, name: string, g: object, more = {}): any => ({
  itemCode, name, brandName: null, manufacturer: null, unit: 'Tablet', packSize: '100', category: 'Drugs', isActive: true, isControlled: false, hptCode: null,
  generic: { innName: 'Paracetamol', strength: '500 mg', dosageForm: 'Tablet', route: 'Oral', atcCode: 'N02BE01', controlledSchedule: 'NONE', ...g }, ...more,
});
const medicine = (code: string, name: string, more = {}): any => ({ code, name, unit: 'tablet', active: true, hptCode: null, genericHptCode: null, atcCode: null, strength: null, form: null, route: null, supplyItemCode: null, ...more });

run('formulary from SupplyTrack items', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let supply: Server;
  let clini: Server;
  let items: any[];
  let medicines: any[];
  let supplyStatus = 200;
  const savedEnv = { ...process.env };
  const serve = (answer: (url: URL, h: Record<string, unknown>) => [number, unknown]) => {
    const s = createServer((req, res) => {
      const [status, body] = answer(new URL(req.url!, 'http://x'), req.headers);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    return new Promise<Server>((ok) => s.listen(0, '127.0.0.1', () => ok(s)));
  };
  const base = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/v1`;

  beforeAll(async () => {
    supply = await serve((url, h) => {
      if (h['x-api-key'] !== 'silp_key') return [401, { message: 'Invalid API key' }];
      if (supplyStatus !== 200 || url.pathname !== '/api/v1/integration/hmis/items') return [supplyStatus === 200 ? 404 : supplyStatus, { message: 'no' }];
      const [page, size] = [Number(url.searchParams.get('page')), Number(url.searchParams.get('pageSize'))];
      return [200, { items: items.slice((page - 1) * size, page * size), total: items.length, page, pageSize: size }];
    });
    clini = await serve((url, h) => (h.authorization !== 'Bearer ct-key' ? [401, {}] : url.pathname === '/api/v1/integration/inbound/pharmtrack/medicines' ? [200, { medicines }] : [404, {}]));
    Object.assign(process.env, { JOBS_ENABLED: 'false', SUPPLYTRACK_PROTOCOL: 'hmis-api', SUPPLYTRACK_BASE_URL: base(supply), SUPPLYTRACK_API_KEY: 'silp_key', CLINITRACK_PROTOCOL: 'synergyone', CLINITRACK_BASE_URL: base(clini), CLINITRACK_TOKEN: 'ct-key', CLINITRACK_MESSAGES_TOKEN: 'clinitrack-to-pharmtrack', CLINITRACK_STORES: '{"*":"STORE-1"}' });

    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);
    await prisma.hptCode.createMany({ data: [{ code: 'GE20001', description: 'Ibuprofen 200 mg Oral Tablet', release: 'T' }, { code: 'GE20002', description: 'Morphine 30 mg Oral Tablet', release: 'T' }] });

    items = [
      supplyItem('ITM-PCM-A', 'Panadol 500 mg', {}, { brandName: 'Panadol' }),
      supplyItem('ITM-PCM-B', 'Curamol 500 mg', {}, { brandName: 'Curamol', hptCode: 'GE10177' }),
      supplyItem('ITM-IBU', 'Brufen 200 mg', { innName: 'Ibuprofen', strength: '200 mg', atcCode: 'M01AE01' }, { brandName: 'Brufen' }),
      supplyItem('ITM-IBU2', 'Ibumex 200 mg', { innName: 'Ibuprofen', strength: '200 mg' }, { brandName: 'Ibumex', hptCode: 'GE20001' }),
      supplyItem('ITM-WRONG', 'Paracetamol 1 g', { strength: '1 g' }, { hptCode: 'GE10177' }),
      supplyItem('ITM-MOR', 'Morphine 30 mg', { innName: 'Morphine', strength: '30 mg', atcCode: 'N02AA01' }, { isControlled: true }),
      supplyItem('ITM-MET', 'Metformin 500 mg', { innName: 'Metformin', atcCode: 'A10BA02' }),
      supplyItem('ITM-AMOX', 'Amoxil 500 mg', { innName: 'Amoxicillin', dosageForm: 'Capsule', atcCode: 'J01CA04' }),
      supplyItem('ITM-OLD', 'Old ibuprofen', { innName: 'Ibuprofen', strength: '200 mg' }, { isActive: false, hptCode: 'GE20001' }),
    ];
    medicines = [
      medicine('DRG-PCM', 'Paracetamol 500 mg tablet', { hptCode: 'GE10177', atcCode: 'N02BE01', supplyItemCode: 'ITM-PCM-A' }),
      medicine('ITM-IBU', 'Ibuprofen 200 mg tablet', { genericHptCode: 'GE20001', atcCode: 'M01AE01' }),
      medicine('ITM-MOR', 'Morphine 30 mg tablet', { hptCode: 'GE20002', atcCode: 'N02AA01' }),
      medicine('DRG-AMOX', 'Amoxicillin 500 mg Oral Capsule', { hptCode: 'GE10160', atcCode: 'J01CA04', form: 'capsule', route: 'oral' }),
      medicine('DRG-MET', 'Metformin 500 mg tablet', { hptCode: 'GE10002' }),
    ];

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => {
    process.env = savedEnv;
    await app?.close();
    await prisma?.$disconnect();
    supply?.close();
    clini?.close();
  });

  const api = () => request(app.getHttpServer());
  const get = async (path: string) => (await api().get(`/api/v1/formulary/${path}`).set(PHARMACIST).expect(200)).body;
  const put = (code: string, body: object) => api().put(`/api/v1/formulary/items/${code}`).set(PHARMACIST).send(body);
  const pull = async () => (await app.get(FormularyItemsService).start({ id: 'u-pharm-1', roles: [Role.PHARMACIST] })).done;
  const one = (code: string) => prisma.formularyItem.findUniqueOrThrow({ where: { internalCode: code } });

  it('is pulled by a pharmacist only', async () => {
    await api().post('/api/v1/formulary/items/pull').set(as('STORE_KEEPER')).expect(403);
    await api().put('/api/v1/formulary/items/X').set(as('STORE_KEEPER')).send({ leftOut: true }).expect(403);
    await api().get('/api/v1/formulary/items').set(as('STORE_KEEPER')).expect(200);
    await api().get('/api/v1/formulary/items').set(as('PRESCRIBER')).expect(403);
  });

  it('keeps the item code as internal code and takes the codes from CliniTrack', async () => {
    await api().post('/api/v1/formulary/items/pull').set(PHARMACIST).expect(202);
    for (let i = 0; i < 50 && (await get('items')).pull.status === 'RUNNING'; i++) await new Promise((r) => setTimeout(r, 100));
    const list = await get('items');
    expect(list).toMatchObject({ notReady: null, pull: { status: 'DONE', counts: { items: 9, added: 9, drugsAdded: 1 } }, counts: { IN_FORMULARY: 5, INCOMPLETE: 2, UNMATCHED: 1, LEFT_OUT: 0, INACTIVE: 1 } });

    // Two brands of a generic are one drug; the one already here is used, not repeated.
    const pcm = (await get('drugs?q=itm-pcm-b'))[0];
    expect(pcm).toMatchObject({ hptCode: 'GE10177', atcCode: 'N02BE01', version: 1, internalCodes: ['ITM-PCM-A', 'ITM-PCM-B'] });
    expect(await one('ITM-PCM-A')).toMatchObject({ matchedBy: 'LINK', clinitrackCode: 'DRG-PCM', drugId: pcm.id });
    expect(await one('ITM-PCM-B')).toMatchObject({ matchedBy: 'HPT', drugId: pcm.id });
    expect(await one('ITM-AMOX')).toMatchObject({ matchedBy: 'ATC', clinitrackCode: 'DRG-AMOX', hptCode: 'GE10160', status: 'IN_FORMULARY' });

    // A new one is added with every brand, and its first version.
    const ibu = await get('drugs/by-hpt/GE20001');
    expect(ibu).toMatchObject({ genericName: 'Ibuprofen', strength: '200 mg', dosageForm: 'TABLET', route: 'ORAL', packSize: 100, atcCode: 'M01AE01', brandNames: ['Brufen', 'Ibumex'], internalCodes: ['ITM-IBU', 'ITM-IBU2', 'ITM-OLD'] });
    expect(await prisma.drugVersion.count({ where: { drugId: ibu.id } })).toBe(1);
  });

  it('keeps out what would be the wrong drug or is not complete, and says why', async () => {
    expect(await one('ITM-WRONG')).toMatchObject({ status: 'INCOMPLETE', drugId: null, note: expect.stringContaining('Strength differs: HPT GE10177 is Paracetamol 500 mg Oral Tablet') });
    expect(await one('ITM-MOR')).toMatchObject({ status: 'INCOMPLETE', note: expect.stringContaining('no schedule') });
    expect(await prisma.drug.count({ where: { hptCode: 'GE20002' } })).toBe(0);
    const met = (await get('items?show=UNMATCHED')).items;
    expect(met).toMatchObject([{ internalCode: 'ITM-MET', suggestions: [{ code: 'DRG-MET' }] }]);
  });

  it('lets a pharmacist choose the medicine, and keeps the choice', async () => {
    await put('ITM-MET', { clinitrackCode: 'NOPE' }).expect(400);
    await put('ITM-MET', { clinitrackCode: 'DRG-MET', leftOut: true }).expect(400);
    expect((await put('ITM-MET', { clinitrackCode: 'DRG-MET' }).expect(200)).body).toMatchObject({ status: 'INCOMPLETE', matchedBy: 'PERSON', chosenBy: 'u-pharm-1', hptCode: 'GE10002', note: expect.stringContaining('no ATC code in CliniTrack. SupplyTrack has ATC A10BA02') });
    medicines[4].atcCode = 'A10BA02';
    await pull();
    expect(await one('ITM-MET')).toMatchObject({ status: 'IN_FORMULARY', matchedBy: 'PERSON', atcCode: 'A10BA02', note: null });
    expect(await prisma.auditLog.findFirst({ where: { action: 'formulary-item.set' } })).toMatchObject({ actorId: 'u-pharm-1', entityId: 'ITM-MET' });
    expect((await get('items/medicines?q=metf 500'))).toMatchObject([{ code: 'DRG-MET', atcCode: 'A10BA02' }]);

    expect((await put('ITM-WRONG', { leftOut: true }).expect(200)).body).toMatchObject({ status: 'LEFT_OUT', drugId: null });
    await pull();
    expect((await one('ITM-WRONG')).status).toBe('LEFT_OUT');
    expect((await put('ITM-WRONG', {}).expect(200)).body).toMatchObject({ status: 'INCOMPLETE', matchedBy: 'HPT' });
  });

  it('changes nothing on a drug when CliniTrack disagrees, and says so', async () => {
    medicines[0].atcCode = 'N02BE51';
    await pull();
    expect(await one('ITM-PCM-A')).toMatchObject({ status: 'IN_FORMULARY', atcCode: 'N02BE51', note: 'The ATC code is N02BE01 here and N02BE51 in CliniTrack.' });
    expect(await get('drugs/by-hpt/GE10177')).toMatchObject({ atcCode: 'N02BE01', version: 1 });
    medicines[0].atcCode = 'N02BE01';
  });

  it('follows SupplyTrack: a code not loaded here, an item renamed, one taken off', async () => {
    items[0].name = 'Panadol tablets';
    items[3].hptCode = 'GE99999';
    medicines.push(medicine('DRG-NEW', 'New 200 mg', { hptCode: 'GE99999', atcCode: 'M01AE01' }));
    const [gone] = items.splice(1, 1);
    await pull();
    expect((await one('ITM-PCM-A')).name).toBe('Panadol tablets');
    expect(await one('ITM-IBU2')).toMatchObject({ status: 'INCOMPLETE', drugId: null, note: expect.stringContaining('GE99999 is not in the imported PPB HPT code set. Load it under Clinical content') });
    expect((await one('ITM-PCM-B')).listed).toBe(false);
    expect((await get('drugs/by-hpt/GE10177')).internalCodes).toEqual(['ITM-PCM-A']);
    items.splice(1, 0, gone);
    await pull();
    expect((await one('ITM-PCM-B')).listed).toBe(true);
  });

  it('changes nothing when either system cannot be read', async () => {
    const before = await prisma.formularyItem.findMany({ orderBy: { internalCode: 'asc' } });
    const kept = items;
    items = [];
    await pull();
    expect((await get('items')).pull).toMatchObject({ status: 'FAILED', error: 'SupplyTrack listed no pharmaceutical items, so nothing was changed.' });
    items = kept;
    supplyStatus = 404;
    await pull();
    expect((await get('items')).pull.error).toContain('it needs updating');
    supplyStatus = 200;
    process.env.CLINITRACK_TOKEN = 'wrong';
    await pull();
    expect((await get('items')).pull.error).toContain("CliniTrack refused PharmTrack's key");
    process.env.CLINITRACK_TOKEN = 'ct-key';
    expect(await prisma.formularyItem.findMany({ orderBy: { internalCode: 'asc' } })).toEqual(before);
    process.env.CLINITRACK_PROTOCOL = 'pharmtrack-v1';
    await api().post('/api/v1/formulary/items/pull').set(PHARMACIST).expect(400);
    process.env.CLINITRACK_PROTOCOL = 'synergyone';
  });

  it('looks ATC codes up by name or code for the forms, and drugs by brand or part of the HPT code', async () => {
    expect(await get('atc?q=penicillins')).toMatchObject([{ code: 'J01C', level: 3 }, { code: 'J01CA', level: 4 }]);
    expect(await get('atc?q=j01ca&level=5')).toEqual([{ code: 'J01CA04', name: 'amoxicillin', level: 5 }]);
    expect(await get('atc?q=%20')).toEqual([]);
    await api().get('/api/v1/formulary/atc?q=a&level=6').set(PHARMACIST).expect(400);
    expect((await get('drugs?q=panad')).map((d: any) => d.hptCode)).toEqual(['GE10177']);
    expect((await get('drugs?q=ge1017')).map((d: any) => d.hptCode)).toEqual(['GE10177']);
  });

  it('runs one pull at a time', async () => {
    const results = await Promise.allSettled([pull(), pull()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const running = await prisma.formularyPull.create({ data: { status: 'RUNNING', startedBy: 'x' } });
    await put('ITM-MET', {}).expect(409);
    await prisma.formularyPull.update({ where: { id: running.id }, data: { startedAt: new Date(Date.now() - 3_600_000) } });
    await pull();
    expect(await prisma.formularyPull.findUnique({ where: { id: running.id } })).toMatchObject({ status: 'FAILED' });
  });
});
