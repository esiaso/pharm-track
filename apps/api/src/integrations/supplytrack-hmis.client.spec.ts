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
    expect(body).toMatchObject({ reference: stockReference('key-1:0'), storeCode: 'OPD-PH', lines: [{ item: 'GE10002', quantity: 60 }] });
    expect(body.reference.length).toBeLessThanOrEqual(60);
    expect(decodeReservation(r.reservationId).q).toBe(60);
    await client.release();
    expect(calls).toHaveLength(2);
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

  it('fails returns and stock-out reports as not retryable', async () => {
    const c = new HmisApiSupplyTrackClient();
    await expect(c.returnStock()).rejects.toMatchObject({ retryable: false });
    await expect(c.submitStockOutReport()).rejects.toMatchObject({ retryable: false });
    expect(() => decodeReservation('res-1')).toThrow(/HMIS API/);
  });
});
