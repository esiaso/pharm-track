/**
 * Local stand-ins for SupplyTrack (port 5000), CliniTrack (port 4000) and a
 * SynergyOne-style OpenID Connect sign-in server (port 4400), so the whole flow
 * can be run on one machine. Not for production.
 *
 *   npm run stubs -w apps/api
 */
import { createHash, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';

type Batch = { batchNumber: string; expiryDate: string; quantityAvailable: number };
const stock = new Map<string, Batch[]>(); // key: store|hpt
const reservations = new Map<string, { key: string; lines: { batchNumber: string; quantity: number }[]; state: string }>();
const seen = new Map<string, unknown>(); // idempotency

function batchesFor(store: string, hpt: string): Batch[] {
  const key = `${store}|${hpt}`;
  if (!stock.has(key)) {
    const d = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    stock.set(key, [
      { batchNumber: `${hpt.slice(-4)}-A`, expiryDate: d(120), quantityAvailable: 40 },
      { batchNumber: `${hpt.slice(-4)}-B`, expiryDate: d(500), quantityAvailable: 1000 },
    ]);
  }
  return stock.get(key)!;
}

async function body(req: IncomingMessage): Promise<any> {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}
function send(res: ServerResponse, status: number, data?: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(data === undefined ? '' : JSON.stringify(data));
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const key = req.headers['idempotency-key'] as string | undefined;
  if (key && seen.has(key)) return send(res, 200, seen.get(key));
  let m = url.pathname.match(/^\/api\/v1\/stores\/([^/]+)\/items\/([^/]+)\/batches$/);
  if (req.method === 'GET' && m) {
    return send(res, 200, { batches: batchesFor(decodeURIComponent(m[1]!), decodeURIComponent(m[2]!)).filter((b) => b.quantityAvailable > 0) });
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/reservations') {
    const b = await body(req);
    const batches = batchesFor(b.storeId, b.hptCode);
    for (const l of b.lines) {
      const batch = batches.find((x) => x.batchNumber === l.batchNumber);
      if (!batch || batch.quantityAvailable < l.quantity) return send(res, 409, { message: `Not enough in ${l.batchNumber}` });
    }
    for (const l of b.lines) batches.find((x) => x.batchNumber === l.batchNumber)!.quantityAvailable -= l.quantity;
    const id = `RES-${randomUUID().slice(0, 8)}`;
    reservations.set(id, { key: `${b.storeId}|${b.hptCode}`, lines: b.lines, state: 'RESERVED' });
    const out = { reservationId: id, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
    if (key) seen.set(key, out);
    console.log(`[SupplyTrack] reserved ${id}`, b.lines);
    return send(res, 201, out);
  }
  m = url.pathname.match(/^\/api\/v1\/reservations\/([^/]+)\/(commit|release)$/);
  if (req.method === 'POST' && m) {
    const r = reservations.get(decodeURIComponent(m[1]!));
    if (!r) return send(res, 404, { message: 'No such reservation' });
    if (m[2] === 'release' && r.state === 'RESERVED') {
      const batches = stock.get(r.key)!;
      for (const l of r.lines) batches.find((x) => x.batchNumber === l.batchNumber)!.quantityAvailable += l.quantity;
    }
    r.state = m[2] === 'commit' ? 'COMMITTED' : 'RELEASED';
    console.log(`[SupplyTrack] ${m[2]} ${m[1]}`);
    if (key) seen.set(key, {});
    return send(res, 200, {});
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/reports/stock-outs') {
    const b = await body(req);
    console.log(`[supplytrack] stock-out report ${b.facilityId} ${b.period} v${b.version}: ${b.items?.length ?? 0} items`);
    return send(res, 202, { reference: `ST-SOR-${Date.now()}` });
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/stock/receipts') {
    const b = await body(req);
    const batches = batchesFor(b.storeId, b.hptCode);
    const batch = batches.find((x) => x.batchNumber === b.batchNumber);
    if (batch && batch.expiryDate !== b.expiryDate) return send(res, 400, { message: `Batch ${b.batchNumber} already exists with expiry ${batch.expiryDate}` });
    if (batch) batch.quantityAvailable += b.quantity;
    else batches.push({ batchNumber: b.batchNumber, expiryDate: b.expiryDate, quantityAvailable: b.quantity });
    console.log(`[SupplyTrack] stock added`, b);
    const out = { receiptNumber: `SR-${String(seen.size + 1).padStart(5, '0')}`, onHand: batches.reduce((s, x) => s + x.quantityAvailable, 0) };
    if (key) seen.set(key, out);
    return send(res, 200, out);
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/stock/returns') {
    const b = await body(req);
    const batch = batchesFor(b.storeId, b.hptCode).find((x) => x.batchNumber === b.batchNumber);
    if (batch) batch.quantityAvailable += b.quantity;
    console.log(`[SupplyTrack] return`, b);
    if (key) seen.set(key, {});
    return send(res, 200, {});
  }
  send(res, 404, { message: 'Not found' });
}).listen(5000, () => console.log('SupplyTrack stub on :5000'));

// ── Stand-in for CliniTrack's Marezi eQMS relay (/integration/eqms-relay/pharmtrack/<facility>/…) ──────
// Counters 21 and 22 are the pharmacy's. Tokens start with three patients waiting.
type StandInToken = { tokenId: number; tokenNumber: string; fileNumber: string | null; encounterId: string | null; state: 'waiting' | 'serving' | 'standby' | 'noshow' | 'done'; since: number };
const marezi = { tokens: [] as StandInToken[], serving: new Map<number, number>(), seq: 900 };
const PHARMACY_COUNTERS = [21, 22];
function addToken(tokenNumber: string, fileNumber: string | null, encounterId: string | null) {
  const t: StandInToken = { tokenId: ++marezi.seq, tokenNumber, fileNumber, encounterId, state: 'waiting', since: Date.now() };
  marezi.tokens.push(t);
  return t;
}
for (const [n, f] of [['P101', 'SYN-0001'], ['P102', 'SYN-0002'], ['P103', null]] as const) addToken(n, f, null);

async function mareziRelay(req: IncomingMessage, res: ServerResponse, url: URL, path: string) {
  const b = req.method === 'POST' ? await body(req) : {};
  const counterId = Number(b.counterId ?? url.searchParams.get('counterId'));
  if (!PHARMACY_COUNTERS.includes(counterId)) return send(res, 400, { message: `Counter ${counterId} is not one of Pharmacy's Marezi counters` });
  const called = (t: StandInToken) => {
    for (const [c, id] of marezi.serving) if (id === t.tokenId) marezi.serving.delete(c);
    t.state = 'serving';
    marezi.serving.set(counterId, t.tokenId);
    console.log(`[CliniTrack relay] ${t.tokenNumber} called to counter ${counterId}`);
    return send(res, 200, { tokenId: t.tokenId, tokenNumber: t.tokenNumber, fileNumber: t.fileNumber, ticket: t.fileNumber ? `F${t.tokenNumber.slice(1)}` : null, encounterId: t.encounterId, orderItemIds: [], message: t.fileNumber ? null : 'This token has no file number yet' });
  };
  const byId = (id: number) => marezi.tokens.find((t) => t.tokenId === id);
  if (req.method === 'GET' && path === 'queue') {
    return send(res, 200, {
      servicePoint: { code: 'PHARM', name: 'Pharmacy' },
      counters: PHARMACY_COUNTERS,
      waiting: marezi.tokens.filter((t) => t.state === 'waiting').map((t) => ({ tokenId: t.tokenId, tokenNumber: t.tokenNumber, waitMinutes: Math.floor((Date.now() - t.since) / 60_000), fileNumber: t.fileNumber, ticket: t.fileNumber ? `F${t.tokenNumber.slice(1)}` : null })),
      held: marezi.tokens.filter((t) => t.state === 'standby' || t.state === 'noshow').map((t) => ({ tokenId: t.tokenId, tokenNumber: t.tokenNumber, state: t.state, ticket: null })),
    });
  }
  if (path === 'call-next') {
    const t = marezi.tokens.find((x) => x.state === 'waiting');
    return t ? called(t) : send(res, 400, { message: 'Marezi: no tokens waiting' });
  }
  const m = path.match(/^tokens\/(\d+)\/call$/);
  if (m) {
    const t = byId(Number(m[1]));
    return t && t.state !== 'done' && t.state !== 'serving' ? called(t) : send(res, 400, { message: 'Marezi: that token cannot be called' });
  }
  if (path === 'call-again') return marezi.serving.has(counterId) ? send(res, 200, { reannounced: true }) : send(res, 400, { message: 'Marezi: nothing to call again' });
  const t = byId(Number(b.tokenId));
  if (!t || marezi.serving.get(counterId) !== t.tokenId) return send(res, 400, { message: 'Marezi: that token is not being served at this counter' });
  marezi.serving.delete(counterId);
  if (path === 'complete') t.state = 'done';
  else if (path === 'standby') t.state = 'standby';
  else if (path === 'no-show') t.state = 'noshow';
  else if (path === 'transfer') {
    t.state = 'done';
    console.log(`[CliniTrack relay] ${t.tokenNumber} sent on to ${b.servicePointCode}`);
    return send(res, 200, { sentTo: { code: b.servicePointCode, name: b.servicePointCode === 'CASH' ? 'Cashier' : b.servicePointCode, ticket: 'C001' }, marezi: 'transferred' });
  } else return send(res, 404, { message: 'Not found' });
  console.log(`[CliniTrack relay] ${t.tokenNumber} ${path}`);
  return send(res, 200, path === 'complete' ? { completed: t.tokenId } : { held: t.tokenId, state: t.state });
}

// ── Stand-in for CliniTrack's billing of pharmacy lines and over-the-counter sales ──────
const sales = new Map<string, { out: any; paid: boolean }>();
const customers = [{ id: '7c0e5a52-5f0e-4a55-8a0e-1f6a5d0c9b01', fileNumber: 'F-000501', name: 'Baraka Mwangi', sex: 'MALE', dateOfBirth: '1988-04-12', phone: '0722000111' }];
/** A line of a sale is unpaid until the stand-in cashier takes the money; a prescription line is paid, unless its ref says otherwise. */
function billingOf(ref: string) {
  const none = { accountNumber: 'INV-00042', chargedKes: 150, patientKes: 150, dueKes: 0, payers: [], receipts: [] as unknown[] };
  const receipt = { number: 'RCT-00077', method: 'MPESA', at: new Date(Date.now() - 600_000).toISOString() };
  const sale = [...sales.values()].find((x) => x.out.items.some((i: any) => i.id === ref));
  if (sale ? !sale.paid : ref.startsWith('UNPAID')) return { ...none, state: 'UNPAID', clear: false, message: 'KES 150.00 to pay at the cashier', dueKes: 150 };
  return { ...none, state: 'PAID', clear: true, message: 'Paid', receipts: [receipt] };
}
function sell(b: any) {
  const before = sales.get(b.saleId);
  if (before) return before.out;
  let patient = customers.find((c) => c.id === b.patientId);
  if (!patient) {
    const n = b.newPatient;
    patient = { id: randomUUID(), fileNumber: `F-${String(600 + customers.length).padStart(6, '0')}`, name: `${n.firstName} ${n.lastName}`, sex: n.sex, dateOfBirth: n.dateOfBirth ?? `${new Date().getFullYear() - n.ageYears}-01-01`, phone: n.phone ?? '' };
    customers.push(patient);
  }
  const { phone: _phone, ...shown } = patient;
  const num = String(sales.size + 1).padStart(5, '0');
  const out: any = { saleId: b.saleId, order: { id: randomUUID(), number: `RX-${num}`, orderedAt: new Date().toISOString() }, visit: { id: randomUUID(), number: `V-${num}` }, patient: shown, cashierTicket: `C${num.slice(2)}`, items: b.items.map((i: any) => ({ id: randomUUID(), ref: i.ref, code: i.hptCode, name: i.name, hptCode: i.hptCode, quantity: i.quantity })) };
  sales.set(b.saleId, { out, paid: false });
  out.items = out.items.map((i: any) => ({ ...i, billing: billingOf(i.id) }));
  return out;
}

let billSeq = 0;
createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const key = req.headers['idempotency-key'] as string | undefined;
  if (req.method === 'POST' && url.pathname === '/api/v1/integrations/pharmtrack/events') {
    if (key && seen.has(key)) return send(res, 200, seen.get(key));
    const ev = await body(req);
    const out = ev.type === 'dispense.completed' ? { reference: `CT-BILL-${String(++billSeq).padStart(5, '0')}` } : ev.type === 'report.submitted' ? { reference: `CT-RPT-${Date.now()}` } : {};
    console.log(`[CliniTrack] ${ev.type}`, ev.type === 'dispense.completed' ? `${ev.payload.lines.length} line(s) → ${out.reference}` : '');
    if (key) seen.set(key, out);
    return send(res, 200, out);
  }
  const call = req.method === 'POST' && url.pathname.match(/^\/api\/v1\/integrations\/pharmtrack\/(billing-checks|customers|otc-sales)$/)?.[1];
  if (call) {
    const b = await body(req);
    if (call === 'billing-checks') return send(res, 200, { checkedAt: new Date().toISOString(), items: b.items.map((id: string) => ({ id, ...billingOf(id) })) });
    if (call === 'customers') return send(res, 200, { customers: customers.filter((c) => c.fileNumber.toLowerCase() === b.q.toLowerCase() || c.phone === b.q).map(({ phone: _p, ...c }) => c) });
    const n = b.newPatient;
    const same = n && !n.confirmNotDuplicate && !sales.has(b.saleId) ? customers.filter((c) => n.phone && c.phone === n.phone) : [];
    if (same.length) return send(res, 409, { message: 'Possible duplicate', duplicates: same.map(({ phone: _p, ...c }) => ({ ...c, reason: 'Same phone number' })) });
    return send(res, 200, sell(b));
  }
  // Test hook: the cashier takes the payment for a sale, by its order number.
  if (req.method === 'POST' && url.pathname === '/api/v1/stand-in/cashier/pay') {
    const b = await body(req);
    const sale = [...sales.values()].find((x) => x.out.order.number === b.orderNumber);
    if (sale) sale.paid = true;
    return send(res, sale ? 200 : 404, {});
  }
  const relay = url.pathname.match(/^\/api\/v1\/integration\/eqms-relay\/pharmtrack\/([^/]+)\/(.+)$/);
  if (relay) return mareziRelay(req, res, url, relay[2]!);
  // Test hook: put a token in the stand-in Marezi's pharmacy queue (as if the patient took one at the kiosk).
  if (req.method === 'POST' && url.pathname === '/api/v1/stand-in/eqms/tokens') {
    const b = await body(req);
    return send(res, 201, addToken(b.tokenNumber, b.fileNumber ?? null, b.encounterId ?? null));
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/stand-in/eqms/reset') {
    marezi.tokens.length = 0;
    marezi.serving.clear();
    return send(res, 200, {});
  }
  send(res, 404, { message: 'Not found' });
}).listen(4000, () => console.log('CliniTrack stub on :4000'));

