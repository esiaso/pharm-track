import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { NotLinkedException, resolveActor, Role, setSsoVerifier, setStaffDirectory, StaffDirectory, StaffMatch } from './auth';
import { SsoVerifier, ssoConfigFromEnv } from './sso';

describe('SynergyOne SSO (OIDC bearer tokens)', () => {
  let server: Server;
  let issuer: string;
  let sign: (claims: Record<string, unknown>, opts?: { aud?: string; exp?: string | number; iss?: string }) => Promise<string>;
  let foreignSign: (claims: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const other = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/.well-known/openid-configuration') return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/certs` }));
      if (req.url === '/certs') return res.end(JSON.stringify({ keys: [jwk] }));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    sign = (claims, opts = {}) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(opts.iss ?? issuer)
        .setAudience(opts.aud ?? 'pharmtrack')
        .setIssuedAt()
        .setExpirationTime(opts.exp ?? '5m')
        .sign(privateKey);
    foreignSign = (claims) =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(issuer).setAudience('pharmtrack').setExpirationTime('5m').sign(other.privateKey);

    process.env.AUTH_MODE = 'oidc';
    setSsoVerifier(
      new SsoVerifier({
        issuer,
        audience: 'pharmtrack',
        rolesClaim: 'realm_access.roles',
        roleMap: { 'pharm-pharmacist': 'PHARMACIST', 'svc-clinitrack': 'SYSTEM' },
        facilityClaim: 'facility_id',
        rolesFrom: 'token',
      }),
    );
  });

  afterAll(() => {
    delete process.env.AUTH_MODE;
    setSsoVerifier(undefined);
    server.close();
  });

  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  it('accepts a valid token and maps roles and facility (keys found by discovery)', async () => {
    const t = await sign({ sub: 'u-1', preferred_username: 'akinyi', realm_access: { roles: ['pharm-pharmacist', 'offline_access'] }, facility_id: 'FAC-9' });
    expect(await resolveActor(bearer(t))).toEqual({ id: 'akinyi', roles: ['PHARMACIST'], facilityId: 'FAC-9' });
  });

  it('maps a service-account token to SYSTEM', async () => {
    const t = await sign({ sub: 'service-account-clinitrack', realm_access: { roles: ['svc-clinitrack'] } });
    expect((await resolveActor(bearer(t)))?.roles).toEqual(['SYSTEM']);
  });

  it('uses the facility header when the token has none', async () => {
    const t = await sign({ sub: 'u-2', realm_access: { roles: ['PRESCRIBER'] } });
    expect((await resolveActor({ ...bearer(t), 'x-facility-id': 'FAC-2' }))?.facilityId).toBe('FAC-2');
  });

  it('rejects wrong audience, wrong issuer, expired, forged and missing tokens', async () => {
    expect(await resolveActor(bearer(await sign({ sub: 'u' }, { aud: 'clinitrack' })))).toBeNull();
    expect(await resolveActor(bearer(await sign({ sub: 'u' }, { iss: 'https://evil.example' })))).toBeNull();
    expect(await resolveActor(bearer(await sign({ sub: 'u' }, { exp: Math.floor(Date.now() / 1000) - 3600 })))).toBeNull();
    expect(await resolveActor(bearer(await foreignSign({ sub: 'u' })))).toBeNull();
    expect(await resolveActor({})).toBeNull();
  });

  it('ignores dev headers in oidc mode', async () => {
    expect(await resolveActor({ 'x-user-id': 'mallory', 'x-user-roles': 'ADMINISTRATOR' })).toBeNull();
  });
});

