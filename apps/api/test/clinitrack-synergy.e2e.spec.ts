/**
 * CliniTrack's own protocol end to end, against a real PostgreSQL database:
 * FHIR order messages in, MedicationDispense messages out, with CliniTrack's
 * HTTP endpoint replaced by a fetch stub that keeps what it was sent.
 *
 * Opt-in like flow.e2e.spec.ts: runs only with E2E_DATABASE_URL and TRUNCATES it.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { addDays } from '../src/domain/dispensing';
import { OutboxService } from '../src/integrations/outbox.service';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { bodyParsers } from '../src/common/hardening';
import { seedSampleData } from '../src/seed/sample-data';
import { asClinitrackReads, orderCancelled, orderPlaced } from './fixtures/clinitrack-messages';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

const TOKEN = 'clinitrack-to-pharmtrack-token-0001';

class FakeSupplyTrack extends SupplyTrackClient {
  async getBatches() {
    return [{ batchNumber: 'B-77', expiryDate: addDays(new Date(), 400), quantityAvailable: 1000 }];
  }
  async reserve() {
    return { reservationId: `res-${Math.random()}`, expiresAt: addDays(new Date(), 1).toISOString() };
  }
  async commit() {}
  async release() {}
  async returnStock() {}
  async addStock() {
    return {};
  }
  async submitStockOutReport() {
    return {};
  }
}

const PHARMACIST = { 'x-user-id': 'u-pharm-1', 'x-user-roles': 'PHARMACIST', 'x-facility-id': 'FAC-1' };

run('CliniTrack companion protocol', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  const realFetch = global.fetch;
  const saved = { ...process.env };

  beforeAll(async () => {
    Object.assign(process.env, {
      CLINITRACK_PROTOCOL: 'synergyone',
      CLINITRACK_MESSAGES_TOKEN: TOKEN,
      CLINITRACK_BASE_URL: 'http://clinitrack.test/api/v1',
      CLINITRACK_TOKEN: 'pharmtrack-to-clinitrack-token-01',
      CLINITRACK_FACILITIES: JSON.stringify({ DEMO: 'FAC-1' }),
      CLINITRACK_STORES: JSON.stringify({ 'FAC-1': { outpatient: 'STORE-1', inpatient: 'STORE-IPD' } }),
    });
    global.fetch = (async (url: string, init: RequestInit) => {
      if (!String(url).startsWith('http://clinitrack.test')) return realFetch(url, init);
      sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ status: 'processed' }), { status: 200 });
    }) as typeof fetch;

    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);

    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(SupplyTrackClient).useValue(new FakeSupplyTrack()).compile();
    app = mod.createNestApplication({ bodyParser: false });
    for (const p of bodyParsers()) app.use(p);
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    global.fetch = realFetch;
    process.env = saved;
    await app?.close();
    await prisma?.$disconnect();
  });

  const api = () => request(app.getHttpServer());
  const post = (env: unknown, token = TOKEN) =>
    api().post('/api/v1/integrations/clinitrack/messages').set('authorization', `Bearer ${token}`).set('content-type', 'application/fhir+json').send(JSON.stringify(env));

  // Amoxicillin by a CliniTrack item code that needs mapping; metformin coded with its HPT code.
  const amox = { code: 'DRG-AMOX-500', name: 'Amoxicillin 500mg capsule', quantity: 21, dose: '500 mg', route: 'ORAL', frequency: 'TDS', durationDays: 7 };
  const metformin = { code: 'GE10002', name: 'Metformin 500mg tablet', quantity: 60, dose: '500 mg', route: 'ORAL', frequency: 'BD', durationDays: 30 };
  const placed = orderPlaced({ items: [amox, metformin] });
  let orderId: string;
  let items: any[];

  it('refuses a message without CliniTrack\'s token', async () => {
    await post(placed.env, 'wrong-token-wrong-token-wrong').expect(401);
    await api().post('/api/v1/integrations/clinitrack/messages').send(placed.env).expect(401);
  });

  it('refuses an order with an unmapped drug code, then applies the same message once the code is mapped', async () => {
    const refused = await post(placed.env).expect(422);
    expect(refused.body.message).toMatch(/DRG-AMOX-500/);
    const listed = await api().get('/api/v1/integrations/clinitrack/messages?status=REJECTED').set(PHARMACIST).expect(200);
    expect(listed.body.map((m: any) => m.messageId)).toContain(placed.env.messageId);

    await api().put('/api/v1/integrations/clinitrack/drug-codes').set(PHARMACIST).send({ codes: [{ code: 'DRG-AMOX-500', hptCode: 'XX-NOT-A-CODE' }] }).expect(422);
    await api().put('/api/v1/integrations/clinitrack/drug-codes').set(PHARMACIST).send({ codes: [{ code: 'DRG-AMOX-500', hptCode: 'ge10160' }] }).expect(200);

    const ok = await post(placed.env).expect(200);
    expect(ok.body.status).toBe('processed');
    const again = await post(placed.env).expect(200);
    expect(again.body.status).toBe('duplicate');
    const row = await prisma.inboundMessage.findUniqueOrThrow({ where: { source_messageId: { source: 'CLINITRACK', messageId: placed.env.messageId } } });
    expect(row).toMatchObject({ status: 'PROCESSED', attempts: 2 });
  });

  it('shows the patient by name and file number, and finds them by file number', async () => {
    const patient = { name: 'Akinyi Otieno', fileNumber: 'F-000123' };
    const get = async (path: string) => (await api().get(`/api/v1${path}`).set(PHARMACIST).expect(200)).body;

    const queue = await get('/dispensing/queue?storeId=STORE-1');
    const row = queue.find((o: any) => o.prescription.externalId === placed.orderId);
    expect(row.prescription).toMatchObject({ patientId: placed.patientId, patient });
    expect((await get(`/dispensing/orders/${row.id}`)).prescription).toMatchObject({ patientId: placed.patientId, patient });
    expect(await get(`/patients/${placed.patientId}`)).toEqual({ patientId: placed.patientId, ...patient });
    await api().get('/api/v1/patients/never-sent').set(PHARMACIST).expect(404);

    expect((await get('/search?q=f-000123&facilityId=FAC-1')).patients).toEqual([{ patientId: placed.patientId, patient }]);
    // Part of a file number finds nobody: the box must not list patients.
    expect((await get('/search?q=F-0001&facilityId=FAC-1')).patients).toEqual([]);
    expect(await prisma.patientAccessLog.count({ where: { patientId: placed.patientId, action: 'patient.read' } })).toBe(1);
  });

  it('takes a corrected name from a newer order, and keeps it when an older message arrives late', async () => {
    const send = async (sentAt: string, given: string) => {
      const o = orderPlaced({ items: [metformin], patientId: 'PAT-RENAMED' });
      o.env.sentAt = sentAt;
      (o.env.resource.entry[0]!.resource as any).name[0].given = [given, 'Atieno'];
      await post(o.env).expect(200);
      return (await prisma.patient.findUniqueOrThrow({ where: { id: 'PAT-RENAMED' } })).name;
    };
    expect(await send('2026-12-01T08:00:00Z', 'Akiny')).toBe('Akiny Atieno Otieno');
    expect(await send('2026-12-03T08:00:00Z', 'Akinyi')).toBe('Akinyi Atieno Otieno');
    expect(await send('2026-12-02T08:00:00Z', 'Akiny')).toBe('Akinyi Atieno Otieno');
  });

  it('queues the order as one prescription with CliniTrack\'s ids, store and structured directions', async () => {
    const rx = await prisma.prescription.findUniqueOrThrow({ where: { externalId: placed.orderId }, include: { items: true, dispenseOrders: true } });
    expect(rx).toMatchObject({ patientId: placed.patientId, encounterId: placed.encounterId, facilityId: 'FAC-1', storeId: 'STORE-1', prescriberId: 'Dr. Wanjiru Kamau' });
    items = rx.items;
    const a = items.find((i) => i.hptCode === 'GE10160');
    expect(a).toMatchObject({ externalRef: placed.itemIds[0], atcCode: 'J01CA04', doseUnit: 'mg', frequency: 'TDS', route: 'ORAL', durationDays: 7 });
    expect(Number(a.dose)).toBe(500);
    expect(Number(a.frequencyPerDay)).toBe(3);
    expect(rx.dispenseOrders).toHaveLength(1);
    orderId = rx.dispenseOrders[0].id;
  });

  it('answers each dispensed line with a MedicationDispense CliniTrack can apply', async () => {
    await api().post(`/api/v1/dispensing/orders/${orderId}/verify`).set(PHARMACIST).send({}).expect(200);
    const [a, m] = [items.find((i) => i.hptCode === 'GE10160'), items.find((i) => i.hptCode === 'GE10002')];
    await api().post(`/api/v1/dispensing/orders/${orderId}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: a.id, quantity: 21 }, { prescriptionItemId: m.id, quantity: 60 }] })
      .expect(200);
    await app.get(OutboxService).dispatchDue();

    const dispensed = sent.filter((s) => s.body.type === 'medication.dispensed');
    expect(dispensed).toHaveLength(2);
    for (const s of dispensed) {
      expect(s.url).toBe('http://clinitrack.test/api/v1/integration/inbound/pharmtrack');
      expect(s.headers.authorization).toBe('Bearer pharmtrack-to-clinitrack-token-01');
      expect(s.headers['idempotency-key']).toBe(s.body.messageId);
      expect(s.body.correlation.orderId).toBe(placed.orderId);
    }
    const reads = dispensed.map((s) => asClinitrackReads(s.body.resource));
    expect(reads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resourceType: 'MedicationDispense', orderItemId: placed.itemIds[0], status: 'completed', quantity: 21, batchNumber: 'B-77', by: 'u-pharm-1' }),
        expect.objectContaining({ orderItemId: placed.itemIds[1], quantity: 60 }),
      ]),
    );
    const outbox = await prisma.outboxEvent.findMany({ where: { destination: 'CLINITRACK', type: 'dispense.completed' } });
    expect(outbox.every((o) => o.status === 'DELIVERED')).toBe(true);
  });

  it('reports a return as medication.returned', async () => {
    const line = await prisma.dispenseLine.findFirstOrThrow({ where: { dispenseOrderId: orderId, hptCode: 'GE10160' } });
    await api().post(`/api/v1/dispensing/lines/${line.id}/returns`).set(PHARMACIST).send({ quantity: 6, reason: 'Course stopped by doctor' }).expect(201);
    await app.get(OutboxService).dispatchDue();
    const ret = sent.filter((s) => s.body.type === 'medication.returned').map((s) => asClinitrackReads(s.body.resource));
    expect(ret).toEqual([expect.objectContaining({ orderItemId: placed.itemIds[0], quantity: 6, reason: 'Course stopped by doctor' })]);
  });

  it('reports an adverse drug reaction as adverse-event.reported on the CliniTrack line, and again once assessed and filed with PPB', async () => {
    const line = await prisma.dispenseLine.findFirstOrThrow({ where: { dispenseOrderId: orderId, hptCode: 'GE10160' } });
    const adr = (
      await api()
        .post('/api/v1/adrs')
        .set(PHARMACIST)
        .send({ patientId: placed.patientId, encounterId: placed.encounterId, hptCode: 'GE10160', dispenseLineId: line.id, onsetDate: new Date().toISOString(), description: 'Urticaria after the second dose', seriousness: 'NON_SERIOUS', actionTaken: 'Drug stopped' })
        .expect(201)
    ).body;
    await app.get(OutboxService).dispatchDue();
    const reported = () => sent.filter((s) => s.body.type === 'adverse-event.reported').map((s) => s.body);
    expect(reported()).toHaveLength(1);
    const first = reported()[0];
    expect(first.correlation).toMatchObject({ orderId: placed.orderId, patientId: placed.patientId });
    expect(first.resource).toMatchObject({
      resourceType: 'AdverseEvent',
      id: adr.id,
      extension: [{ url: 'urn:synergyone:fhir:StructureDefinition/prescription', valueReference: { reference: `MedicationRequest/${placed.itemIds[0]}` } }, { valueString: 'Drug stopped' }],
      actuality: 'actual',
      event: { text: 'Urticaria after the second dose' },
      seriousness: { coding: [{ code: 'Non-serious' }] },
      outcome: { coding: [{ code: 'unknown' }] },
      suspectEntity: [{ instance: { reference: '#med' } }],
    });
    expect(first.resource.suspectEntity[0].causality).toBeUndefined();

    await api().patch(`/api/v1/adrs/${adr.id}/assessment`).set(PHARMACIST).send({ causality: 'PROBABLE', outcome: 'RECOVERED' }).expect(200);
    await api().post(`/api/v1/adrs/${adr.id}/ppb-submitted`).set(PHARMACIST).send({ ppbReference: 'PV-2026-77' }).expect(201);
    await app.get(OutboxService).dispatchDue();
    expect(reported()).toHaveLength(3);
    const last = reported()[2];
    expect(new Set(reported().map((r) => r.messageId)).size).toBe(3);
    expect(last.resource).toMatchObject({
      id: adr.id,
      identifier: { system: 'urn:synergyone:ppb:pv-report', value: 'PV-2026-77' },
      outcome: { coding: [{ code: 'resolved' }] },
      suspectEntity: [{ causality: [{ assessment: { coding: [{ code: 'Probably-Likely' }] } }] }],
    });
  });

  it('cancels one line when CliniTrack cancels it, and reports the other as not dispensed when the pharmacy cancels the fill', async () => {
    const second = orderPlaced({ items: [metformin, { ...amox }] });
    await post(second.env).expect(200);
    const cancel = await post(orderCancelled(second.orderId, [second.itemIds[0]], 'Switched to insulin')).expect(200);
    expect(cancel.body.cancelled).toEqual([second.itemIds[0]]);
    const rx = await prisma.prescription.findUniqueOrThrow({ where: { externalId: second.orderId }, include: { items: true, dispenseOrders: true } });
    expect(rx.status).toBe('SIGNED');
    expect(rx.items.find((i) => i.externalRef === second.itemIds[0])!.cancelledAt).not.toBeNull();

    const before = sent.length;
    await api().post(`/api/v1/dispensing/orders/${rx.dispenseOrders[0].id}/cancel`).set(PHARMACIST).send({ reason: 'Out of stock: patient referred' }).expect(200);
    await app.get(OutboxService).dispatchDue();
    const notDispensed = sent.slice(before).filter((s) => s.body.type === 'medication.not-dispensed').map((s) => asClinitrackReads(s.body.resource));
    // Only the open line: CliniTrack already has the first one as cancelled.
    expect(notDispensed).toEqual([expect.objectContaining({ orderItemId: second.itemIds[1], reason: 'Out of stock: patient referred' })]);
  });

  it('cancels the whole prescription when every line is cancelled, and takes a cancel for an unknown order', async () => {
    const third = orderPlaced({ items: [metformin] });
    await post(third.env).expect(200);
    await post(orderCancelled(third.orderId, third.itemIds, 'Entered in error')).expect(200);
    const rx = await prisma.prescription.findUniqueOrThrow({ where: { externalId: third.orderId } });
    expect(rx.status).toBe('CANCELLED');
    const unknown = await post(orderCancelled('00000000-0000-4000-8000-000000000000', ['00000000-0000-4000-8000-000000000001'], 'x')).expect(200);
    expect(unknown.body.summary).toMatch(/not known/);
  });

  it('refuses a message type PharmTrack does not take', async () => {
    const r = await post({ messageId: 'm-1', type: 'result', resource: { resourceType: 'DiagnosticReport' } }).expect(422);
    expect(r.body.message).toMatch(/does not take/);
  });
});
