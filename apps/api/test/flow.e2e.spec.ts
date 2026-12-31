/**
 * End-to-end flow against a real PostgreSQL database, with SupplyTrack,
 * CliniTrack and the SMS gateway replaced by in-memory fakes.
 *
 * Opt-in: runs only when E2E_DATABASE_URL is set. It TRUNCATES every table in
 * that database, so never point it at a database you care about.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { addDays, startOfDay } from '../src/domain/dispensing';
import { IntegrationError } from '../src/integrations/http';
import { ClinitrackClient } from '../src/integrations/clinitrack.client';
import { OutboxService } from '../src/integrations/outbox.service';
import { SmsProvider } from '../src/integrations/sms.provider';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { NotificationsService } from '../src/refills/notifications.service';
import { RefillsService } from '../src/refills/refills.service';
import { seedSampleData } from '../src/seed/sample-data';
import { contractErrors } from './contracts';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

class FakeSupplyTrack extends SupplyTrackClient {
  reservations: { id: string; storeId: string; hptCode: string; quantity: number; allocations: { batchNumber: string; quantity: number }[]; committed: boolean; released: boolean }[] = [];
  returns: any[] = [];
  /** Set to make SupplyTrack fail to answer about stock, or to deduct dispensed stock. */
  stockError: Error | null = null;
  commitError: Error | null = null;
  /** Like SupplyTrack's HMIS API, which holds no reservations. */
  holdsReservations = true;
  unreportedStock(id: string) {
    const r = this.reservations.find((x) => x.id === id);
    return this.holdsReservations || !r ? null : { storeId: r.storeId, hptCode: r.hptCode, batches: r.allocations };
  }
  async getBatches() {
    if (this.stockError) throw this.stockError;
    return [
      { batchNumber: 'LATE', expiryDate: addDays(new Date(), 400), quantityAvailable: 1000 },
      { batchNumber: 'SOON', expiryDate: addDays(new Date(), 200), quantityAvailable: 50 },
    ];
  }
  async reserve(req: Parameters<SupplyTrackClient['reserve']>[0]) {
    const id = `res-${this.reservations.length + 1}`;
    this.reservations.push({ id, storeId: req.storeId, allocations: req.allocations, hptCode: req.hptCode, quantity: req.allocations.reduce((s, a) => s + a.quantity, 0), committed: false, released: false });
    return { reservationId: id, expiresAt: addDays(new Date(), 1).toISOString() };
  }
  async commit(id: string) {
    if (this.commitError) throw this.commitError;
    this.reservations.find((r) => r.id === id)!.committed = true;
  }
  async release(id: string) {
    this.reservations.find((r) => r.id === id)!.released = true;
  }
  async returnStock(req: unknown) {
    this.returns.push(req);
  }
  added: Parameters<SupplyTrackClient['addStock']>[0][] = [];
  /** Set to make SupplyTrack refuse stock, or not answer. */
  addError: Error | null = null;
  async addStock(req: Parameters<SupplyTrackClient['addStock']>[0]) {
    if (this.addError) throw this.addError;
    this.added.push(req);
    return { receiptNumber: `SR-${this.added.length}`, itemCode: 'ITEM-1', onHand: 1050 + req.quantity };
  }
  stockOutReports: unknown[] = [];
  async submitStockOutReport(report: unknown) {
    this.stockOutReports.push(report);
    return { reference: `ST-SOR-${this.stockOutReports.length}` };
  }
}

class FakeClinitrack extends ClinitrackClient {
  events: { type: string; payload: any }[] = [];
  async deliverEvent(type: string, payload: unknown) {
    this.events.push({ type, payload });
    return { reference: `CT-${this.events.length}` };
  }
}

class FakeSms extends SmsProvider {
  sent: { to: string; body: string }[] = [];
  async send(to: string, body: string, reference: string) {
    this.sent.push({ to, body });
    return { providerMessageId: `sms-${reference}` };
  }
}

const H = (roles: string, user = 'u-pharm-1') => ({ 'x-user-id': user, 'x-user-roles': roles, 'x-facility-id': 'FAC-1' });
const SYSTEM = H('SYSTEM', 'clinitrack');
const PHARMACIST = H('PHARMACIST');