describe('SynergyOne ID with roles from PharmTrack staff list', () => {
  let server: Server;
  let issuer: string;
  let internal: string;
  let discoveryHits = 0;
  let sign: (claims: Record<string, unknown>) => Promise<string>;
  const staff: (StaffMatch & { subject?: string; employeeNumber?: string; username?: string })[] = [];
  const directory: StaffDirectory = {
    async byId(id) {
      return staff.find((s) => s.id === id) ?? null;
    },
    async match(i) {
      return (
        staff.find((s) => s.subject === i.subject) ??
        staff.find((s) => !s.subject && ((i.employeeNumber && s.employeeNumber === i.employeeNumber) || (i.username && s.username === i.username))) ??
        null
      );
    },
  };

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    // The issuer as the browser and tokens name it (unreachable), and as the API reaches it.
    issuer = 'http://localhost:1/realms/synergyone';
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/realms/synergyone/.well-known/openid-configuration') {
        discoveryHits++;
        return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/protocol/openid-connect/certs` }));
      }
      if (req.url === '/realms/synergyone/protocol/openid-connect/certs') return res.end(JSON.stringify({ keys: [jwk] }));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    internal = `http://127.0.0.1:${(server.address() as AddressInfo).port}/realms/synergyone`;
    sign = (claims) =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(issuer).setAudience('pharmtrack').setIssuedAt().setExpirationTime('5m').sign(privateKey);
    process.env.AUTH_MODE = 'oidc';
    setSsoVerifier(new SsoVerifier(ssoConfigFromEnv({ SSO_ISSUER: issuer, SSO_AUDIENCE: 'pharmtrack', SSO_INTERNAL_URL: internal })));
    setStaffDirectory(directory);
    staff.push(
      { id: 's1', name: 'Akinyi Otieno', roles: [Role.PHARMACIST], facilityIds: ['FAC-1', 'FAC-2'], employeeNumber: 'EMP-001' },
      { id: 's2', name: 'Admin', roles: [Role.ADMINISTRATOR], facilityIds: [], username: 'sysadmin' },
    );
  });

  afterAll(() => {
    delete process.env.AUTH_MODE;
    setSsoVerifier(undefined);
    setStaffDirectory(undefined);
    server.close();
  });

  const bearer = (t: string, facility?: string) => ({ authorization: `Bearer ${t}`, ...(facility ? { 'x-facility-id': facility } : {}) });

  it('defaults to the staff list and reaches the issuer through SSO_INTERNAL_URL', async () => {
    const t = await sign({ sub: 'kc-1', preferred_username: 'akinyi', employee_number: 'EMP-001', realm_access: { roles: ['ADMINISTRATOR'] } });
    const actor = await resolveActor(bearer(t));
    // Roles in the token are ignored: the staff list says pharmacist.
    expect(actor).toEqual({ id: 'akinyi', roles: ['PHARMACIST'], facilityId: 'FAC-1', staff: { id: 's1', name: 'Akinyi Otieno', facilityIds: ['FAC-1', 'FAC-2'], storeId: null } });
    expect(discoveryHits).toBe(1);
  });

  it('lets the header pick one of the allowed facilities, and refuses others', async () => {
    const t = await sign({ sub: 'kc-1', preferred_username: 'akinyi', employee_number: 'EMP-001' });
    expect((await resolveActor(bearer(t, 'FAC-2')))?.facilityId).toBe('FAC-2');
    await expect(resolveActor(bearer(t, 'FAC-9'))).rejects.toThrow(/not set up to work at facility FAC-9/);
  });

  it('matches on username when there is no employee number, with any facility', async () => {
    const t = await sign({ sub: 'kc-2', preferred_username: 'sysadmin' });
    const actor = await resolveActor(bearer(t, 'FAC-7'));
    expect(actor?.roles).toEqual(['ADMINISTRATOR']);
    expect(actor?.facilityId).toBe('FAC-7');
  });

  it('refuses a valid sign-in that the staff list does not know, saying why', async () => {
    const t = await sign({ sub: 'kc-3', preferred_username: 'stranger', employee_number: 'EMP-999' });
    await expect(resolveActor(bearer(t))).rejects.toBeInstanceOf(NotLinkedException);
  });

  it('still rejects bad tokens with no credentials rather than a staff lookup', async () => {
    expect(await resolveActor({ authorization: 'Bearer not-a-jwt' })).toBeNull();
  });
});
