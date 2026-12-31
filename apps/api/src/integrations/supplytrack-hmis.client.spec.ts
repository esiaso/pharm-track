import { decodeReservation, HmisApiSupplyTrackClient, stockReference } from './supplytrack-hmis.client';

describe('HmisApiSupplyTrackClient (SupplyTrack HMIS API)', () => {
  const realFetch = global.fetch;
  const saved = { ...process.env };
  let calls: { url: string; init: RequestInit }[];
  let reply: (url: string) => Response;
  beforeEach(() => {
    process.env.SUPPLYTRACK_BASE_URL = 'http://supplytrack.test/api/v1';
    process.env.SUPPLYTRACK_API_KEY = 'silp_test_key_1234567890';
    delete process.env.SUPPLYTRACK_BATCHES;
    calls = [];
    reply = () => new Response('{}', { status: 200 });
    global.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return reply(url);
    }) as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
    process.env = { ...saved };
  });

  const req = { storeId: 'OPD-PH', hptCode: 'GE10002', reference: 'dispense-order:o-1', idempotencyKey: 'key-1:0', allocations: [{ batchNumber: 'B', expiryDate: new Date('2027-01-01'), quantity: 50 }, { batchNumber: 'C', expiryDate: new Date('2028-01-01'), quantity: 10 }] };

  it('checks the item on reserve, then posts the dispense to /stocklevel on commit with a stable reference', async () => {
    reply = (url) => new Response(JSON.stringify(url.endsWith('/pricelist/item') ? { items: [{ ref: 'GE10002', status: 'OK' }] } : { duplicate: false }), { status: 200 });
    const client = new HmisApiSupplyTrackClient();
    const r = await client.reserve(req);
    expect(calls[0].url).toBe('http://supplytrack.test/api/v1/integration/hmis/pricelist/item');
    expect((calls[0].init.headers as Record<string, string>)['x-api-key']).toBe('silp_test_key_1234567890');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ items: ['GE10002'], storeCode: 'OPD-PH' });

    await client.commit(r.reservationId);
    expect(calls[1].url).toBe('http://supplytrack.test/api/v1/integration/hmis/stocklevel');
    const body = JSON.parse(String(calls[1].init.body));
    // Each batch PharmTrack chose is named, so the label's batch is the one taken out of stock.
    expect(body).toMatchObject({ reference: stockReference('key-1:0'), storeCode: 'OPD-PH', lines: [{ item: 'GE10002', quantity: 50, batchNumber: 'B' }, { item: 'GE10002', quantity: 10, batchNumber: 'C' }] });
    expect(body.witnessName).toBeUndefined();
    expect(body.reference.length).toBeLessThanOrEqual(60);
    expect(decodeReservation(r.reservationId).q).toBe(60);
    await client.release();
    expect(calls).toHaveLength(2);
    // What the token will take out of stock, for levels shown before the commit is delivered.
    expect(client.unreportedStock(r.reservationId)).toEqual({ storeId: 'OPD-PH', hptCode: 'GE10002', batches: [{ batchNumber: 'B', quantity: 50 }, { batchNumber: 'C', quantity: 10 }] });
    expect(client.unreportedStock('res-1')).toBeNull();
  });

  it('sends the controlled-drug witness, and lets SupplyTrack pick FEFO for the untracked placeholder', async () => {
    reply = (url) => new Response(JSON.stringify(url.endsWith('/pricelist/item') ? { items: [{ ref: 'GE10002', status: 'OK' }] } : {}), { status: 200 });
    const client = new HmisApiSupplyTrackClient();
    const r = await client.reserve({ ...req, witnessedBy: 'user-witness-1' });
    await client.commit(r.reservationId);
    expect(JSON.parse(String(calls[1].init.body))).toMatchObject({ witnessName: 'user-witness-1' });

    const u = await client.reserve({ ...req, allocations: [{ batchNumber: 'SUPPLYTRACK-FEFO', expiryDate: new Date('2099-12-31'), quantity: 5 }] });
    await client.commit(u.reservationId);
    expect(JSON.parse(String(calls[3].init.body)).lines).toEqual([{ item: 'GE10002', quantity: 5 }]);
  });

  it('commits tokens made before batches were sent as one FEFO line', async () => {
    const old = 'stk1.' + Buffer.from(JSON.stringify({ s: 'OPD-PH', h: 'GE10002', q: 7, r: 'pharmtrack-x', d: '2026-11-01' })).toString('base64url');
    await new HmisApiSupplyTrackClient().commit(old);
    expect(JSON.parse(String(calls[0].init.body)).lines).toEqual([{ item: 'GE10002', quantity: 7 }]);
  });

  it('posts returns to /returns on the batch, with a stable reference', async () => {
    const c = new HmisApiSupplyTrackClient();
    await c.returnStock({ storeId: 'OPD-PH', hptCode: 'GE10002', batchNumber: 'B', quantity: 4, reason: 'Patient discharged', reference: 'dispense-line:l-1', idempotencyKey: 'stock.return:r-1' });
    expect(calls[0].url).toBe('http://supplytrack.test/api/v1/integration/hmis/returns');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ reference: stockReference('stock.return:r-1'), storeCode: 'OPD-PH', item: 'GE10002', batchNumber: 'B', quantity: 4, reason: 'Patient discharged' });
    // A refusal (e.g. more than was dispensed) is not retried.
    reply = () => new Response('{"code":"RETURN_EXCEEDS_DISPENSED"}', { status: 400 });
    await expect(c.returnStock({ storeId: 'OPD-PH', hptCode: 'GE10002', batchNumber: 'B', quantity: 99, reason: 'x', reference: 'r', idempotencyKey: 'k' })).rejects.toMatchObject({ retryable: false });
    // A dispense made without batches cannot be returned by batch.
    await expect(c.returnStock({ storeId: 'OPD-PH', hptCode: 'GE10002', batchNumber: 'SUPPLYTRACK-FEFO', quantity: 1, reason: 'x', reference: 'r', idempotencyKey: 'k2' })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/untracked/) });
  });

  it('adds stock through /receipts, and keeps the refusal SupplyTrack sent', async () => {
    const c = new HmisApiSupplyTrackClient();
    const add = { storeId: 'OPD-PH', hptCode: 'GE10002', batchNumber: 'N1', expiryDate: '2028-07-31', quantity: 100, source: 'Delivery note 1', addedBy: 'pharm-1', idempotencyKey: 'stock.add:pharm-1:k' };
    reply = () => new Response(JSON.stringify({ receiptNumber: 'SR-1', itemCode: 'METF500', stockLevels: [{ onHand: 340 }] }), { status: 200 });
    expect(await c.addStock(add)).toEqual({ receiptNumber: 'SR-1', itemCode: 'METF500', onHand: 340 });
    expect(calls[0].url).toBe('http://supplytrack.test/api/v1/integration/hmis/receipts');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ reference: stockReference('stock.add:pharm-1:k'), storeCode: 'OPD-PH', item: 'GE10002', batchNumber: 'N1', expiryDate: '2028-07-31', quantity: 100, source: 'Delivery note 1', addedBy: 'pharm-1' });
    reply = () => new Response('{"code":"BATCH_ON_HOLD","message":"Batch N1 is on hold"}', { status: 400 });
    await expect(c.addStock({ ...add, witnessedBy: 'w', unitCost: 2, itemCode: 'METF500' })).rejects.toMatchObject({ status: 400, retryable: false, body: { code: 'BATCH_ON_HOLD', message: 'Batch N1 is on hold' } });
    expect(JSON.parse(String(calls[1].init.body))).toMatchObject({ witnessName: 'w', unitCost: 2, itemCode: 'METF500' });
  });

  it('refuses an item SupplyTrack does not know, without retrying', async () => {
    reply = () => new Response(JSON.stringify({ items: [{ ref: 'GE10002', status: 'NOT_FOUND' }] }), { status: 200 });
    await expect(new HmisApiSupplyTrackClient().reserve(req)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/Mappings/) });
  });

  it('reads batches when SupplyTrack publishes them, and says what is missing when it does not', async () => {
    reply = () => new Response(JSON.stringify({ batches: [{ batchNumber: 'B1', expiryDate: '2027-08-31', quantityAvailable: 30 }] }), { status: 200 });
    const b = await new HmisApiSupplyTrackClient().getBatches('OPD-PH', 'GE10002');
    expect(calls[0].url).toBe('http://supplytrack.test/api/v1/integration/hmis/stock?storeCode=OPD-PH&item=GE10002');
    expect(b).toEqual([{ batchNumber: 'B1', expiryDate: new Date('2027-08-31'), quantityAvailable: 30 }]);

    reply = () => new Response('{"message":"Cannot GET /api/v1/integration/hmis/stock","statusCode":404}', { status: 404 });
    await expect(new HmisApiSupplyTrackClient().getBatches('OPD-PH', 'GE10002')).rejects.toThrow(/SUPPLYTRACK_BATCHES=untracked/);

    process.env.SUPPLYTRACK_BATCHES = 'untracked';
    const u = await new HmisApiSupplyTrackClient().getBatches('OPD-PH', 'GE10002');
    expect(u[0].batchNumber).toBe('SUPPLYTRACK-FEFO');
  });

  it('sends the witness of a controlled-drug return, and sends no stock-out report', async () => {
    const c = new HmisApiSupplyTrackClient();
    await c.returnStock({ storeId: 'OPD-PH', hptCode: 'MO10001', batchNumber: 'B', quantity: 1, reason: 'Not used', reference: 'r', idempotencyKey: 'k', witnessedBy: 'user-witness-2' });
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ witnessName: 'user-witness-2' });
    await expect(c.submitStockOutReport()).resolves.toEqual({});
    expect(calls).toHaveLength(1);
    expect(() => decodeReservation('res-1')).toThrow(/HMIS API/);
  });
});