run('PharmTrack end-to-end', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const supply = new FakeSupplyTrack();
  const clinitrack = new FakeClinitrack();
  const sms = new FakeSms();

  beforeAll(async () => {
    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);

    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupplyTrackClient).useValue(supply)
      .overrideProvider(ClinitrackClient).useValue(clinitrack)
      .overrideProvider(SmsProvider).useValue(sms)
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
  const prescription = (over: Record<string, unknown> = {}) => ({
    externalId: `CT-RX-${Math.random().toString(36).slice(2)}`,
    patientId: 'PAT-1',
    encounterId: 'ENC-1',
    prescriberId: 'DR-1',
    facilityId: 'FAC-1',
    storeId: 'STORE-1',
    signedAt: new Date().toISOString(),
    context: { ageMonths: 480, weightKg: 70, diagnoses: [{ system: 'ICD10', code: 'E11.9' }] },
    items: [
      { ref: 'L1', hptCode: 'GE10002', atcCode: 'A10BA02', dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 30, quantity: 60, refills: 2 },
      { ref: 'L2', hptCode: 'GE10160', atcCode: 'J01CA04', dose: 500, doseUnit: 'mg', frequency: 'TDS', frequencyPerDay: 3, route: 'ORAL', durationDays: 7, quantity: 21 },
    ],
    ...over,
  });

  it('rejects calls without credentials and with the wrong role', async () => {
    await api().get('/api/v1/formulary/drugs').expect(401);
    await api().post('/api/v1/formulary/drugs').set(H('PRESCRIBER')).send({}).expect(403);
  });

  it('searches the formulary by name, ATC class and HPT code', async () => {
    const byName = await api().get('/api/v1/formulary/drugs?q=amox').set(PHARMACIST).expect(200);
    expect(byName.body.map((d: any) => d.hptCode)).toEqual(['GE10160']);
    const byClass = await api().get('/api/v1/formulary/drugs?q=N02').set(PHARMACIST).expect(200);
    expect(byClass.body).toHaveLength(2);
    const byHpt = await api().get('/api/v1/formulary/drugs/by-hpt/ge10586').set(PHARMACIST).expect(200);
    expect(byHpt.body.atcHierarchy).toEqual(['B', 'B01', 'B01A', 'B01AA', 'B01AA03']);
  });

  it('validates ATC and HPT codes when creating a drug and versions changes', async () => {
    await api().post('/api/v1/formulary/drugs').set(PHARMACIST)
      .send({ hptCode: 'SAMPLE-HPT-0099', atcCode: 'J01CA', genericName: 'Bad', strength: '1 mg', dosageForm: 'TABLET', route: 'ORAL', packSize: 1, unitOfIssue: 'TABLET' })
      .expect(400);
    const drug = await api().get('/api/v1/formulary/drugs/by-hpt/GE10403').set(PHARMACIST);
    await api().patch(`/api/v1/formulary/drugs/${drug.body.id}`).set(PHARMACIST).send({ formularyStatus: 'RESTRICTED', reason: 'DTC decision' }).expect(200);
    const versions = await api().get(`/api/v1/formulary/drugs/${drug.body.id}/versions`).set(PHARMACIST).expect(200);
    expect(versions.body[0]).toMatchObject({ version: 2, reason: 'DTC decision' });
    const prices = await api().get(`/api/v1/formulary/drugs/${drug.body.id}/prices`).set(PHARMACIST).expect(200);
    expect(prices.body[0]).toMatchObject({ priceListCode: 'DEFAULT', unitPrice: '10' });
  });

  it('returns graded alerts from the real-time safety check', async () => {
    await api().post('/api/v1/allergies').set(SYSTEM)
      .send({ patientId: 'PAT-2', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', severity: 'SEVERE', verificationStatus: 'CONFIRMED', externalId: 'CT-ALG-1' })
      .expect(201);
    const res = await api().post('/api/v1/safety/check').set(H('PRESCRIBER'))
      .send({
        patientId: 'PAT-2',
        context: { pregnant: true },
        items: [
          { ref: 'a', hptCode: 'GE10586', dose: 5, doseUnit: 'mg', frequencyPerDay: 1, route: 'ORAL' },
          { ref: 'b', hptCode: 'GE10403', dose: 400, doseUnit: 'mg', frequencyPerDay: 3, route: 'ORAL' },
          { ref: 'c', hptCode: 'GE10160', dose: 500, doseUnit: 'mg', frequencyPerDay: 3, route: 'ORAL' },
        ],
      })
      .expect(200);
    const types = res.body.alerts.map((a: any) => `${a.type}:${a.severity}`).sort();
    expect(types).toEqual(['ALLERGY:HARD_STOP', 'FORMULARY:WARNING', 'INTERACTION:WARNING', 'PREGNANCY:HARD_STOP']);
    expect(res.body.canSign).toBe(false);
  });

  it('refuses a signed prescription with an unacknowledged warning, accepts it with an override', async () => {
    const body = prescription({
      patientId: 'PAT-3',
      items: [{ ref: 'L1', hptCode: 'GE10177', atcCode: 'N02BE01', dose: 1500, doseUnit: 'mg', frequency: 'QID', frequencyPerDay: 4, route: 'ORAL', durationDays: 3, quantity: 36 }],
    });
    const refused = await api().post('/api/v1/prescriptions').set(SYSTEM).send(body).expect(422);
    const keys = refused.body.unacknowledged.map((a: any) => a.key);
    expect(keys.length).toBe(2);
    const ok = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send({ ...body, overrides: keys.map((key: string) => ({ key, reason: 'Short course under supervision' })) })
      .expect(201);
    expect(ok.body.items[0].safetyAlerts.every((a: any) => a.overrideReason)).toBe(true);
  });

  let orderId: string;
  let scheduleId: string;
  let rxBody: ReturnType<typeof prescription>;

  it('receives a signed prescription idempotently and queues it for dispensing', async () => {
    rxBody = prescription();
    const first = await api().post('/api/v1/prescriptions').set(SYSTEM).send(rxBody).expect(201);
    const again = await api().post('/api/v1/prescriptions').set(SYSTEM).send(rxBody).expect(200);
    expect(again.body.id).toBe(first.body.id);
    expect(first.body.dispenseOrders).toHaveLength(1);
    orderId = first.body.dispenseOrders[0].id;
    scheduleId = first.body.items.find((i: any) => i.hptCode === 'GE10002').refillSchedule.id;
    const queue = await api().get('/api/v1/dispensing/queue?storeId=STORE-1').set(PHARMACIST).expect(200);
    expect(queue.body.map((o: any) => o.id)).toContain(orderId);
  });

  it('verifies, dispenses FEFO via SupplyTrack and bills CliniTrack', async () => {
    await api().post(`/api/v1/dispensing/orders/${orderId}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: 'x', quantity: 1 }] }).expect(409);
    await api().post(`/api/v1/dispensing/orders/${orderId}/verify`).set(PHARMACIST).send({}).expect(200);
    const order = await api().get(`/api/v1/dispensing/orders/${orderId}`).set(PHARMACIST);
    const items = order.body.prescription.items;
    const metformin = items.find((i: any) => i.hptCode === 'GE10002');
    const amox = items.find((i: any) => i.hptCode === 'GE10160');

    // Partial first: 21 amoxicillin only.
    const partial = await api().post(`/api/v1/dispensing/orders/${orderId}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: amox.id, quantity: 21, counsellingNotes: 'Complete the course' }] })
      .expect(200);
    expect(partial.body.status).toBe('PARTIALLY_DISPENSED');
    expect(partial.body.lines[0].batchNumber).toBe('SOON');

    // The fake always reports 50 in batch SOON, so FEFO takes 50 from SOON and 10 from LATE.
    const done = await api().post(`/api/v1/dispensing/orders/${orderId}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: metformin.id, quantity: 60 }] })
      .expect(200);
    expect(done.body.status).toBe('DISPENSED');
    const metLines = done.body.lines.filter((l: any) => l.hptCode === 'GE10002');
    expect(metLines.map((l: any) => [l.batchNumber, Number(l.quantity)])).toEqual([['SOON', 50], ['LATE', 10]]);

    const delivered = await app.get(OutboxService).dispatchDue();
    expect(delivered).toBeGreaterThanOrEqual(4);
    expect(supply.reservations.every((r) => r.committed)).toBe(true);
    const billing = clinitrack.events.filter((e) => e.type === 'dispense.completed');
    expect(billing).toHaveLength(2);
    expect(billing[1]!.payload).toMatchObject({ fillType: 'INITIAL', fillSequence: 0, prescriptionExternalId: rxBody.externalId });
    expect(billing[1]!.payload.lines[0]).toMatchObject({ hptCode: 'GE10002', atcCode: 'A10BA02', unitPrice: 10 });
    const lines = await prisma.dispenseLine.findMany({ where: { dispenseOrderId: orderId } });
    expect(lines.every((l) => l.billingStatus === 'SENT' && l.billingRef)).toBe(true);
  });

  it('starts the refill schedule after the first fill and sends SMS reminders', async () => {
    const s = await api().get(`/api/v1/refills/${scheduleId}`).set(PHARMACIST).expect(200);
    expect(s.body.refillsUsed).toBe(0);
    expect(startOfDay(new Date(s.body.nextDueDate))).toEqual(addDays(startOfDay(new Date()), 30));

    await api().put('/api/v1/patients/PAT-1/contact-preferences').set(SYSTEM).send({ firstName: 'Amina', phone: '0712 345 678', smsOptIn: true, language: 'sw' }).expect(200);
    await api().put('/api/v1/facilities/FAC-1/profile').set(H('ADMINISTRATOR', 'admin')).send({ name: 'Synergy Clinic', phone: '0700 000 000' }).expect(200);

    const pref = await api().get('/api/v1/patients/PAT-1/contact-preferences').set(PHARMACIST).expect(200);
    expect(pref.body).toMatchObject({ smsOptIn: true, phoneE164: '+254712345678' });

    const refills = app.get(RefillsService);
    const reminderDay = addDays(new Date(s.body.nextDueDate), -3);
    expect((await refills.runDailyReminders(reminderDay)).queued).toBe(1);
    expect((await refills.runDailyReminders(reminderDay)).queued).toBe(1); // re-run: same dedupe key, no second SMS
    await app.get(NotificationsService).sendDue();
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]).toMatchObject({ to: '+254712345678' });
    expect(sms.sent[0]!.body).toContain('Habari Amina');
    expect(sms.sent[0]!.body).toContain('Synergy Clinic');
  });

  it('flags an early refill at verification and bills the refill as a refill', async () => {
    const order = await api().post(`/api/v1/refills/${scheduleId}/request`).set(PHARMACIST).send({}).expect(201);
    await api().post(`/api/v1/refills/${scheduleId}/request`).set(PHARMACIST).send({}).expect(409);
    const blocked = await api().post(`/api/v1/dispensing/orders/${order.body.id}/verify`).set(PHARMACIST).send({}).expect(422);
    const early = blocked.body.unacknowledged.find((a: any) => a.type === 'EARLY_REFILL');
    expect(early).toBeDefined();
    await api().post(`/api/v1/dispensing/orders/${order.body.id}/verify`).set(PHARMACIST)
      .send({ overrides: [{ key: early.key, reason: 'Patient travelling upcountry for a month' }] })
      .expect(200);
    const item = (await prisma.refillSchedule.findUniqueOrThrow({ where: { id: scheduleId } })).prescriptionItemId;
    const done = await api().post(`/api/v1/dispensing/orders/${order.body.id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: item, quantity: 60 }], priceListCode: 'SHA' })
      .expect(200);
    expect(done.body.status).toBe('DISPENSED');
    const s = await prisma.refillSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
    expect(s.refillsUsed).toBe(1);

    await app.get(OutboxService).dispatchDue();
    const refillBill = clinitrack.events.filter((e) => e.type === 'dispense.completed').pop()!;
    expect(refillBill.payload).toMatchObject({ fillType: 'REFILL', fillSequence: 1, priceListCode: 'SHA' });

    // Two 30-day fills on the same day: covered, collected 30 days early, nothing late.
    const adh = await api().get(`/api/v1/refills/${scheduleId}/adherence`).set(PHARMACIST).expect(200);
    expect(adh.body).toMatchObject({ fills: 2, daysOfSupplyPerFill: 30, averageDaysLate: -30, lateRefills: 0, pdc: 1 });
    const report = await api().get('/api/v1/reports/adherence').query({ facilityId: 'FAC-1' }).set(PHARMACIST).expect(200);
    expect(report.body.rows.find((r: { scheduleId: string }) => r.scheduleId === scheduleId)).toMatchObject({ patientId: 'PAT-1', fills: 2, pdc: 1, adherent: true });
    expect(report.body.summary).toMatchObject({ pctAdherent: 100, lateRefills: 0 });
    const firstRow = await api().get('/api/v1/reports/adherence').query({ facilityId: 'FAC-1', limit: 1 }).set(PHARMACIST).expect(200);
    expect(firstRow.body.rows).toHaveLength(1);
    expect(firstRow.body.totalRows).toBe(report.body.totalRows);
    const csv = await api().get('/api/v1/reports/adherence').query({ facilityId: 'FAC-1', format: 'csv' }).set(PHARMACIST).expect(200);
    expect(csv.text.split('\n')[0]).toContain('pdc_pct');
    expect(await prisma.patientAccessLog.count({ where: { patientId: 'PAT-1', action: 'reports.adherence' } })).toBe(3); // two reads and the CSV
  });

  it('refills two medicines on the same prescription, and re-requests a cancelled refill', async () => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send(prescription({
        patientId: 'PAT-7',
        items: [
          { ref: 'L1', hptCode: 'GE10002', atcCode: 'A10BA02', dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 30, quantity: 60, refills: 2 },
          { ref: 'L2', hptCode: 'GE10012', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 30, quantity: 30, refills: 2 },
        ],
      }))
      .expect(201);
    const id = rx.body.dispenseOrders[0].id;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
      .send({ lines: rx.body.items.map((i: { id: string; quantity: string }) => ({ prescriptionItemId: i.id, quantity: Number(i.quantity) })) })
      .expect(200);
    const schedules = await prisma.refillSchedule.findMany({ where: { patientId: 'PAT-7' } });
    expect(schedules).toHaveLength(2);
    // Both medicines' first refill: each is fill 1 of its own item.
    const first = await api().post(`/api/v1/refills/${schedules[0]!.id}/request`).set(PHARMACIST).send({}).expect(201);
    const second = await api().post(`/api/v1/refills/${schedules[1]!.id}/request`).set(PHARMACIST).send({}).expect(201);
    expect([first.body.fillSequence, second.body.fillSequence]).toEqual([1, 1]);

    // Totals per status, and paging through the open refills without overlap.
    const sum = await api().get('/api/v1/refills/summary').query({ facilityId: 'FAC-1' }).set(PHARMACIST).expect(200);
    expect(sum.body.open).toBe(sum.body.counts.UPCOMING + sum.body.counts.DUE + sum.body.counts.OVERDUE);
    const all = await api().get('/api/v1/refills').query({ facilityId: 'FAC-1' }).set(PHARMACIST).expect(200);
    expect(all.body).toHaveLength(sum.body.open);
    const p1 = await api().get('/api/v1/refills').query({ facilityId: 'FAC-1', limit: 1, offset: 0 }).set(PHARMACIST).expect(200);
    const p2 = await api().get('/api/v1/refills').query({ facilityId: 'FAC-1', limit: 1, offset: 1 }).set(PHARMACIST).expect(200);
    expect([p1.body[0].id, p2.body[0].id]).toEqual(all.body.slice(0, 2).map((r: { id: string }) => r.id));
    await api().get('/api/v1/refills').query({ limit: 501 }).set(PHARMACIST).expect(400);
    await api().get('/api/v1/refills').query({ status: 'LATE' }).set(PHARMACIST).expect(400);
    // A cancelled refill can be requested again.
    await api().post(`/api/v1/dispensing/orders/${first.body.id}/cancel`).set(PHARMACIST).send({ reason: 'Patient did not come' }).expect(200);
    const again = await api().post(`/api/v1/refills/${schedules[0]!.id}/request`).set(PHARMACIST).send({}).expect(201);
    expect(again.body).toMatchObject({ fillSequence: 1, kind: 'REFILL' });
  });

  it('requires a different witness for controlled drugs', async () => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send(prescription({ patientId: 'PAT-4', items: [{ ref: 'L1', hptCode: 'GE12856', atcCode: 'N02AA01', dose: 10, doseUnit: 'mg', frequency: 'Q4H', frequencyPerDay: 6, route: 'ORAL', durationDays: 2, quantity: 12 }] }))
      .expect(201);
    const id = rx.body.dispenseOrders[0].id;
    const itemId = rx.body.items[0].id;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: itemId, quantity: 12 }] }).expect(400);
    await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: itemId, quantity: 12, witnessedBy: 'u-pharm-1' }] }).expect(400);
    const ok = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: itemId, quantity: 12, witnessedBy: 'u-pharm-2' }] })
      .expect(200);
    expect(ok.body.lines[0].controlledEntry).toMatchObject({ dispensedBy: 'u-pharm-1', witnessedBy: 'u-pharm-2' });

    // The entry shows in the controlled-drug register, and reading it is logged against the patient.
    const reg = await api().get('/api/v1/reports/controlled-drugs').query({ facilityId: 'FAC-1' }).set(PHARMACIST).expect(200);
    const entry = reg.body.entries.find((e: { patientId: string }) => e.patientId === 'PAT-4');
    expect(entry).toMatchObject({ hptCode: 'GE12856', quantity: 12, quantityReturned: 0, dispensedBy: 'u-pharm-1', witnessedBy: 'u-pharm-2', storeId: expect.any(String) });
    expect(reg.body.totals.find((t: { hptCode: string }) => t.hptCode === 'GE12856')).toMatchObject({ issued: 12, net: 12 });
    // Entries page; the totals still cover the whole period.
    const one = await api().get('/api/v1/reports/controlled-drugs').query({ facilityId: 'FAC-1', limit: 1 }).set(PHARMACIST).expect(200);
    expect(one.body.entries).toHaveLength(1);
    expect(one.body.total).toBe(reg.body.total);
    expect(one.body.totals).toEqual(reg.body.totals);
    await api().get('/api/v1/reports/controlled-drugs').query({ facilityId: 'FAC-OTHER' }).set(PHARMACIST).expect(200)
      .then((r) => expect(r.body.entries).toHaveLength(0));
    const csv = await api().get('/api/v1/reports/controlled-drugs').query({ facilityId: 'FAC-1', format: 'csv' }).set(PHARMACIST).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toContain('witnessed_by');
    expect(csv.text).toContain('u-pharm-2');
    const logs = await prisma.patientAccessLog.findMany({ where: { patientId: 'PAT-4', action: 'reports.controlled-drugs' } });
    expect(logs.length).toBeGreaterThanOrEqual(2);
    await api().get('/api/v1/reports/controlled-drugs').set(H('PHARMACY_TECHNICIAN', 'u-tech')).expect(403);

    // A return of a controlled drug needs a different witness too, and SupplyTrack gets it.
    const lineId = ok.body.lines[0].id;
    await api().post(`/api/v1/dispensing/lines/${lineId}/returns`).set(PHARMACIST).send({ quantity: 2, reason: 'Patient discharged' }).expect(400);
    await api().post(`/api/v1/dispensing/lines/${lineId}/returns`).set(PHARMACIST).send({ quantity: 2, reason: 'Patient discharged', witnessedBy: 'u-pharm-1' }).expect(400);
    await api().post(`/api/v1/dispensing/lines/${lineId}/returns`).set(PHARMACIST).send({ quantity: 2, reason: 'Patient discharged', witnessedBy: 'u-pharm-2' }).expect(201);
    const queued = await prisma.outboxEvent.findFirstOrThrow({ where: { type: 'stock.return', payload: { path: ['reference'], equals: `dispense-line:${lineId}` } } });
    expect(queued.payload).toMatchObject({ hptCode: 'GE12856', quantity: 2, witnessedBy: 'u-pharm-2' });
  });

  it('substitutes only within the substitution group, with a note', async () => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send(prescription({ patientId: 'PAT-5', items: [{ ref: 'L1', hptCode: 'GE10012', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 30, quantity: 30 }] }))
      .expect(201);
    const id = rx.body.dispenseOrders[0].id;
    const itemId = rx.body.items[0].id;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: itemId, quantity: 30, substituteHptCode: 'GE10177', substitutionNote: 'Out of stock' }] })
      .expect(400);
    const ok = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: itemId, quantity: 30, substituteHptCode: 'PH10348', substitutionNote: 'Generic out of stock' }] })
      .expect(200);
    expect(ok.body.lines[0]).toMatchObject({ hptCode: 'PH10348', substitutionNote: 'Generic out of stock' });
    expect(supply.reservations.filter((r) => r.released)).toHaveLength(0);
  });

  it('restocks returns in SupplyTrack and reverses the bill in CliniTrack', async () => {
    const line = await prisma.dispenseLine.findFirstOrThrow({ where: { dispenseOrderId: orderId, hptCode: 'GE10160' } });
    await api().post(`/api/v1/dispensing/lines/${line.id}/returns`).set(PHARMACIST).send({ quantity: 30, reason: 'Too many' }).expect(400);
    await api().post(`/api/v1/dispensing/lines/${line.id}/returns`).set(PHARMACIST).send({ quantity: 7, reason: 'Course stopped by doctor' }).expect(201);
    await app.get(OutboxService).dispatchDue();
    expect(supply.returns.filter((r: any) => r.hptCode === 'GE10160')).toHaveLength(1);
    expect(clinitrack.events.some((e) => e.type === 'dispense.returned' && e.payload.quantity === 7)).toBe(true);
  });

  it('reports consumption coded by ATC and HPT', async () => {
    const res = await api().get('/api/v1/reports/consumption?facilityId=FAC-1').set(PHARMACIST).expect(200);
    const met = res.body.find((r: any) => r.hptCode === 'GE10002');
    // PAT-1's first fill and refill, plus PAT-7's first fill (the two-medicine refill test).
    expect(met).toMatchObject({ atcCode: 'A10BA02', quantity: 180, refillQuantity: 60 });
    const amr = await api().get('/api/v1/reports/antimicrobial-use?facilityId=FAC-1').set(PHARMACIST).expect(200);
    expect(amr.body).toEqual([{ atcClass: 'J01CA', quantity: 14, ddds: null, productsWithoutDdd: 1 }]); // no WHO DDD loaded in the sample data
  });

  it('replays a retried write with the same Idempotency-Key instead of doing it twice', async () => {
    const body = { patientId: 'PAT-9', agentType: 'NON_DRUG', agentText: 'Latex', severity: 'MILD' };
    const first = await api().post('/api/v1/allergies').set({ ...PHARMACIST, 'idempotency-key': 'alg-retry-1' }).send(body).expect(201);
    const again = await api().post('/api/v1/allergies').set({ ...PHARMACIST, 'idempotency-key': 'alg-retry-1' }).send(body).expect(201);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body.id).toBe(first.body.id);
    expect(await prisma.allergy.count({ where: { patientId: 'PAT-9' } })).toBe(1);
    await api().post('/api/v1/allergies').set({ ...PHARMACIST, 'idempotency-key': 'alg-retry-1' }).send({ ...body, agentText: 'Peanuts' }).expect(422);
    // A failed request is forgotten, so the caller can fix it and retry with the same key.
    await api().post('/api/v1/allergies').set({ ...PHARMACIST, 'idempotency-key': 'alg-retry-2' }).send({ ...body, severity: 'NOPE' }).expect(400);
    await api().post('/api/v1/allergies').set({ ...PHARMACIST, 'idempotency-key': 'alg-retry-2' }).send({ ...body, agentText: 'Plaster' }).expect(201);
  });

  it('handles a SupplyTrack batch recall: lists affected patients and never dispenses the batch', async () => {
    const ev = await api().post('/api/v1/integrations/supplytrack/events').set(SYSTEM)
      .send({ type: 'batch.recalled', payload: { hptCode: 'GE10002', batchNumber: 'SOON', reason: 'Out of specification dissolution', recallClass: 'CLASS_II' } })
      .expect(200);
    expect(ev.body.affectedPatients).toBeGreaterThan(0);
    const recall = await api().get(`/api/v1/integrations/recalls/${ev.body.recallId}`).set(PHARMACIST).expect(200);
    expect(recall.body.affected.map((a: any) => a.patientId)).toContain('PAT-1');

    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send(prescription({ patientId: 'PAT-6', items: [{ ref: 'L1', hptCode: 'GE10002', atcCode: 'A10BA02', dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 30, quantity: 60 }] }))
      .expect(201);
    const id = rx.body.dispenseOrders[0].id;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    const done = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: rx.body.items[0].id, quantity: 60 }] })
      .expect(200);
    expect(done.body.lines.map((l: any) => l.batchNumber)).toEqual(['LATE']);

    await api().post(`/api/v1/integrations/recalls/${ev.body.recallId}/acknowledge`).set(PHARMACIST).expect(200);
    const open = await api().get('/api/v1/integrations/recalls?open=true').set(PHARMACIST).expect(200);
    expect(open.body).toHaveLength(0);
  });

  it('lets a batch be dispensed again once SupplyTrack withdraws its recall', async () => {
    const send = (type: string, payload: Record<string, unknown>) =>
      api().post('/api/v1/integrations/supplytrack/events').set(SYSTEM).send({ type, payload }).expect(200);
    await send('batch.recalled', { hptCode: 'GE10012', batchNumber: 'SOON', reason: 'Raised in error' });
    const dispenseOne = async (patientId: string) => {
      const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
        .send(prescription({ patientId, items: [{ ref: 'L1', hptCode: 'GE10012', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 3, quantity: 3 }] }))
        .expect(201);
      const id = rx.body.dispenseOrders[0].id;
      await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
      const done = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST)
        .send({ lines: [{ prescriptionItemId: rx.body.items[0].id, quantity: 3 }] })
        .expect(200);
      return done.body.lines.map((l: any) => l.batchNumber);
    };
    expect(await dispenseOne('PAT-W1')).toEqual(['LATE']);

    const w = await send('batch.recall_withdrawn', { hptCode: 'GE10012', batchNumber: 'SOON', reason: 'Recall raised in error' });
    expect(w.body.withdrawn).toBe(true);
    expect(await dispenseOne('PAT-W2')).toEqual(['SOON']);
    const open = await api().get('/api/v1/integrations/recalls?open=true').set(PHARMACIST).expect(200);
    expect(open.body.map((r: any) => r.hptCode)).not.toContain('GE10012');

    // A withdrawal for a batch PharmTrack never heard of is ignored; a fresh recall blocks the batch again.
    expect((await send('batch.recall_withdrawn', { hptCode: 'GE10012', batchNumber: 'NEVER' })).body.withdrawn).toBe(false);
    await send('batch.recalled', { hptCode: 'GE10012', batchNumber: 'SOON', reason: 'Confirmed this time' });
    expect(await dispenseOne('PAT-W3')).toEqual(['LATE']);
  });

  it('keeps a part-filled order open when everything handed over so far is returned', async () => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM)
      .send(prescription({ patientId: 'PAT-R1', items: [{ ref: 'L1', hptCode: 'GE10012', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 6, quantity: 6 }] }))
      .expect(201);
    const id = rx.body.dispenseOrders[0].id;
    const itemId = rx.body.items[0].id;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    const part = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: itemId, quantity: 2 }] }).expect(200);
    expect(part.body.status).toBe('PARTIALLY_DISPENSED');
    const back = await api().post(`/api/v1/dispensing/lines/${part.body.lines[0].id}/returns`).set(PHARMACIST).send({ quantity: 2, reason: 'Wrong strength handed over' }).expect(201);
    expect(back.body.status).toBe('PARTIALLY_DISPENSED');
    const rest = await api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: itemId, quantity: 6 }] }).expect(200);
    expect(rest.body.status).toBe('DISPENSED');
  });

  /** A verified order for one patient, ready to dispense. */
  const verified = async (patientId: string, items: Record<string, unknown>[]) => {
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM).send(prescription({ patientId, items })).expect(201);
    const id = rx.body.dispenseOrders[0].id as string;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    const itemId = (hpt: string) => rx.body.items.find((i: any) => i.hptCode === hpt).id as string;
    return { id, itemId, externalId: rx.body.externalId as string };
  };
  const PARACETAMOL = { ref: 'P', hptCode: 'GE10177', atcCode: 'N02BE01', dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 10, quantity: 20 };
  const AMLODIPINE = { ref: 'A', hptCode: 'PH10348', atcCode: 'C08CA01', dose: 5, doseUnit: 'mg', frequency: 'OD', frequencyPerDay: 1, route: 'ORAL', durationDays: 30, quantity: 30 };
  const outboxFor = (type: string, path: string, equals: string) => prisma.outboxEvent.findFirstOrThrow({ where: { type, payload: { path: [path], equals } } });
  const dueNow = () => prisma.outboxEvent.updateMany({ where: { status: 'PENDING' }, data: { nextAttemptAt: new Date(0) } });

  it('shows live SupplyTrack stock for the order and its substitutes', async () => {
    const o = await verified('PAT-S1', [AMLODIPINE, { ...PARACETAMOL, quantity: 20 }]);
    const stock = (await api().get(`/api/v1/dispensing/orders/${o.id}/stock`).set(H('PHARMACY_TECHNICIAN', 'u-tech')).expect(200)).body;
    expect(stock.storeId).toBe('STORE-1');
    const aml = stock.items.find((i: any) => i.prescriptionItemId === o.itemId('PH10348'));
    expect(aml.needed).toBe(30);
    expect(aml.options[0]).toMatchObject({ hptCode: 'PH10348', substitute: false, status: 'OK', available: 1050, usable: 1050, nearestExpiry: addDays(new Date(), 200).toISOString().slice(0, 10) });
    expect(aml.options.filter((x: any) => x.substitute).length).toBeGreaterThan(0);

    // SupplyTrack not answering leaves the level unknown; the order still opens.
    supply.stockError = new IntegrationError('GET /stock -> 503: down', 503);
    try {
      const down = (await api().get(`/api/v1/dispensing/orders/${o.id}/stock`).set(PHARMACIST).expect(200)).body;
      expect(down.items[0].options[0]).toMatchObject({ status: 'UNKNOWN', available: null, message: 'SupplyTrack did not answer.' });
    } finally {
      supply.stockError = null;
    }
    await api().get(`/api/v1/dispensing/orders/${o.id}/stock`).set(H('PRESCRIBER')).expect(403);
  });

  it('does not count stock already dispensed that SupplyTrack has not deducted yet', async () => {
    const usable = async (id: string) => (await api().get(`/api/v1/dispensing/orders/${id}/stock`).set(PHARMACIST).expect(200)).body.items[0].options[0].usable;
    const a = await verified('PAT-S2', [PARACETAMOL]);
    const b = await verified('PAT-S3', [{ ...PARACETAMOL, quantity: 40 }]);
    await app.get(OutboxService).dispatchDue();
    supply.holdsReservations = false;
    try {
      expect(await usable(b.id)).toBe(1050);
      await api().post(`/api/v1/dispensing/orders/${a.id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: a.itemId('GE10177'), quantity: 20 }] }).expect(200);
      expect(await usable(b.id)).toBe(1030);
      // 30 are left in the batch expiring first, so the next patient gets the last 10 from the other one.
      const next = await api().post(`/api/v1/dispensing/orders/${b.id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: b.itemId('GE10177'), quantity: 40 }] }).expect(200);
      expect(next.body.lines.map((l: any) => [l.batchNumber, Number(l.quantity)])).toEqual([['SOON', 30], ['LATE', 10]]);
    } finally {
      supply.holdsReservations = true;
      await app.get(OutboxService).dispatchDue();
    }
  });

  it('takes several medicines back from a ward: all restocked and credited, or none', async () => {
    const o = await verified('PAT-WARD', [PARACETAMOL, AMLODIPINE]);
    const done = await api().post(`/api/v1/dispensing/orders/${o.id}/dispense`).set(PHARMACIST)
      .send({ lines: [{ prescriptionItemId: o.itemId('GE10177'), quantity: 20 }, { prescriptionItemId: o.itemId('PH10348'), quantity: 30 }] }).expect(200);
    const line = (hpt: string) => done.body.lines.find((l: any) => l.hptCode === hpt).id as string;
    await app.get(OutboxService).dispatchDue();

    const find = async (q: string, who = PHARMACIST) => (await api().get('/api/v1/dispensing/returnable').query({ q }).set(who).expect(200)).body;
    expect((await find('pat-ward')).map((l: any) => [l.hptCode, l.returnable]).sort()).toEqual([['GE10177', 20], ['PH10348', 30]]);
    expect(await find(o.externalId)).toHaveLength(2);
    expect(await find('PAT-WAR')).toEqual([]);
    expect((await api().get('/api/v1/dispensing/returnable').query({ q: 'PAT-WARD', facilityId: 'FAC-OTHER' }).set(PHARMACIST).expect(200)).body).toEqual([]);
    await api().get('/api/v1/dispensing/returnable').query({ q: 'PAT-WARD' }).set(H('PHARMACY_TECHNICIAN', 'u-tech')).expect(403);
    expect(await prisma.patientAccessLog.count({ where: { patientId: 'PAT-WARD', action: 'returns.search' } })).toBeGreaterThan(0);

    const back = (body: Record<string, unknown>) => api().post('/api/v1/dispensing/returns').set(PHARMACIST).send({ source: 'WARD', ward: 'Ward 3B', reason: 'Patient discharged', ...body });
    // One quantity too many: nothing at all is recorded.
    await back({ lines: [{ dispenseLineId: line('GE10177'), quantity: 5 }, { dispenseLineId: line('PH10348'), quantity: 31 }] }).expect(400);
    await back({ lines: [{ dispenseLineId: line('GE10177'), quantity: 5 }, { dispenseLineId: line('GE10177'), quantity: 5 }] }).expect(400);
    await back({ ward: ' ', lines: [{ dispenseLineId: line('GE10177'), quantity: 5 }] }).expect(400);
    expect((await find('PAT-WARD')).map((l: any) => l.quantityReturned)).toEqual([0, 0]);

    const part = await back({ lines: [{ dispenseLineId: line('GE10177'), quantity: 5 }, { dispenseLineId: line('PH10348'), quantity: 30 }] }).expect(201);
    expect(part.body).toEqual({ returned: 2, dispenseOrderIds: [o.id] });
    await app.get(OutboxService).dispatchDue();
    expect(supply.returns).toContainEqual(expect.objectContaining({ hptCode: 'GE10177', batchNumber: 'SOON', quantity: 5, storeId: 'STORE-1', reason: 'Ward return (Ward 3B): Patient discharged' }));
    expect(clinitrack.events.filter((e) => e.type === 'dispense.returned' && [line('GE10177'), line('PH10348')].includes(e.payload.dispenseLineId))).toHaveLength(2);

    // Only the medicine that came back whole has its bill reversed.
    const after = (await api().get(`/api/v1/dispensing/orders/${o.id}`).set(PHARMACIST).expect(200)).body;
    expect(after.status).toBe('DISPENSED');
    expect(Object.fromEntries(after.lines.map((l: any) => [l.hptCode, l.billingStatus]))).toEqual({ GE10177: 'SENT', PH10348: 'REVERSED' });

    // Two people returning the last units at the same moment: one of them is told no.
    const twice = await Promise.all([1, 2].map(() => back({ lines: [{ dispenseLineId: line('GE10177'), quantity: 15 }] })));
    expect(twice.filter((x) => x.status === 201)).toHaveLength(1);
    expect(twice.filter((x) => [400, 409].includes(x.status))).toHaveLength(1);
    expect((await api().get(`/api/v1/dispensing/orders/${o.id}`).set(PHARMACIST).expect(200)).body.status).toBe('RETURNED');
    expect(await find('PAT-WARD')).toEqual([]);
  });

  it('needs a witness when a controlled drug is among the ward returns', async () => {
    const morphine = await prisma.dispenseLine.findFirstOrThrow({ where: { hptCode: 'GE12856', quantityReturned: { lt: prisma.dispenseLine.fields.quantity } } });
    const back = (witnessedBy?: string) => api().post('/api/v1/dispensing/returns').set(PHARMACIST).send({ source: 'WARD', ward: 'Ward 1', reason: 'Not used', witnessedBy, lines: [{ dispenseLineId: morphine.id, quantity: 1 }] });
    await back().expect(400);
    await back('u-pharm-1').expect(400);
    await back('u-pharm-2').expect(201);
  });

  describe('adding stock', () => {
    const body = { storeId: 'STORE-1', hptCode: 'GE10177', batchNumber: ' NEW-1 ', expiryDate: '2099-08-31', quantity: 200, source: 'Delivery note 4471' };
    const add = (over: Record<string, unknown> = {}, who = PHARMACIST) => api().post('/api/v1/dispensing/stock').set(who).send({ ...body, ...over });

    it('shows what the store holds, and adds to it in SupplyTrack at once, once per key', async () => {
      const now = await api().get('/api/v1/dispensing/stock').query({ storeId: 'STORE-1', hptCode: 'ge10177' }).set(PHARMACIST).expect(200);
      expect(now.body).toMatchObject({ available: expect.any(Number), batches: [{ batchNumber: 'LATE' }, { batchNumber: 'SOON' }] });

      const first = await add().set('idempotency-key', 'add-1').expect(201);
      expect(first.body).toEqual({ storeId: 'STORE-1', hptCode: 'GE10177', batchNumber: 'NEW-1', quantity: 200, receiptNumber: 'SR-1', onHand: 1250 });
      const again = await add().set('idempotency-key', 'add-1').expect(201);
      expect(again.body).toEqual(first.body);
      expect(supply.added).toEqual([expect.objectContaining({ storeId: 'STORE-1', hptCode: 'GE10177', batchNumber: 'NEW-1', expiryDate: '2099-08-31', quantity: 200, addedBy: 'u-pharm-1', idempotencyKey: 'stock.add:u-pharm-1:add-1' })]);
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'stock.add' } });
      expect(log).toMatchObject({ actorId: 'u-pharm-1', entityId: 'STORE-1/GE10177/NEW-1', after: expect.objectContaining({ quantity: 200, receiptNumber: 'SR-1', source: 'Delivery note 4471' }) });
    });

    it('refuses expired, recalled and unwitnessed stock, other roles, and pharmacies that are switched off', async () => {
      const before = supply.added.length;
      await add({ expiryDate: '2020-01-31' }).expect(400);
      await add({ expiryDate: '31/08/2099' }).expect(400);
      await add({ quantity: 0 }).expect(400);
      await add({ source: '   ' }).expect(400);
      await add({ hptCode: 'GE00000' }).expect(404);
      await add({}, H('PHARMACY_TECHNICIAN', 'u-tech')).expect(403);
      await prisma.batchRecall.create({ data: { hptCode: 'GE10177', batchNumber: 'BAD-1', reason: 'Contaminated' } });
      expect((await add({ batchNumber: 'BAD-1' }).expect(409)).body.message).toMatch(/recalled/);
      await add({ hptCode: 'GE12856' }).expect(400);
      await add({ hptCode: 'GE12856', witnessedBy: 'u-pharm-1' }).expect(400);
      const off = await prisma.pharmacy.create({ data: { id: 'STORE-OFF', name: 'Old pharmacy', active: false, facility: { connectOrCreate: { where: { id: 'FAC-1' }, create: { id: 'FAC-1', name: 'FAC-1' } } } } });
      await add({ storeId: off.id }).expect(400);
      await prisma.pharmacy.delete({ where: { id: off.id } });
      expect(supply.added).toHaveLength(before);
      await add({ hptCode: 'GE12856', witnessedBy: 'u-pharm-2' }).expect(201);
      expect(supply.added.at(-1)).toMatchObject({ hptCode: 'GE12856', witnessedBy: 'u-pharm-2' });
    });

    it("passes on SupplyTrack's refusals, and says a lost answer is safe to try again", async () => {
      const refuse = async (e: IntegrationError) => {
        supply.addError = e;
        try {
          return await add().set('idempotency-key', 'add-2');
        } finally {
          supply.addError = null;
        }
      };
      const candidates = [{ itemCode: 'PARA-A', name: 'Brand A' }, { itemCode: 'PARA-B', name: 'Brand B' }];
      const choose = await refuse(new IntegrationError('x', 400, false, { message: 'Say which one was added', code: 'ITEM_CHOICE_REQUIRED', candidates }));
      expect(choose).toMatchObject({ status: 400, body: { message: 'Say which one was added', code: 'ITEM_CHOICE_REQUIRED', candidates } });
      expect(await refuse(new IntegrationError('x', 403, false))).toMatchObject({ status: 502, body: { message: expect.stringMatching(/permission to add stock/) } });
      expect(await refuse(new IntegrationError('POST -> 404: Cannot POST /x', 404, false))).toMatchObject({ status: 502, body: { message: expect.stringMatching(/updated first/) } });
      expect(await refuse(new IntegrationError('timed out'))).toMatchObject({ status: 502, body: { message: expect.stringMatching(/never added twice/) } });
      // The same key goes through afterwards.
      await add({ itemCode: 'PARA-A' }).set('idempotency-key', 'add-2').expect(201);
      expect(supply.added.at(-1)).toMatchObject({ itemCode: 'PARA-A', idempotencyKey: 'stock.add:u-pharm-1:add-2' });
    });
  });

  it('holds a return until the dispense it undoes has reached SupplyTrack and CliniTrack', async () => {
    const o = await verified('PAT-ORDER', [PARACETAMOL]);
    await app.get(OutboxService).dispatchDue();
    supply.commitError = new IntegrationError('down', 503);
    try {
      const done = await api().post(`/api/v1/dispensing/orders/${o.id}/dispense`).set(PHARMACIST).send({ lines: [{ prescriptionItemId: o.itemId('GE10177'), quantity: 20 }] }).expect(200);
      const lineId = done.body.lines[0].id as string;
      // CliniTrack's message is held back as if its delivery had failed.
      await prisma.outboxEvent.updateMany({ where: { type: 'dispense.completed', status: 'PENDING' }, data: { nextAttemptAt: addDays(new Date(), 1) } });
      await api().post(`/api/v1/dispensing/lines/${lineId}/returns`).set(PHARMACIST).send({ quantity: 20, reason: 'Refused by the patient' }).expect(201);
      const returnsBefore = supply.returns.length;
      await app.get(OutboxService).dispatchDue();
      const stockReturn = () => outboxFor('stock.return', 'reference', `dispense-line:${lineId}`);
      const billReturn = () => outboxFor('dispense.returned', 'dispenseLineId', lineId);
      expect(supply.returns).toHaveLength(returnsBefore);
      expect(await stockReturn()).toMatchObject({ status: 'PENDING', attempts: 0 });
      expect(await billReturn()).toMatchObject({ status: 'PENDING', attempts: 0 });

      supply.commitError = null;
      await dueNow();
      await app.get(OutboxService).dispatchDue();
      expect((await stockReturn()).status).toBe('DELIVERED');
      expect((await billReturn()).status).toBe('DELIVERED');
      expect((await prisma.dispenseLine.findUniqueOrThrow({ where: { id: lineId } })).billingStatus).toBe('REVERSED');
    } finally {
      supply.commitError = null;
    }
  });

  it('records stock-out alerts from SupplyTrack and rejects malformed events', async () => {
    await api().post('/api/v1/integrations/supplytrack/events').set(SYSTEM).send({ type: 'stock.out', payload: { storeId: 'STORE-1', hptCode: 'GE10012' } }).expect(200);
    await api().post('/api/v1/integrations/supplytrack/events').set(SYSTEM).send({ type: 'stock.out', payload: { hptCode: 'X' } }).expect(400);
    await api().post('/api/v1/integrations/supplytrack/events').set(PHARMACIST).send({ type: 'stock.out', payload: {} }).expect(403);
    // SupplyTrack's own fixed token (SUPPLYTRACK_EVENTS_TOKEN) works without SSO; a wrong one falls back to sign-in and is refused.
    process.env.SUPPLYTRACK_EVENTS_TOKEN = 'st-events-token-0123456789';
    try {
      await api().post('/api/v1/integrations/supplytrack/events').set('authorization', 'Bearer st-events-token-0123456789').send({ type: 'stock.restored', payload: { storeId: 'STORE-1', hptCode: 'GE10012' } }).expect(200);
      await api().post('/api/v1/integrations/supplytrack/events').set('authorization', 'Bearer wrong-token-0123456789').send({ type: 'stock.out', payload: { storeId: 'STORE-1', hptCode: 'GE10012' } }).expect(401);
      await api().post('/api/v1/integrations/supplytrack/events').set(SYSTEM).send({ type: 'stock.out', payload: { storeId: 'STORE-1', hptCode: 'GE10012' } }).expect(200);
    } finally {
      delete process.env.SUPPLYTRACK_EVENTS_TOKEN;
    }
    const alerts = await api().get('/api/v1/integrations/stock-alerts?storeId=STORE-1').set(PHARMACIST).expect(200);
    expect(alerts.body).toEqual([expect.objectContaining({ hptCode: 'GE10012', status: 'OUT' })]);
  });

  it('shows the integration queue and lets an administrator retry a dead message', async () => {
    const dead = await prisma.outboxEvent.create({
      data: { destination: 'CLINITRACK', type: 'prescription.accepted', idempotencyKey: 'dead-1', payload: { prescriptionId: 'x' }, status: 'DEAD', attempts: 10, lastError: '400 bad request' },
    });
    const summary = await api().get('/api/v1/integrations/summary').set(PHARMACIST).expect(200);
    expect(summary.body.outbox).toContainEqual({ destination: 'CLINITRACK', status: 'DEAD', count: 1 });
    await api().post(`/api/v1/integrations/outbox/${dead.id}/retry`).set(PHARMACIST).expect(403);
    const retried = await api().post(`/api/v1/integrations/outbox/${dead.id}/retry`).set(H('ADMINISTRATOR', 'admin')).expect(200);
    expect(retried.body).toMatchObject({ status: 'PENDING', attempts: 0 });
    await prisma.outboxEvent.delete({ where: { id: dead.id } });
  });

  it('only ever sends events that match the published contracts in docs/api/events', async () => {
    await app.get(OutboxService).dispatchDue();
    const types = new Set(clinitrack.events.map((e) => e.type));
    expect([...types].sort()).toEqual(['allergy.recorded', 'dispense.cancelled', 'dispense.completed', 'dispense.returned', 'drug.upserted', 'prescription.accepted']);
    for (const e of clinitrack.events) expect(contractErrors(e.type, e.payload)).toEqual([]);
    const supplyEvents = await prisma.outboxEvent.findMany({ where: { destination: 'SUPPLYTRACK' } });
    for (const e of supplyEvents) expect(contractErrors(`supplytrack.${e.type}`, e.payload)).toEqual([]);
  });
});
