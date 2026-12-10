import { HttpMareziRelayClient, RelayError, relayMessage } from './marezi-relay.client';

describe('relayMessage', () => {
  it("gives CliniTrack's own words", () => {
    expect(relayMessage(400, JSON.stringify({ message: 'Marezi eQMS is off at this facility', statusCode: 400 }))).toBe('Marezi eQMS is off at this facility');
    expect(relayMessage(400, JSON.stringify({ message: ['counterId must be an integer', 'x'] }))).toBe('counterId must be an integer; x');
  });
  it('names a refused token and falls back to the status', () => {
    expect(relayMessage(401, '')).toMatch(/CLINITRACK_TOKEN/);
    expect(relayMessage(502, '<html>')).toBe('CliniTrack answered 502');
  });
});

describe('HttpMareziRelayClient', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.CLINITRACK_TOKEN;
  });

  it("calls the relay for PharmTrack at the facility's code, with PharmTrack's CliniTrack token", async () => {
    process.env.CLINITRACK_BASE_URL = 'https://ct.example/api/v1/';
    process.env.CLINITRACK_TOKEN = 'secret';
    const calls: Array<{ url: string; init: RequestInit }> = [];
    global.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ tokenId: 5, tokenNumber: 'P5', fileNumber: null, ticket: null, encounterId: null, orderItemIds: [], message: null }), { status: 200 });
    }) as typeof fetch;
    const r = await new HttpMareziRelayClient().callNext('KSM 01', 21);
    expect(r.tokenNumber).toBe('P5');
    expect(calls[0]!.url).toBe('https://ct.example/api/v1/integration/eqms-relay/pharmtrack/KSM%2001/call-next');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer secret');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ counterId: 21 });
  });

  it('turns a refusal into a RelayError with the status', async () => {
    global.fetch = (async () => new Response(JSON.stringify({ message: 'Counter 9 is not one of Pharmacy\'s Marezi counters' }), { status: 400 })) as unknown as typeof fetch;
    const e = await new HttpMareziRelayClient().queue('DEMO', 9).catch((x) => x);
    expect(e).toBeInstanceOf(RelayError);
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/Counter 9/);
  });

  it('reports an outage without a status', async () => {
    global.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const e = await new HttpMareziRelayClient().queue('DEMO', 21).catch((x) => x);
    expect(e).toBeInstanceOf(RelayError);
    expect(e.status).toBeUndefined();
  });
});
