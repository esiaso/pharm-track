/**
 * PharmTrack password sign-in (AUTH_MODE=local): test users at CliniTrack's
 * default facility, a system administrator who sets up facilities, and a
 * facility administrator limited to their own facility's users and reports.
 *
 * Opt-in: runs only when E2E_DATABASE_URL is set. It TRUNCATES the staff,
 * facility and audit tables in that database.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { facilityFor, storeFor } from '../src/integrations/clinitrack/settings';
import { DEFAULT_TEST_PASSWORD } from '../src/seed/test-users';

const run = process.env.E2E_DATABASE_URL ? describe : describe.skip;
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

run('PharmTrack password sign-in, facilities and facility administrators', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const saved = { ...process.env };
  const http = () => request(app.getHttpServer());
  const login = async (username: string, password = DEFAULT_TEST_PASSWORD) =>
    (await http().post('/api/v1/auth/login').send({ username, password }).expect(200)).body.token as string;
  const bearer = (t: string, facility?: string) => ({ authorization: `Bearer ${t}`, ...(facility ? { 'x-facility-id': facility } : {}) });

  beforeAll(async () => {
    prisma = new PrismaClient();
    await prisma.$executeRawUnsafe(`TRUNCATE "StaffMember", "Pharmacy", "Facility", "AuditLog" CASCADE`);
    Object.assign(process.env, {
      AUTH_MODE: 'local',
      PHARMTRACK_SEED_TEST_USERS: 'true',
      CLINITRACK_FACILITIES: '{"DEMO":"FAC-1"}',
      CLINITRACK_STORES: '{"FAC-1":"STORE-MP"}',
    });
    delete process.env.PHARMTRACK_FIRST_ADMIN;
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const k of ['AUTH_MODE', 'PHARMTRACK_SEED_TEST_USERS', 'CLINITRACK_FACILITIES', 'CLINITRACK_STORES']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await prisma.$disconnect();
  });

  it('sets up CliniTrack\'s default facility, its pharmacy and one test user per role', async () => {
    const f = await prisma.facility.findUniqueOrThrow({ where: { id: 'FAC-1' }, include: { pharmacies: true } });
    expect(f).toMatchObject({ name: 'Demo County Referral Hospital (Level 4)', hmisFacilityCode: 'DEMO' });
    expect(f.pharmacies.map((p) => p.id)).toEqual(['STORE-MP']);
    const users = await prisma.staffMember.findMany({ orderBy: { username: 'asc' } });
    expect(users.map((u) => u.username)).toEqual(['facadmin', 'pharmacist', 'pharmtech', 'prescriber', 'storekeeper', 'sysadmin']);
    expect(users.every((u) => u.facilityIds.join() === 'FAC-1' && u.storeId === 'STORE-MP' && u.passwordHash?.startsWith('scrypt$'))).toBe(true);
  });

  it('tells the web app the sign-in mode without a sign-in', async () => {
    expect((await http().get('/api/v1/auth/config').expect(200)).body).toMatchObject({ mode: 'local' });
  });

  it('signs a pharmacist in to their one facility and pharmacy', async () => {
    const t = await login('Pharmacist'); // usernames are not case sensitive
    const me = (await http().get('/api/v1/me').set(bearer(t)).expect(200)).body;
    expect(me).toMatchObject({ userId: 'pharmacist', roles: ['PHARMACIST'], facilityId: 'FAC-1', storeId: 'STORE-MP', facilityName: 'Demo County Referral Hospital (Level 4)', pharmacyName: 'Main pharmacy' });
    // Another facility is refused, in the header or the path.
    await http().get('/api/v1/me').set(bearer(t, 'FAC-2')).expect(403);
    await http().get('/api/v1/facilities/FAC-2/profile').set(bearer(t)).expect(403);
    // No headers-only sign-in, no made-up token.
    await http().get('/api/v1/me').set({ 'x-user-id': 'x', 'x-user-roles': 'ADMINISTRATOR' }).expect(401);
    await http().get('/api/v1/me').set(bearer('not-a-token')).expect(401);
    // Not an administrator.
    await http().get('/api/v1/staff').set(bearer(t)).expect(403);
  });

  it('refuses a wrong password the same way as an unknown user, and locks after five', async () => {
    const a = await http().post('/api/v1/auth/login').send({ username: 'prescriber', password: 'wrong-password-1' }).expect(401);
    const b = await http().post('/api/v1/auth/login').send({ username: 'nobody', password: 'wrong-password-1' }).expect(401);
    expect(a.body.message).toBe(b.body.message);
    for (let i = 0; i < 4; i++) await http().post('/api/v1/auth/login').send({ username: 'nobody', password: 'x' }).expect(401);
    await http().post('/api/v1/auth/login').send({ username: 'nobody', password: 'x' }).expect(429);
  });

  it('lets the system administrator add a facility with its HMIS connector and pharmacy', async () => {
    const t = await login('sysadmin');
    await http().post('/api/v1/facilities').set(bearer(t)).send({ id: 'FAC-2', name: 'Kisumu Annex', hmisConnector: 'CLINITRACK_SYNERGYONE' }).expect(400); // needs the CliniTrack code
    await http().post('/api/v1/facilities').set(bearer(t)).send({ id: 'FAC-2', name: 'Kisumu Annex', mflCode: '13023', hmisConnector: 'CLINITRACK_SYNERGYONE', hmisFacilityCode: 'KSM' }).expect(201);
    await http().post('/api/v1/facilities').set(bearer(t)).send({ id: 'FAC-3', name: 'Dup', hmisConnector: 'CLINITRACK_SYNERGYONE', hmisFacilityCode: 'KSM' }).expect(409);
    const f = (await http().post('/api/v1/facilities/FAC-2/pharmacies').set(bearer(t)).send({ id: 'STORE-KSM', name: 'Annex pharmacy' }).expect(201)).body;
    expect(f.pharmacies).toEqual([expect.objectContaining({ id: 'STORE-KSM', isDefault: true })]);
    // CliniTrack orders for KSM now land at FAC-2 and fill from its pharmacy, with no settings change.
    expect(facilityFor('KSM')).toBe('FAC-2');
    expect(storeFor('FAC-2', 'outpatient')).toBe('STORE-KSM');
    // The system administrator may look at another facility.
    expect((await http().get('/api/v1/me').set(bearer(t, 'FAC-2')).expect(200)).body.facilityId).toBe('FAC-2');
    // Others cannot manage facilities.
    await http().post('/api/v1/facilities').set(bearer(await login('facadmin'))).send({ id: 'FAC-9', name: 'x', hmisConnector: 'NONE' }).expect(403);
  });

  it('lets the facility administrator manage only their facility\'s users', async () => {
    const t = await login('facadmin');
    const list = (await http().get('/api/v1/staff').set(bearer(t)).expect(200)).body;
    expect(list.length).toBe(6);
    expect(list.some((m: { passwordHash?: string }) => 'passwordHash' in m)).toBe(false);
    // Adds a pharmacist to their facility and pharmacy.
    const added = (
      await http().post('/api/v1/staff').set(bearer(t)).send({ name: 'Achieng Odhiambo', username: 'achieng', roles: ['PHARMACIST'], facilityIds: ['FAC-1'], storeId: 'STORE-MP', password: 'Kisumu2026x' }).expect(201)
    ).body;
    expect(added).toMatchObject({ hasPassword: true, facilityIds: ['FAC-1'], storeId: 'STORE-MP' });
    // Not another facility, not a pharmacy elsewhere, not a system administrator, not a weak password.
    await http().post('/api/v1/staff').set(bearer(t)).send({ name: 'X', username: 'x1', roles: ['PHARMACIST'], facilityIds: ['FAC-2'], storeId: 'STORE-KSM', password: 'Kisumu2026x' }).expect(403);
    await http().post('/api/v1/staff').set(bearer(t)).send({ name: 'X', username: 'x2', roles: ['PHARMACIST'], facilityIds: ['FAC-1'], storeId: 'STORE-KSM', password: 'Kisumu2026x' }).expect(400);
    await http().post('/api/v1/staff').set(bearer(t)).send({ name: 'X', username: 'x3', roles: ['ADMINISTRATOR'], facilityIds: ['FAC-1'], storeId: 'STORE-MP', password: 'Kisumu2026x' }).expect(403);
    await http().post('/api/v1/staff').set(bearer(t)).send({ name: 'X', username: 'x4', roles: ['PHARMACIST'], facilityIds: ['FAC-1'], storeId: 'STORE-MP', password: 'short' }).expect(400);
    // Cannot change the system administrator.
    const sys = await prisma.staffMember.findUniqueOrThrow({ where: { username: 'sysadmin' } });
    await http().patch(`/api/v1/staff/${sys.id}`).set(bearer(t)).send({ active: false }).expect(403);
    // The new pharmacist signs in; a password reset ends that sign-in.
    const p = await login('achieng', 'Kisumu2026x');
    await http().get('/api/v1/me').set(bearer(p)).expect(200);
    await http().patch(`/api/v1/staff/${added.id}`).set(bearer(t)).send({ password: 'NewPass2026y' }).expect(200);
    await http().get('/api/v1/me').set(bearer(p)).expect(401);
    const p2 = await login('achieng', 'NewPass2026y');
    // Switching someone off ends their sign-in too.
    await http().patch(`/api/v1/staff/${added.id}`).set(bearer(t)).send({ active: false }).expect(200);
    await http().get('/api/v1/me').set(bearer(p2)).expect(401);
    await http().post('/api/v1/auth/login').send({ username: 'achieng', password: 'NewPass2026y' }).expect(403);
    expect(await prisma.auditLog.count({ where: { entityType: 'StaffMember', entityId: added.id } })).toBe(3);
  });

  it('lets the facility administrator see and generate their facility\'s reports, and no other\'s', async () => {
    const t = await login('facadmin');
    await http().get('/api/v1/reports/consumption').set(bearer(t)).expect(200);
    await http().get('/api/v1/reports/consumption?facilityId=FAC-2').set(bearer(t)).expect(403);
    await http().get('/api/v1/reports/runs').set(bearer(t)).expect(200);
    await http().get('/api/v1/reports/safety-overrides').set(bearer(t)).expect(403);
    await http().post('/api/v1/reports/runs').set(bearer(t)).send({ kind: 'STOCK_OUT', facilityId: 'FAC-2', period: '2026-11' }).expect(403);
  });

  it('lets a person change their own password', async () => {
    const t = await login('storekeeper');
    await http().post('/api/v1/auth/password').set(bearer(t)).send({ currentPassword: 'wrong', newPassword: 'Store2026keeper' }).expect(400);
    const fresh = (await http().post('/api/v1/auth/password').set(bearer(t)).send({ currentPassword: DEFAULT_TEST_PASSWORD, newPassword: 'Store2026keeper' }).expect(200)).body.token;
    await http().get('/api/v1/me').set(bearer(t)).expect(401);
    await http().get('/api/v1/me').set(bearer(fresh)).expect(200);
    await login('storekeeper', 'Store2026keeper');
  });
});