// ── Dev SSO (OIDC) on :4400 ─────────────────────────────────────────────────
// API:  AUTH_MODE=oidc SSO_ISSUER=http://localhost:4400 SSO_AUDIENCE=pharmtrack
// Web:  NEXT_PUBLIC_SSO_AUTHORITY=http://localhost:4400 NEXT_PUBLIC_SSO_CLIENT_ID=pharmtrack-web
const SSO = 'http://localhost:4400';
void (async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'dev', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { user: string; roles: string[]; facility: string; challenge: string; clientId: string; nonce?: string }>();
  const page = (html: string) => `<!doctype html><meta name=viewport content="width=device-width"><body style="font:15px system-ui;max-width:380px;margin:48px auto;padding:0 16px">${html}</body>`;
  const sign = (claims: Record<string, unknown>, aud: string) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'dev' }).setIssuer(SSO).setAudience(aud).setIssuedAt().setExpirationTime('1h').sign(privateKey);

  createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', SSO);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') return send(res, 204);
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, {
        issuer: SSO,
        authorization_endpoint: `${SSO}/authorize`,
        token_endpoint: `${SSO}/token`,
        jwks_uri: `${SSO}/jwks`,
        end_session_endpoint: `${SSO}/logout`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        id_token_signing_alg_values_supported: ['RS256'],
        subject_types_supported: ['public'],
      });
    }
    if (url.pathname === '/jwks') return send(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize' && req.method === 'GET') {
      const q = url.searchParams;
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(page(`<h2>SynergyOne (dev)</h2><form method=post>
        ${['redirect_uri', 'state', 'code_challenge', 'client_id', 'nonce'].map((k) => `<input type=hidden name=${k} value="${(q.get(k) ?? '').replace(/"/g, '&quot;')}">`).join('')}
        <p><label>User<br><input name=user value=akinyi.pharm></label></p>
        <p><label>Role<br><select name=role>${['PHARMACIST', 'PHARMACY_TECHNICIAN', 'PRESCRIBER', 'STORE_KEEPER', 'ADMINISTRATOR'].map((r) => `<option>${r}</option>`).join('')}</select></label></p>
        <p><label>Facility<br><input name=facility value=FAC-1></label></p>
        <button>Sign in</button></form>`));
    }
    if (url.pathname === '/authorize' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const f = new URLSearchParams(raw);
      const code = randomUUID();
      codes.set(code, { user: f.get('user')!, roles: [f.get('role')!], facility: f.get('facility')!, challenge: f.get('code_challenge')!, clientId: f.get('client_id')!, nonce: f.get('nonce') || undefined });
      const back = new URL(f.get('redirect_uri')!);
      back.searchParams.set('code', code);
      if (f.get('state')) back.searchParams.set('state', f.get('state')!);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const f = new URLSearchParams(raw);
      if (f.get('grant_type') === 'client_credentials') {
        // Service accounts for CliniTrack / SupplyTrack (dev only: no secret check).
        const client = f.get('client_id') ?? 'service';
        return send(res, 200, { token_type: 'Bearer', expires_in: 3600, access_token: await sign({ sub: `service-account-${client}`, preferred_username: client, roles: ['SYSTEM'] }, 'pharmtrack') });
      }
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      const verifier = f.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (!c || challenge !== c.challenge) return send(res, 400, { error: 'invalid_grant' });
      const claims = { sub: c.user, preferred_username: c.user, roles: c.roles, facility_id: c.facility };
      return send(res, 200, {
        token_type: 'Bearer',
        expires_in: 3600,
        access_token: await sign(claims, 'pharmtrack'),
        id_token: await sign({ ...claims, nonce: c.nonce }, c.clientId),
        scope: 'openid profile',
      });
    }
    if (url.pathname === '/logout') {
      res.writeHead(302, { location: url.searchParams.get('post_logout_redirect_uri') ?? 'http://localhost:3001' });
      return res.end();
    }
    send(res, 404, { error: 'not_found' });
  }).listen(4400, () => console.log('Dev SSO (OIDC) on :4400'));
})();
