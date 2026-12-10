/**
 * The Marezi queue panel against a real PostgreSQL database, with CliniTrack's eQMS relay faked in memory.
 * Opt-in: runs only when E2E_DATABASE_URL is set. It TRUNCATES every table in that database.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ClinitrackClient } from '../src/integrations/clinitrack.client';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { MareziRelayClient, RelayError, type RelayCalled } from '../src/queue/marezi-relay.client';
import { seedSampleData } from '../src/seed/sample-data';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

/** CliniTrack's relay: one pharmacy with counters 21 and 22, and a queue of tokens. */
class FakeRelay extends MareziRelayClient {
  calls: Array<{ code: string; op: string; body: unknown }> = [];
  waiting: Array<{ tokenId: number; tokenNumber: string; fileNumber: string | null; encounterId: string | null }> = [];
  held: Array<{ tokenId: number; tokenNumber: string; state: string }> = [];
  down = false;
  private log(code: string, op: string, body: unknown) {
    if (this.down) throw new RelayError('CliniTrack did not answer (fetch failed)');
    this.calls.push({ code, op, body });
  }
  private check(counterId: number) {
    if (![21, 22].includes(counterId)) throw new RelayError(`Counter ${counterId} is not one of Pharmacy's Marezi counters`, 400);
  }
  private served(t: { tokenId: number; tokenNumber: string; fileNumber: string | null; encounterId: string | null }): RelayCalled {
    return { tokenId: t.tokenId, tokenNumber: t.tokenNumber, fileNumber: t.fileNumber, ticket: t.fileNumber ? 'F001' : null, encounterId: t.encounterId, orderItemIds: t.encounterId ? ['MR-1'] : [], message: t.fileNumber ? null : 'This token has no file number yet' };
  }
  async queue(code: string, counterId: number) {
    this.log(code, 'queue', { counterId });
    this.check(counterId);
    return {
      servicePoint: { code: 'PHARM', name: 'Pharmacy' },
      counters: [21, 22, 23],
      waiting: this.waiting.map((w) => ({ tokenId: w.tokenId, tokenNumber: w.tokenNumber, waitMinutes: 4, fileNumber: w.fileNumber, ticket: null })),
      held: this.held.map((h) => ({ ...h, ticket: null })),
    };
  }
  async callNext(code: string, counterId: number) {
    this.log(code, 'call-next', { counterId });
    this.check(counterId);
    const t = this.waiting.shift();
    if (!t) throw new RelayError('Marezi: no tokens waiting', 400);
    return this.served(t);
  }
  async callToken(code: string, counterId: number, tokenId: number) {
    this.log(code, 'call', { counterId, tokenId });
    const h = this.held.findIndex((x) => x.tokenId === tokenId);
    if (h >= 0) {
      const [t] = this.held.splice(h, 1);
      return this.served({ ...t!, fileNumber: null, encounterId: null });
    }
    const i = this.waiting.findIndex((x) => x.tokenId === tokenId);
    if (i < 0) throw new RelayError('Marezi: unknown token', 400);
    return this.served(this.waiting.splice(i, 1)[0]!);
  }
  async callAgain(code: string, counterId: number) {
    this.log(code, 'call-again', { counterId });
    return { reannounced: true };
  }
  async complete(code: string, counterId: number, tokenId: number) {
    this.log(code, 'complete', { counterId, tokenId });
    return { completed: tokenId };
  }
  async hold(code: string, kind: 'standby' | 'no-show', counterId: number, tokenId: number, remarks?: string) {
    this.log(code, kind, { counterId, tokenId, remarks });
    this.held.push({ tokenId, tokenNumber: `P${tokenId}`, state: kind === 'standby' ? 'standby' : 'noshow' });
    return { held: tokenId };
  }
  async transfer(code: string, body: { counterId: number; tokenId: number; servicePointCode: string; remarks?: string }) {
    this.log(code, 'transfer', body);
    return { sentTo: { code: body.servicePointCode, name: 'Cashier', ticket: 'C004' }, marezi: 'transferred' as const };
  }
}

const H = (roles: string, user = 'u-pharm-1', facility = 'FAC-1') => ({ 'x-user-id': user, 'x-user-roles': roles, 'x-facility-id': facility });
const ADMIN = H('ADMINISTRATOR', 'admin-1');
const PHARMACIST = H('PHARMACIST');
const TECH = H('PHARMACY_TECHNICIAN', 'u-tech-1');
const SYSTEM = H('SYSTEM', 'clinitrack');

