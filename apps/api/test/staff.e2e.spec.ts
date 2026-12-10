/**
 * SynergyOne ID sign-in with roles from PharmTrack's staff list, against a real
 * PostgreSQL database and a local stand-in for Keycloak's keys.
 *
 * Opt-in: runs only when E2E_DATABASE_URL is set. It TRUNCATES the staff and
 * audit tables in that database.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setSsoVerifier } from '../src/common/auth';
import { SsoVerifier, ssoConfigFromEnv } from '../src/common/sso';
import { StaffService } from '../src/staff/staff.service';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

run('Staff list and SynergyOne ID sign-in', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let server: Server;
  let sign: (claims: Record<string, unknown>) => Promise<string>;
  const issuer = 'http://localhost:1/realms/synergyone';
  const savedAuth = process.env.AUTH_MODE;

  beforeAll(async () => {
    prisma = new PrismaClient();
    await prisma.$executeRawUnsafe(`TRUNCATE "StaffMember", "AuditLog"`);
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/.well-known/openid-configuration')) return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/certs` }));
      if (req.url?.endsWith('/certs')) return res.end(JSON.stringify({ keys: [jwk] }));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const internal = `http://127.0.0.1:${(server.address() as AddressInfo).port}/realms/synergyone`;
    sign = (claims) =>
      new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(issuer).setAudience('pharmtrack').setIssuedAt().setExpirationTime('5m').sign(privateKey);

    process.env.AUTH_MODE = 'oidc';
    process.env.PHARMTRACK_FIRST_ADMIN = 'SysAdmin';
    setSsoVerifier(new SsoVerifier(ssoConfigFromEnv({ SSO_ISSUER: issuer, SSO_AUDIENCE: 'pharmtrack', SSO_INTERNAL_URL: internal })));

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    setSsoVerifier(undefined);
    process.env.AUTH_MODE = savedAuth;
    delete process.env.PHARMTRACK_FIRST_ADMIN;
    server.close();
    await prisma.$disconnect();
  });

  const as = async (claims: Record<string, unknown>, facility?: string) => ({
    authorization: `Bearer ${await sign(claims)}`,
    ...(facility ? { 'x-facility-id': facility } : {}),
  });
  const admin = () => as({ sub: 'kc-admin', preferred_username: 'sysadmin' });

  it('adds the first administrator while the list is empty, and only then', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/me').set(await admin()).expect(200);
    expect(res.body).toMatchObject({ userId: 'sysadmin', roles: ['ADMINISTRATOR'], facilityIds: [] });
    await app.get(StaffService).bootstrapFirstAdmin({ AUTH_MODE: 'oidc', PHARMTRACK_FIRST_ADMIN: 'someone-else' });
    expect(await prisma.staffMember.count()).toBe(1);
  });

  it('refuses a SynergyOne ID account that is not on the list, saying why', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/me').set(await as({ sub: 'kc-akinyi', preferred_username: 'akinyi', employee_number: 'emp-001' })).expect(403);
    expect(res.body.error).toBe('NOT_LINKED');
  });

  it('lets an administrator add staff, and matches the sign-in on the employee number', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/staff')
      .set(await admin())
      .send({ name: 'Akinyi Otieno', employeeNumber: 'emp-001', roles: ['PHARMACIST'], facilityIds: ['FAC-1', 'FAC-2'] })
      .expect(201);
    expect(created.body.employeeNumber).toBe('EMP-001');
    app.get(StaffService)['cache'].clear(); // the refused attempt above is cached for 30 s

    const me = await request(app.getHttpServer()).get('/api/v1/me').set(await as({ sub: 'kc-akinyi', preferred_username: 'akinyi', employee_number: 'EMP-001' }, 'FAC-2')).expect(200);
    expect(me.body).toMatchObject({ userId: 'akinyi', name: 'Akinyi Otieno', roles: ['PHARMACIST'], facilityId: 'FAC-2', facilityIds: ['FAC-1', 'FAC-2'] });
    const row = await prisma.staffMember.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.ssoSubject).toBe('kc-akinyi');
    expect(row.lastSignInAt).not.toBeNull();

    // A pharmacist cannot manage staff, and cannot work at another facility.
    await request(app.getHttpServer()).get('/api/v1/staff').set(await as({ sub: 'kc-akinyi', employee_number: 'EMP-001' })).expect(403);
    await request(app.getHttpServer()).get('/api/v1/me').set(await as({ sub: 'kc-akinyi', employee_number: 'EMP-001' }, 'FAC-9')).expect(403);
    // Another account carrying the same employee number does not take over the linked record.
    await request(app.getHttpServer()).get('/api/v1/me').set(await as({ sub: 'kc-imposter', employee_number: 'EMP-001' })).expect(403);
  });

  it('switching someone off takes effect, and is audited', async () => {
    const [m] = await prisma.staffMember.findMany({ where: { employeeNumber: 'EMP-001' } });
    await request(app.getHttpServer()).patch(`/api/v1/staff/${m.id}`).set(await admin()).send({ active: false }).expect(200);
    await request(app.getHttpServer()).get('/api/v1/me').set(await as({ sub: 'kc-akinyi', employee_number: 'EMP-001' })).expect(403);
    expect(await prisma.auditLog.count({ where: { entityType: 'StaffMember', entityId: m.id } })).toBe(2);
  });

  it('refuses duplicates and records with neither username nor employee number', async () => {
    const h = await admin();
    await request(app.getHttpServer()).post('/api/v1/staff').set(h).send({ name: 'Dup', employeeNumber: 'EMP-001', roles: [] }).expect(409);
    await request(app.getHttpServer()).post('/api/v1/staff').set(h).send({ name: 'Nobody', roles: ['PHARMACIST'] }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/staff').set(h).send({ name: 'Bad role', username: 'x', roles: ['GOD'] }).expect(400);
  });

  it('stops an administrator from removing their own administrator role', async () => {
    const [m] = await prisma.staffMember.findMany({ where: { username: 'sysadmin' } });
    await request(app.getHttpServer()).patch(`/api/v1/staff/${m.id}`).set(await admin()).send({ roles: ['PHARMACIST'] }).expect(400);
  });
});
