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
import { allergyRecorded, asClinitrackReads, orderCancelled, orderPlaced } from './fixtures/clinitrack-messages';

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
      if (String(url).endsWith('/billing-checks')) {
        const { items } = JSON.parse(String(init.body)) as { items: string[] };
        return new Response(JSON.stringify({ items: items.map((id) => ({ id, state: 'PAID', clear: true, message: 'Paid', accountNumber: null, chargedKes: 1, patientKes: 1, dueKes: 0, payers: [], receipts: [] })) }), { status: 200 });
      }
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
    for (const s of dispensed) expect(s.body.resource.extension[0].extension[0]).toEqual({ url: 'state', valueCode: 'PAID' });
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

  describe('allergies', () => {
    const ATC = 'http://www.whocc.no/atc';
    const nsaids = ['M01A', 'N02BA', 'B01AC06'].map((code) => ({ system: ATC, code }));
    const ibuprofen = { code: 'GE10403', name: 'Ibuprofen 400mg tablet', quantity: 9, dose: '400 mg', route: 'ORAL', frequency: 'TDS', durationDays: 3 };
    const first = orderPlaced({
      items: [amox, ibuprofen, metformin],
      allergies: [
        { id: 'ct-pen', text: 'Penicillins', category: 'medication', reaction: 'Anaphylaxis', coding: [{ system: 'https://clinitrack.synergyone.ke/fhir/CodeSystem/drug-class', code: 'PENICILLINS' }, { system: ATC, code: 'J01CA' }, { system: ATC, code: 'J01CE' }] },
        { id: 'ct-nsaid', text: 'NSAIDs (including aspirin)', category: 'medication', severity: 'moderate', coding: nsaids },
        { id: 'ct-text', text: 'paracetamol syrup', severity: 'mild', verification: 'unconfirmed' },
        { id: 'ct-nut', text: 'Peanuts', category: 'food', severity: 'mild' },
        { id: 'ct-met', text: 'Metformin 500 mg tablet', category: 'medication', verification: 'refuted', coding: [{ system: 'https://clinitrack.synergyone.ke/fhir/CodeSystem/service-item', code: 'GE10002' }] },
        { id: 'ct-err', text: 'Warfarin', category: 'medication', verification: 'entered-in-error' },
        { id: 'ct-bad', text: 'Aspirin', severity: 'fatal' },
      ],
    });
    const patientId = first.patientId;
    const allergies = async (id = patientId) => (await api().get(`/api/v1/patients/${id}/allergies`).set(PHARMACIST).expect(200)).body as any[];
    const outgoing = () => sent.filter((s) => s.body.type === 'allergy.recorded').map((s) => s.body);

    it('saves the allergies in an order before its safety check, so the pharmacist is stopped', async () => {
      const r = await post(first.env).expect(200);
      expect(r.body.summary).toMatch(/6 allergy record\(s\) saved, 1 allergy record\(s\) not readable/);
      const rx = await prisma.prescription.findUniqueOrThrow({ where: { externalId: first.orderId }, include: { items: { include: { drug: true, safetyAlerts: true } }, dispenseOrders: true } });
      const alerts = rx.items.flatMap((i) => i.safetyAlerts.filter((a) => a.type === 'ALLERGY').map((a) => `${i.drug.genericName}:${a.severity}`));
      // The refuted metformin allergy raises nothing.
      expect(alerts.sort()).toEqual(['Amoxicillin:HARD_STOP', 'Ibuprofen:WARNING']);
      await api().post(`/api/v1/dispensing/orders/${rx.dispenseOrders[0].id}/verify`).set(PHARMACIST).send({}).expect(422);

      const rows = await prisma.allergy.findMany({ where: { patientId }, include: { drug: true } });
      const by = (id: string) => rows.find((a) => a.externalId === id)!;
      expect(rows.every((a) => a.source === 'CLINITRACK' && a.recordedBy === 'Nurse Triage')).toBe(true);
      expect(by('ct-pen')).toMatchObject({ agentType: 'DRUG_CLASS', atcPrefix: 'J01CA', atcPrefixes: ['J01CA', 'J01CE'], reaction: 'Anaphylaxis', severity: 'SEVERE', verificationStatus: 'CONFIRMED' });
      expect(by('ct-text')).toMatchObject({ agentType: 'DRUG', drug: { genericName: 'Paracetamol' }, reaction: null });
      expect(by('ct-nut')).toMatchObject({ agentType: 'NON_DRUG', drugId: null });
      expect(by('ct-met')).toMatchObject({ verificationStatus: 'REFUTED', status: 'ACTIVE' });
      expect(by('ct-err')).toMatchObject({ status: 'ENTERED_IN_ERROR' });
      await app.get(OutboxService).dispatchDue();
      expect(outgoing()).toEqual([]);
    });

    it('takes a change from CliniTrack, and ignores an older one that arrives late', async () => {
      const at = (s: number) => new Date(Date.now() + s * 1000);
      const nsaid = (o: object) => allergyRecorded({ id: 'ct-nsaid', patientId, text: 'NSAIDs (including aspirin)', category: 'medication', coding: nsaids, ...o });
      await post(nsaid({ severity: 'severe', updatedAt: at(20) })).expect(200);
      expect((await post(nsaid({ severity: 'mild', updatedAt: at(10) })).expect(200)).body.summary).toMatch(/already up to date/);
      expect((await allergies()).find((a) => a.externalId === 'ct-nsaid')).toMatchObject({ severity: 'SEVERE' });
      await post(nsaid({ status: 'resolved', updatedAt: at(30) })).expect(200);
      expect((await allergies()).map((a) => a.externalId)).not.toContain('ct-nsaid');
      const bad = allergyRecorded({ id: 'ct-q', patientId, text: 'Latex', severity: 'fatal' });
      expect((await post(bad).expect(422)).body.message).toMatch(/severity/);
    });

    it('sends an allergy the pharmacy records, links it to CliniTrack\'s copy, and never sends it back again', async () => {
      const own = (await api().post('/api/v1/allergies').set(PHARMACIST).send({ patientId, agentType: 'DRUG', hptCode: 'GE10586', agentText: 'Warfarin 5 mg', severity: 'LIFE_THREATENING', reaction: 'Skin necrosis' }).expect(201)).body;
      await app.get(OutboxService).dispatchDue();
      expect(outgoing()).toHaveLength(1);
      expect(outgoing()[0]).toMatchObject({
        source: 'pharmtrack',
        correlation: { orderId: first.orderId, patientId },
        resource: {
          resourceType: 'AllergyIntolerance',
          meta: { lastUpdated: own.updatedAt },
          identifier: [{ system: 'https://pharmtrack.synergyone.ke/allergy', value: own.id }],
          clinicalStatus: { coding: [{ code: 'active' }] },
          verificationStatus: { coding: [{ code: 'unconfirmed' }] },
          category: ['medication'],
          code: { coding: [{ code: 'GE10586' }, { system: ATC, code: 'B01AA03' }], text: 'Warfarin 5 mg' },
          patient: { reference: `Patient/${patientId}` },
          reaction: [{ manifestation: [{ text: 'Skin necrosis' }], severity: 'severe', extension: [{ valueBoolean: true }] }],
        },
      });
      // CliniTrack answers with its own copy: linked, not a second allergy, and still life-threatening here.
      await post(allergyRecorded({ id: 'ct-own', pharmtrackId: own.id, patientId, text: 'Warfarin 5 mg tablet', category: 'medication', verification: 'unconfirmed', reaction: 'Skin necrosis' })).expect(200);
      const rows = (await allergies()).filter((a) => a.agentText.startsWith('Warfarin'));
      expect(rows).toEqual([expect.objectContaining({ id: own.id, externalId: 'ct-own', source: 'PHARMTRACK', severity: 'LIFE_THREATENING' })]);
      await app.get(OutboxService).dispatchDue();
      expect(outgoing()).toHaveLength(1);
    });

    it('tells CliniTrack when the pharmacist confirms an allergy that came from there', async () => {
      const text = (await allergies()).find((a) => a.externalId === 'ct-text')!;
      await api().patch(`/api/v1/allergies/${text.id}`).set(PHARMACIST).send({ verificationStatus: 'CONFIRMED' }).expect(200);
      await app.get(OutboxService).dispatchDue();
      expect(outgoing().at(-1).resource).toMatchObject({
        identifier: [{ value: text.id }, { system: 'https://clinitrack.synergyone.ke/allergy', value: 'ct-text' }],
        verificationStatus: { coding: [{ code: 'confirmed' }] },
      });
    });

    it('does not repeat an allergy both sides recorded, and sends none for a patient CliniTrack has no order for', async () => {
      await api().post('/api/v1/allergies').set(PHARMACIST).send({ patientId, agentType: 'NON_DRUG', agentText: 'Latex', severity: 'MILD' }).expect(201);
      await post(allergyRecorded({ id: 'ct-latex', patientId, text: 'latex', category: 'environment', severity: 'moderate' })).expect(200);
      expect((await allergies()).filter((a) => /latex/i.test(a.agentText))).toEqual([expect.objectContaining({ externalId: 'ct-latex', severity: 'MODERATE' })]);
      await app.get(OutboxService).dispatchDue();
      const n = outgoing().length;
      await api().post('/api/v1/allergies').set(PHARMACIST).send({ patientId: 'WALK-IN-1', agentType: 'NON_DRUG', agentText: 'Latex', severity: 'MILD' }).expect(201);
      await app.get(OutboxService).dispatchDue();
      expect(outgoing()).toHaveLength(n);
    });
  });

  it('refuses a message type PharmTrack does not take', async () => {
    const r = await post({ messageId: 'm-1', type: 'result', resource: { resourceType: 'DiagnosticReport' } }).expect(422);
    expect(r.body.message).toMatch(/does not take/);
  });
});