run('Marezi queue panel', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const relay = new FakeRelay();

  beforeAll(async () => {
    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MareziRelayClient).useValue(relay)
      .overrideProvider(ClinitrackClient).useValue({ deliverEvent: async () => ({}) })
      .overrideProvider(SupplyTrackClient).useValue({})
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const api = () => request(app.getHttpServer());
  const settings = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    clinitrackCode: 'DEMO',
    counters: [{ counterId: 21, name: 'Window 1' }, { counterId: 22, name: 'Window 2' }],
    sendOnPoints: [{ code: 'cash', name: 'Cashier' }],
    pollSeconds: 6,
    ...over,
  });

  it('is off until an administrator switches it on', async () => {
    expect((await api().get('/api/v1/queue').set(PHARMACIST).expect(200)).body).toEqual({ on: false });
    await api().put('/api/v1/facilities/FAC-1/queue-settings').set(PHARMACIST).send(settings()).expect(403);
    await api().put('/api/v1/facilities/FAC-1/queue-settings').set(ADMIN).send(settings({ counters: [] })).expect(400);
    await api().put('/api/v1/facilities/FAC-1/queue-settings').set(ADMIN).send(settings({ counters: [{ counterId: 21, name: 'A' }, { counterId: 21, name: 'B' }] })).expect(400);
    const saved = await api().put('/api/v1/facilities/FAC-1/queue-settings').set(ADMIN).send(settings()).expect(200);
    expect(saved.body).toMatchObject({ enabled: true, clinitrackCode: 'DEMO', sendOnPoints: [{ code: 'CASH', name: 'Cashier' }], pollSeconds: 6 });
    const audit = await prisma.auditLog.findFirst({ where: { action: 'queue-settings.update' } });
    expect(audit?.actorId).toBe('admin-1');
  });

  it('asks for a counter, and only offers the pharmacy\'s', async () => {
    const p = await api().get('/api/v1/queue').set(PHARMACIST).expect(200);
    expect(p.body).toMatchObject({ on: true, counter: null, pollSeconds: 6, waiting: [] });
    await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(400);
    await api().put('/api/v1/queue/counter').set(PHARMACIST).send({ counterId: 99 }).expect(400);
    const c = await api().put('/api/v1/queue/counter').set(PHARMACIST).send({ counterId: 21 }).expect(200);
    expect(c.body.counter).toEqual({ counterId: 21, name: 'Window 1' });
    await api().put('/api/v1/queue/counter').set(H('PRESCRIBER')).send({ counterId: 21 }).expect(403);
  });

  let orderId: string;
  it('shows the waiting tokens with the prescriptions that came with them', async () => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM).send({
      externalId: 'CT-RX-Q1', patientId: 'PAT-Q1', encounterId: 'ENC-Q1', prescriberId: 'DR-1', facilityId: 'FAC-1', storeId: 'STORE-1',
      signedAt: new Date().toISOString(), context: { ageMonths: 480, weightKg: 70 },
      items: [{ ref: 'L1', hptCode: 'GE10002', atcCode: 'A10BA02', dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 30, quantity: 60 }],
      queue: { tokenId: 101, tokenNumber: 'P101', customerId: 7 },
    }).expect(201);
    orderId = rx.body.dispenseOrders[0].id;
    expect(rx.body).toMatchObject({ queueTokenId: 101, queueTokenNumber: 'P101' });
    relay.waiting.push({ tokenId: 101, tokenNumber: 'P101', fileNumber: 'SYN-1', encounterId: 'ENC-Q1' }, { tokenId: 102, tokenNumber: 'P102', fileNumber: null, encounterId: null });
    const p = await api().get('/api/v1/queue').set(PHARMACIST).expect(200);
    expect(p.body.servicePoint).toEqual({ code: 'PHARM', name: 'Pharmacy' });
    expect(p.body.counters.map((c: any) => c.name)).toEqual(['Window 1', 'Window 2', 'Counter 23']);
    expect(p.body.waiting).toHaveLength(2);
    expect(p.body.waiting[0].orders).toEqual([expect.objectContaining({ orderId, externalId: 'CT-RX-Q1', patientId: 'PAT-Q1', status: 'PENDING' })]);
    expect(p.body.waiting[1].orders).toEqual([]);
    expect(relay.calls.at(-1)).toEqual({ code: 'DEMO', op: 'queue', body: { counterId: 21 } });
  });

  it('calls the next token and opens the patient\'s fill', async () => {
    const r = await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(200);
    expect(r.body.serving).toMatchObject({ tokenNumber: 'P101', fileNumber: 'SYN-1', encounterId: 'ENC-Q1', patientId: 'PAT-Q1', calledBy: 'u-pharm-1' });
    expect(r.body.serving.orders.map((o: any) => o.orderId)).toEqual([orderId]);
    // One token at a time per counter, and no changing counter while serving.
    await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(409);
    await api().put('/api/v1/queue/counter').set(PHARMACIST).send({ counterId: 22 }).expect(409);
    // A colleague at the same counter sees the same token.
    await api().put('/api/v1/queue/counter').set(TECH).send({ counterId: 21 }).expect(200);
    expect((await api().get('/api/v1/queue').set(TECH).expect(200)).body.serving.tokenNumber).toBe('P101');
    await api().post('/api/v1/queue/call-again').set(PHARMACIST).expect(200);
    const audit = await prisma.auditLog.findMany({ where: { entityType: 'MareziToken', entityId: '101' }, orderBy: { at: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(['queue.call-next', 'queue.call-again']);
  });

  it('sends the patient on with the same token', async () => {
    await api().post('/api/v1/queue/send-on').set(PHARMACIST).send({ servicePointCode: 'bad code!' }).expect(400);
    const r = await api().post('/api/v1/queue/send-on').set(PHARMACIST).send({ servicePointCode: 'cash' }).expect(200);
    expect(r.body).toEqual({ sentTo: { code: 'CASH', name: 'Cashier', ticket: 'C004' }, marezi: 'transferred' });
    expect(relay.calls.at(-1)).toEqual({ code: 'DEMO', op: 'transfer', body: { counterId: 21, tokenId: 101, servicePointCode: 'CASH' } });
    expect((await api().get('/api/v1/queue').set(PHARMACIST).expect(200)).body.serving).toBeNull();
  });

  it('parks a token on standby and recalls it, then completes it', async () => {
    const called = await api().post('/api/v1/queue/tokens/102/call').set(PHARMACIST).expect(200);
    expect(called.body.message).toBe('This token has no file number yet');
    expect(called.body.serving.orders).toEqual([]);
    await api().post('/api/v1/queue/standby').set(PHARMACIST).send({ remarks: 'Went to the cashier' }).expect(200);
    expect(relay.calls.at(-1)).toMatchObject({ op: 'standby', body: { counterId: 21, tokenId: 102, remarks: 'Went to the cashier' } });
    const p = await api().get('/api/v1/queue').set(PHARMACIST).expect(200);
    expect(p.body.held).toEqual([expect.objectContaining({ tokenId: 102, state: 'standby' })]);
    await api().post('/api/v1/queue/tokens/102/call').set(PHARMACIST).expect(200);
    await api().post('/api/v1/queue/complete').set(PHARMACIST).expect(200);
    expect(relay.calls.at(-1)).toMatchObject({ op: 'complete', body: { counterId: 21, tokenId: 102 } });
    await api().post('/api/v1/queue/complete').set(PHARMACIST).expect(404);
  });

  it("passes on CliniTrack's refusals, and keeps working when it is down", async () => {
    const none = await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(400);
    expect(none.body.message).toBe('Marezi: no tokens waiting');
    relay.down = true;
    const p = await api().get('/api/v1/queue').set(PHARMACIST).expect(200);
    expect(p.body.error).toMatch(/did not answer/);
    await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(503);
    relay.down = false;
  });

  it('forgets a token finished elsewhere without calling Marezi', async () => {
    relay.waiting.push({ tokenId: 103, tokenNumber: 'P103', fileNumber: null, encounterId: null });
    await api().post('/api/v1/queue/call-next').set(PHARMACIST).expect(200);
    const before = relay.calls.length;
    await api().post('/api/v1/queue/release').set(PHARMACIST).expect(200);
    expect(relay.calls.length).toBe(before);
    expect((await api().get('/api/v1/queue').set(PHARMACIST).expect(200)).body.serving).toBeNull();
  });
});
