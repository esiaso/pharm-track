/**
 * Billing checks before dispensing and over-the-counter sales, against a real
 * PostgreSQL with CliniTrack, SupplyTrack and SMS replaced by fakes.
 * Opt-in like flow.e2e.spec.ts: it TRUNCATES the database in E2E_DATABASE_URL.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { addDays } from '../src/domain/dispensing';
import { ClinitrackClient } from '../src/integrations/clinitrack.client';
import type { LineBilling, Sale, SaleRequest } from '../src/integrations/clinitrack/billing-calls';
import { IntegrationError } from '../src/integrations/http';
import { OutboxService } from '../src/integrations/outbox.service';
import { SmsProvider } from '../src/integrations/sms.provider';
import { SupplyTrackClient } from '../src/integrations/supplytrack.client';
import { seedSampleData } from '../src/seed/sample-data';
import { contractErrors } from './contracts';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

class FakeSupplyTrack extends SupplyTrackClient {
  available = 1000;
  reserved = 0;
  async getBatches() {
    return [{ batchNumber: 'B1', expiryDate: addDays(new Date(), 400), quantityAvailable: this.available }];
  }
  async reserve() {
    this.reserved++;
    return { reservationId: `res-${this.reserved}`, expiresAt: addDays(new Date(), 1).toISOString() };
  }
  async commit() {}
  async release() {}
  async returnStock() {}
  async addStock() {
    return {} as never;
  }
  async submitStockOutReport() {
    return {};
  }
}

const DUPLICATE = { id: randomUUID(), fileNumber: 'F-0009', name: 'Jane Doe', dateOfBirth: '1990-01-01', sex: 'FEMALE', reason: 'Same phone number' };

class FakeClinitrack extends ClinitrackClient {
  events: { type: string; payload: any }[] = [];
  /** By order item id; anything else is paid. */
  states = new Map<string, Partial<LineBilling>>();
  mode: 'ok' | 'down' | 'old' = 'ok';
  sales: SaleRequest[] = [];
  refuse: IntegrationError | null = null;
  async deliverEvent(type: string, payload: any) {
    this.events.push({ type, payload });
    return { reference: 'BILL-1' };
  }
  async billing(refs: string[]) {
    if (this.mode === 'down') throw new IntegrationError('no answer', undefined, true);
    if (this.mode === 'old') return null;
    return refs.map((id): LineBilling => ({ id, state: 'PAID', clear: true, message: 'Paid', accountNumber: 'INV-1', chargedKes: 100, patientKes: 100, dueKes: 0, payers: [], receipts: [{ number: 'RCT-1', method: 'CASH', at: new Date().toISOString() }], ...this.states.get(id) }));
  }
  async customers(facilityCode: string, q: string) {
    return q === 'F-0009' && facilityCode === 'FAC-1' ? [DUPLICATE] : [];
  }
  async sell(sale: SaleRequest): Promise<Sale> {
    if (this.refuse) throw this.refuse;
    this.sales.push(sale);
    const items = sale.items.map((i) => ({ id: randomUUID(), ref: i.ref, code: 'X', name: i.name, quantity: i.quantity, billing: {} as never }));
    for (const i of items) this.states.set(i.id, UNPAID);
    return {
      saleId: sale.saleId,
      order: { id: randomUUID(), number: 'RX-7', orderedAt: new Date().toISOString() },
      visit: { id: randomUUID(), number: 'V-7' },
      patient: { id: sale.patientId ?? randomUUID(), fileNumber: 'F-10', name: 'Otieno Owner', sex: 'MALE', dateOfBirth: '1990-05-05' },
      cashierTicket: 'C007',
      items: items.reverse(), // matched by ref, never by place
    };
  }
}
const UNPAID = { state: 'UNPAID', clear: false, message: 'KES 100.00 to pay', dueKes: 100, receipts: [] };

const H = (roles: string, user = 'u-pharm-1', facility = 'FAC-1') => ({ 'x-user-id': user, 'x-user-roles': roles, 'x-facility-id': facility });
const SYSTEM = H('SYSTEM', 'clinitrack');
const PHARMACIST = H('PHARMACIST');
const ADMIN = H('ADMINISTRATOR', 'admin');

