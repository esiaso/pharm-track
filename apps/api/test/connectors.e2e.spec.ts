/**
 * Administration > Connectors: CliniTrack and SupplyTrack set up, tested and
 * switched from PharmTrack, against small local stand-ins for both.
 * Opt-in like flow.e2e.spec.ts: runs only with E2E_DATABASE_URL and TRUNCATES it.
 */
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ConnectorsService } from '../src/integrations/connectors/connectors.service';
import { OutboxService } from '../src/integrations/outbox.service';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { seedSampleData } from '../src/seed/sample-data';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
const ADMIN = { 'x-user-id': 'admin-1', 'x-user-roles': 'ADMINISTRATOR', 'x-facility-id': 'FAC-1' };
const PHARMACIST = { 'x-user-id': 'u-pharm-1', 'x-user-roles': 'PHARMACIST', 'x-facility-id': 'FAC-1' };
const API_KEY = 'silp_the-right-key';
const CT_KEY = 'pharmtrack-to-clinitrack-01';
const CT_IN = 'clinitrack-to-pharmtrack-01';

type Seen = { method?: string; url?: string; headers: IncomingMessage['headers'] };
function standIn(answer: (r: Seen) => [number, unknown]): Promise<{ server: Server; base: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const r = { method: req.method, url: req.url, headers: req.headers };
    seen.push(r);
    const [status, body] = answer(r);
    req.resume().on('end', () => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1` })));
}

run('connectors', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let supply: Awaited<ReturnType<typeof standIn>>;
  let clini: Awaited<ReturnType<typeof standIn>>;
  let other: Awaited<ReturnType<typeof standIn>>;
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    supply = await standIn((r) =>
      r.headers['x-api-key'] !== API_KEY
        ? [401, { message: 'Invalid API key' }]
        : r.url?.endsWith('/integration/hmis/stores')
          ? [200, [{ code: 'STORE-1', hmisLocationCodes: [] }, { code: 'MAIN', hmisLocationCodes: ['STORE-IPD'] }]]
          : [200, { batches: [{ batchNumber: 'B1', expiryDate: '2028-01-31', quantityAvailable: 5 }] }],
    );
    clini = await standIn((r) =>
      r.headers.authorization !== `Bearer ${CT_KEY}`
        ? [401, { message: 'Bad or missing companion token' }]
        : r.method === 'POST'
          ? [200, { status: 'processed' }]
          : r.url?.includes('/DEMO/')
            ? [400, { message: 'Marezi eQMS is off at this facility' }]
            : [404, { message: 'Facility KSM is not known to CliniTrack' }],
    );
    other = await standIn(() => [200, {}]);
    for (const k of ['CLINITRACK_PROTOCOL', 'CLINITRACK_BASE_URL', 'CLINITRACK_TOKEN', 'CLINITRACK_MESSAGES_TOKEN', 'SUPPLYTRACK_BASE_URL', 'SUPPLYTRACK_API_KEY', 'SUPPLYTRACK_EVENTS_TOKEN', 'CONNECTOR_SECRETS_KEY']) delete process.env[k];
    Object.assign(process.env, { SUPPLYTRACK_PROTOCOL: 'hmis-api', SUPPLYTRACK_BASE_URL: supply.base, SUPPLYTRACK_API_KEY: 'silp_server-key', JOBS_ENABLED: 'false' });

    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);
    await prisma.facility.create({ data: { id: 'FAC-1', name: 'Demo', hmisConnector: 'CLINITRACK_SYNERGYONE', hmisFacilityCode: 'DEMO', pharmacies: { create: [{ id: 'STORE-1', name: 'OPD', isDefault: true }, { id: 'STORE-IPD', name: 'IPD' }] } } });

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
    for (const s of [supply, clini, other]) s?.server.close();
  });

  const api = () => request(app.getHttpServer());
  const put = (s: string, body: object) => api().put(`/api/v1/connectors/${s}`).set(ADMIN).send(body);
  const of = (body: any, s: string) => body.connectors.find((c: any) => c.system === s);
  const events = (token: string) =>
    api().post('/api/v1/integrations/supplytrack/events').set('authorization', `Bearer ${token}`).send({ type: 'stock.low', payload: { storeId: 'STORE-1', hptCode: 'GE10002', quantity: 3 } });

  it('is for system administrators only', async () => {
    await api().get('/api/v1/connectors').set(PHARMACIST).expect(403);
    await api().put('/api/v1/connectors/supplytrack').set(PHARMACIST).send({ protocol: 'hmis-api', baseUrl: supply.base }).expect(403);
    await api().post('/api/v1/connectors/supplytrack/test').set(PHARMACIST).expect(403);
  });

  it('shows the server settings until something is saved, never a key', async () => {
    const res = await api().get('/api/v1/connectors').set(ADMIN).expect(200);
    expect(of(res.body, 'SUPPLYTRACK')).toMatchObject({ source: 'server', protocol: 'hmis-api', baseUrl: supply.base, secret: 'server', inboundSecret: null, lastCheck: null });
    expect(of(res.body, 'CLINITRACK')).toMatchObject({ source: null, baseUrl: '' });
    expect(JSON.stringify(res.body)).not.toContain('silp_server-key');
    await api().post('/api/v1/connectors/clinitrack/test').set(ADMIN).expect(400);
  });

  it('says the key is refused, tries a typed one without saving it, then saves it encrypted', async () => {
    const bad = await api().post('/api/v1/connectors/supplytrack/test').set(ADMIN).expect(200);
    expect(bad.body).toMatchObject({ status: 'FAILED', steps: [{ name: 'Address', ok: true }, { name: 'Key', ok: false }] });

    const typed = { protocol: 'hmis-api', baseUrl: `${supply.base}/`, secret: API_KEY };
    const tried = await api().post('/api/v1/connectors/supplytrack/try').set(ADMIN).send(typed).expect(200);
    expect(tried.body).toMatchObject({ status: 'OK', steps: [{ ok: true }, { ok: true }, { name: 'Stores', ok: true }] });
    expect(await prisma.integrationConnector.count()).toBe(0);

    const res = await put('supplytrack', { ...typed, inboundSecret: 'supplytrack-events-01' }).expect(200);
    expect(of(res.body, 'SUPPLYTRACK')).toMatchObject({ source: 'saved', baseUrl: supply.base, secret: 'saved', inboundSecret: 'saved', updatedBy: 'admin-1', lastCheck: null });
    const everywhere = JSON.stringify([res.body, await prisma.integrationConnector.findMany(), await prisma.auditLog.findMany()]);
    expect(everywhere).not.toContain(API_KEY);
    expect(everywhere).not.toContain('supplytrack-events-01');
    expect(await prisma.auditLog.findFirst({ where: { action: 'connector.save' } })).toMatchObject({ actorId: 'admin-1', after: { key: 'replaced', inboundKey: 'replaced' } });

    // In use at once, without a restart.
    expect(await app.get(SupplyTrackClient).getBatches('STORE-1', 'GE10002')).toEqual([expect.objectContaining({ batchNumber: 'B1' })]);
    await events('supplytrack-events-01').expect(200);
    await events('supplytrack-events-02').expect(401);
  });

  it('keeps the saved keys when only other settings change, and keeps the test result until then', async () => {
    await api().post('/api/v1/connectors/supplytrack/test').set(ADMIN).expect(200);
    const list = await api().get('/api/v1/connectors').set(ADMIN);
    expect(of(list.body, 'SUPPLYTRACK')).toMatchObject({ lastCheck: { status: 'OK', checkedBy: 'admin-1' }, traffic: { lastReceivedAt: expect.any(String) } });
    const res = await put('supplytrack', { protocol: 'hmis-api', baseUrl: supply.base, batches: 'untracked' }).expect(200);
    expect(of(res.body, 'SUPPLYTRACK')).toMatchObject({ secret: 'saved', inboundSecret: 'saved', batches: 'untracked', lastCheck: null });
    await put('supplytrack', { protocol: 'hmis-api', baseUrl: supply.base }).expect(200);
    expect((await api().post('/api/v1/connectors/supplytrack/test').set(ADMIN)).body.status).toBe('OK');
  });

  it('never sends a key to another address', async () => {
    const moved = { protocol: 'hmis-api', baseUrl: other.base };
    for (const r of [await put('supplytrack', moved), await api().post('/api/v1/connectors/supplytrack/try').set(ADMIN).send(moved)]) {
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/Enter the key for SupplyTrack again/);
    }
    // Nor the server settings' key once the saved one is gone.
    await api().delete('/api/v1/connectors/supplytrack').set(ADMIN).expect(200);
    await put('supplytrack', moved).expect(400);
    await put('supplytrack', { ...moved, protocol: 'pharmtrack-v1', clearSecret: true }).expect(200);
    await app.get(SupplyTrackClient).getBatches('STORE-1', 'GE10002').catch(() => undefined);
    expect(other.seen).toHaveLength(1);
    expect(other.seen[0].headers).not.toHaveProperty('x-api-key');
    expect(other.seen[0].headers).not.toHaveProperty('authorization');
    const back = await api().delete('/api/v1/connectors/supplytrack').set(ADMIN).expect(200);
    expect(of(back.body, 'SUPPLYTRACK')).toMatchObject({ source: 'server', protocol: 'hmis-api', secret: 'server' });
  });

  it('refuses settings that cannot work', async () => {
    const ct = { protocol: 'synergyone', baseUrl: clini.base, secret: CT_KEY };
    for (const [s, body, why] of [
      ['clinitrack', ct, /token CliniTrack sends/],
      ['clinitrack', { ...ct, inboundSecret: 'short' }, /16 or more/],
      ['clinitrack', { ...ct, protocol: 'hmis-api' }, /connection type/],
      ['clinitrack', { ...ct, baseUrl: 'clinitrack' }, /web address/],
      ['clinitrack', { ...ct, baseUrl: 'http://user:pw@clinitrack.test/api/v1' }, /plain web address/],
      ['clinitrack', { ...ct, baseUrl: 'http://169.254.169.254/latest' }, /cannot be used/],
    ] as const) {
      const r = await put(s, body);
      expect([r.status, String(r.body.message)]).toEqual([400, expect.stringMatching(why)]);
    }
    await put('labtrack', ct).expect(404);
  });

  it('connects CliniTrack, names facility codes it does not know, and sends queued messages in its protocol', async () => {
    const ct = { protocol: 'synergyone', baseUrl: clini.base, secret: CT_KEY, inboundSecret: CT_IN };
    await put('clinitrack', ct).expect(200);
    const post = (token: string) => api().post('/api/v1/integrations/clinitrack/messages').set('authorization', `Bearer ${token}`).send({});
    await post('something-else-entirely').expect(401);
    expect((await post(CT_IN)).status).not.toBe(401);

    expect((await api().post('/api/v1/connectors/clinitrack/test').set(ADMIN)).body).toMatchObject({ status: 'OK' });
    expect(clini.seen.every((r) => r.method === 'GET')).toBe(true); // a test changes nothing there
    await prisma.facility.create({ data: { id: 'FAC-2', name: 'Kisumu', hmisConnector: 'CLINITRACK_SYNERGYONE', hmisFacilityCode: 'KSM' } });
    const res = await api().post('/api/v1/connectors/clinitrack/test').set(ADMIN).expect(200);
    expect(res.body.status).toBe('FAILED');
    expect(res.body.steps[2]).toMatchObject({ name: 'Facilities', ok: false, detail: expect.stringMatching(/facility code KSM/) });

    await prisma.outboxEvent.create({ data: { type: 'drug.upserted', destination: 'CLINITRACK', idempotencyKey: 'k1', payload: {} } });
    await app.get(OutboxService).dispatchDue();
    const list = await api().get('/api/v1/connectors').set(ADMIN);
    expect(of(list.body, 'CLINITRACK').traffic).toMatchObject({ waiting: 0, failed: 0, lastSentAt: expect.any(String) });
  });

  it('tells an address with nothing there from one with something else', async () => {
    const t = async (baseUrl: string) => (await api().post('/api/v1/connectors/clinitrack/try').set(ADMIN).send({ protocol: 'synergyone', baseUrl, secret: CT_KEY })).body.steps[0].detail;
    expect(await t('http://127.0.0.1:1/api/v1')).toMatch(/could not be reached/);
    expect(await t(other.base)).toMatch(/not CliniTrack's connection/);
  });

  it('keeps messages waiting, and does not fall back to other keys, when the saved keys cannot be read', async () => {
    await prisma.outboxEvent.create({ data: { type: 'adr.reported', destination: 'CLINITRACK', idempotencyKey: 'k2', payload: { adrId: 'none' } } });
    process.env.CONNECTOR_SECRETS_KEY = 'another-key-another-key-another-key-1';
    process.env.CLINITRACK_MESSAGES_TOKEN = 'server-side-token-000001';
    try {
      await app.get(ConnectorsService).refresh();
      const list = await api().get('/api/v1/connectors').set(ADMIN);
      expect(of(list.body, 'CLINITRACK').problem).toMatch(/cannot be read/);
      await api().post('/api/v1/integrations/clinitrack/messages').set('authorization', 'Bearer server-side-token-000001').send({}).expect(401);
      await put('clinitrack', { protocol: 'synergyone', baseUrl: clini.base }).expect(400);
      await put('clinitrack', { protocol: 'synergyone', baseUrl: clini.base, secret: CT_KEY, inboundSecret: CT_IN }).expect(200);
      expect((await api().get('/api/v1/connectors').set(ADMIN)).body.connectors[0]).toMatchObject({ problem: null, secret: 'saved' });
    } finally {
      delete process.env.CLINITRACK_MESSAGES_TOKEN;
    }
  });
});