run('Billing checks and over-the-counter sales', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const supply = new FakeSupplyTrack();
  const clinitrack = new FakeClinitrack();

  beforeAll(async () => {
    prisma = new PrismaClient();
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
    await seedSampleData(prisma);
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupplyTrackClient).useValue(supply)
      .overrideProvider(ClinitrackClient).useValue(clinitrack)
      .overrideProvider(SmsProvider).useValue({ send: async () => ({ providerMessageId: 'x' }) })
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
  beforeEach(() => {
    clinitrack.mode = 'ok';
    clinitrack.refuse = null;
    supply.available = 1000;
  });

  const api = () => request(app.getHttpServer());
  /** A verified order of two medicines, the first one with this billing. */
  async function order(first: Partial<LineBilling> | null, over: Record<string, unknown> = {}) {
    const [a, b] = [randomUUID(), randomUUID()];
    if (first) clinitrack.states.set(a, first);
    const item = { dose: 500, doseUnit: 'mg', frequency: 'BD', frequencyPerDay: 2, route: 'ORAL', durationDays: 5, quantity: 10 };
    const rx = await api().post('/api/v1/prescriptions').set(SYSTEM).send({
      externalId: randomUUID(), patientId: randomUUID(), encounterId: 'E', prescriberId: 'DR', facilityId: 'FAC-1', storeId: 'STORE-1', signedAt: new Date().toISOString(), context: { ageMonths: 480 },
      items: [{ ref: a, hptCode: 'GE10002', atcCode: 'A10BA02', ...item }, { ref: b, hptCode: 'GE10177', atcCode: 'N02BE01', ...item }],
      ...over,
    }).expect(201);
    const id = rx.body.dispenseOrders[0].id as string;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    const line = (ref: string) => rx.body.items.find((i: any) => i.externalRef === ref).id as string;
    return { id, a: line(a), b: line(b), refA: a };
  }
  const dispense = (id: string, items: string[], more: Record<string, unknown> = {}, quantity = 10) =>
    api().post(`/api/v1/dispensing/orders/${id}/dispense`).set(PHARMACIST).send({ lines: items.map((prescriptionItemId) => ({ prescriptionItemId, quantity })), ...more });
  const rule = (billingRule: string) => api().put('/api/v1/facilities/FAC-1/profile').set(ADMIN).send({ name: 'Synergy Clinic', billingRule }).expect(200);

  it('shows the billing of an order, and sends the confirmation with the dispense', async () => {
    const o = await order(null);
    const view = await api().get(`/api/v1/dispensing/orders/${o.id}/billing`).set(PHARMACIST).expect(200);
    expect(view.body).toMatchObject({ outcome: 'CLEAR', rule: 'REQUIRE_REASON' });
    expect(view.body.lines).toHaveLength(2);
    await dispense(o.id, [o.a, o.b]).expect(200);
    await app.get(OutboxService).dispatchDue();
    const sent = clinitrack.events.filter((e) => e.type === 'dispense.completed').pop()!.payload;
    expect(contractErrors('dispense.completed', sent)).toEqual([]);
    expect(sent.billingCheck).toMatchObject({ checkedBy: 'u-pharm-1', reason: null });
    expect(sent.billingCheck.items).toHaveLength(2);
  });

  it('stops a line that is not paid unless a reason is given, and lets the paid one go', async () => {
    const o = await order(UNPAID);
    const reserved = supply.reserved;
    const no = await dispense(o.id, [o.a, o.b]).expect(409);
    expect(no.body).toMatchObject({ code: 'BILLING_NOT_CLEARED', billing: { outcome: 'NOT_CLEAR', reasonAllowed: true } });
    expect(no.body.billing.lines).toHaveLength(1);
    expect(supply.reserved).toBe(reserved); // no stock taken
    await dispense(o.id, [o.b]).expect(200);
    const yes = await dispense(o.id, [o.a], { billingReason: 'Will pay on discharge' }).expect(200);
    expect(yes.body.status).toBe('DISPENSED');
    const checks = await prisma.billingCheck.findMany({ where: { dispenseOrderId: o.id }, orderBy: { checkedAt: 'asc' } });
    expect(checks.map((c) => [c.outcome, c.reason])).toEqual([['CLEAR', null], ['NOT_CLEAR', 'Will pay on discharge']]);
  });

  it('follows the facility rule: block, or show only', async () => {
    await rule('BLOCK');
    const blocked = await order(UNPAID);
    expect((await dispense(blocked.id, [blocked.a], { billingReason: 'Will pay later' }).expect(409)).body.billing.reasonAllowed).toBe(false);
    const stat = await order(UNPAID, { priority: 'STAT' });
    await dispense(stat.id, [stat.a], { billingReason: 'Emergency, pays later' }).expect(200);
    await rule('SHOW');
    await dispense(blocked.id, [blocked.a]).expect(200);
    await rule('REQUIRE_REASON');
  });

  it('asks for a reason when CliniTrack is silent, and stops nothing when it is too old to say', async () => {
    const o = await order(null);
    clinitrack.mode = 'down';
    expect((await dispense(o.id, [o.a]).expect(409)).body.billing.outcome).toBe('UNKNOWN');
    await dispense(o.id, [o.a], { billingReason: 'Receipt seen on paper' }).expect(200);
    clinitrack.mode = 'old';
    expect((await api().get(`/api/v1/dispensing/orders/${o.id}/billing`).set(PHARMACIST).expect(200)).body.outcome).toBe('NOT_SUPPORTED');
    await dispense(o.id, [o.b]).expect(200);
    expect(await prisma.billingCheck.count({ where: { dispenseOrderId: o.id } })).toBe(1);
  });

  const medicine = (hptCode: string, over: Record<string, unknown> = {}) => ({ hptCode, quantity: 12, dose: hptCode === 'GE10177' ? 500 : 400, doseUnit: 'mg', frequency: 'TDS', durationDays: 2, ...over });
  const sale = (over: Record<string, unknown> = {}) => ({ saleId: randomUUID(), facilityId: 'FAC-1', storeId: 'STORE-1', newCustomer: { firstName: 'Otieno', lastName: 'Owner', sex: 'MALE', ageYears: 36 }, items: [medicine('GE10177'), medicine('GE10403')], ...over });
  const sell = (body: unknown, who = PHARMACIST) => api().post('/api/v1/otc/sales').set(who).send(body as object);

  it('sells over the counter: billed once, dispensed only when paid, and only in full', async () => {
    const body = sale();
    const sold = await sell(body).expect(200);
    expect(sold.body).toMatchObject({ orderNumber: 'RX-7', cashierTicket: 'C007', status: 'PENDING', patient: { name: 'Otieno Owner' }, billing: { paid: false, dueKes: 200 } });
    const again = await sell(body).expect(200);
    expect(again.body.dispenseOrderId).toBe(sold.body.dispenseOrderId);
    expect(clinitrack.sales.filter((s) => s.saleId === body.saleId)).toHaveLength(1);
    expect(clinitrack.sales.at(-1)!.items[0]).toMatchObject({ ref: '1', hptCode: 'GE10177', dose: '500 mg' });

    const id = sold.body.dispenseOrderId;
    await api().post(`/api/v1/dispensing/orders/${id}/verify`).set(PHARMACIST).send({}).expect(200);
    const rx = await prisma.prescription.findUniqueOrThrow({ where: { saleId: body.saleId }, include: { items: true } });
    const [p, q] = ['GE10177', 'GE10403'].map((h) => rx.items.find((i) => i.hptCode === h)!);
    await dispense(id, [p!.id, q!.id], { billingReason: 'Customer is in a hurry' }, 12).expect(409); // no reason gets it past
    clinitrack.mode = 'down';
    await dispense(id, [p!.id], { billingReason: 'Customer is in a hurry' }, 12).expect(409);
    clinitrack.mode = 'ok';
    for (const i of rx.items) clinitrack.states.delete(i.externalRef!);
    const list = await api().get('/api/v1/otc/sales?storeId=STORE-1').set(PHARMACIST).expect(200);
    expect(list.body.sales[0]).toMatchObject({ saleId: body.saleId, billing: { paid: true, receipts: [{ number: 'RCT-1' }] } });
    await dispense(id, [p!.id], {}, 5).expect(400);
    supply.available = 5;
    await dispense(id, [p!.id], {}, 12).expect(409);
    supply.available = 1000;
    expect((await dispense(id, [p!.id, q!.id], {}, 12).expect(200)).body.status).toBe('DISPENSED');
    expect(await prisma.auditLog.count({ where: { action: 'otc.sale' } })).toBe(1);
    expect(await prisma.patientAccessLog.count({ where: { action: 'otc.sale' } })).toBeGreaterThan(0);
  });

  it('bills nothing that may not or cannot be sold', async () => {
    const before = clinitrack.sales.length;
    await sell(sale({ items: [medicine('GE10160')] })).expect(400); // needs a prescription
    await sell(sale({ items: [medicine('GE10177', { frequency: 'sometimes' })] })).expect(400);
    await sell(sale({ items: [medicine('GE10177'), medicine('GE10177')] })).expect(400);
    await sell(sale({ patientId: randomUUID() })).expect(400); // two customers
    await sell(sale(), H('PRESCRIBER')).expect(403);
    supply.available = 3;
    expect((await sell(sale()).expect(409)).body.message).toContain('Nothing was billed');
    supply.available = 1000;
    const patientId = randomUUID();
    await api().post('/api/v1/allergies').set(SYSTEM).send({ patientId, agentType: 'DRUG_CLASS', atcPrefix: 'N02BE', agentText: 'Paracetamol', severity: 'SEVERE', verificationStatus: 'CONFIRMED', externalId: 'A-OTC' }).expect(201);
    expect((await sell(sale({ patientId, newCustomer: undefined })).expect(422)).body.blocking[0].type).toBe('ALLERGY');
    expect(clinitrack.sales).toHaveLength(before);
  });

  it('passes on what CliniTrack refuses: a possible duplicate, an old CliniTrack, no answer', async () => {
    clinitrack.refuse = new IntegrationError('409', 409, false, { message: 'dup', duplicates: [DUPLICATE] });
    expect((await sell(sale()).expect(409)).body).toMatchObject({ code: 'POSSIBLE_DUPLICATE', duplicates: [{ fileNumber: 'F-0009' }] });
    clinitrack.refuse = new IntegrationError('422', 422, false, { message: 'Ibuprofen has no price', patientId: 'P-NEW' });
    expect((await sell(sale()).expect(422)).body).toMatchObject({ patientId: 'P-NEW', message: 'Ibuprofen has no price' });
    clinitrack.refuse = new IntegrationError('404', 404, false, { message: 'Cannot POST /x' });
    expect((await sell(sale()).expect(502)).body.message).toContain('update');
    clinitrack.refuse = new IntegrationError('down', undefined, true);
    expect((await sell(sale()).expect(502)).body.message).toContain('not be billed twice');
    const found = await api().get('/api/v1/otc/customers?facilityId=FAC-1&q=F-0009').set(PHARMACIST).expect(200);
    expect(found.body).toEqual([expect.objectContaining({ patientId: DUPLICATE.id, name: 'Jane Doe' })]);
  });

  it('never lets a controlled drug be marked for sale over the counter', async () => {
    const drugs = await prisma.drug.findMany({ where: { controlledSchedule: { not: 'NONE' } } });
    await api().patch(`/api/v1/formulary/drugs/${drugs[0]!.id}`).set(PHARMACIST).send({ overTheCounter: true, reason: 'Try it' }).expect(400);
    const list = await api().get('/api/v1/formulary/drugs?overTheCounter=true').set(PHARMACIST).expect(200);
    expect(list.body.map((d: any) => d.hptCode).sort()).toEqual(['GE10177', 'GE10403']);
  });
});
