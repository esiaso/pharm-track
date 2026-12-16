import { Logger } from '@nestjs/common';
import { HmisConnector, PrismaClient } from '@prisma/client';
import { Role } from '../common/roles';
import { hashPassword, passwordProblem } from '../common/password';
import type { FacilitiesService } from '../facilities/facilities.service';
import { facilityFor, storeFor } from '../integrations/clinitrack/settings';

/** CliniTrack's default facility (its seed data: code DEMO). */
export const DEMO_FACILITY = { hmisCode: 'DEMO', name: 'Demo County Referral Hospital (Level 4)', pharmacyName: 'Main pharmacy' };
export const DEFAULT_TEST_PASSWORD = 'PharmTrack2026';

/** One test user per role, all at CliniTrack's default facility and its main pharmacy. */
export const TEST_USERS: { username: string; name: string; role: Role }[] = [
  { username: 'sysadmin', name: 'System Administrator', role: Role.ADMINISTRATOR },
  { username: 'facadmin', name: 'Facility Administrator', role: Role.FACILITY_ADMIN },
  { username: 'pharmacist', name: 'Test Pharmacist', role: Role.PHARMACIST },
  { username: 'pharmtech', name: 'Test Pharmacy Technician', role: Role.PHARMACY_TECHNICIAN },
  { username: 'prescriber', name: 'Test Prescriber', role: Role.PRESCRIBER },
  { username: 'storekeeper', name: 'Test Store Keeper', role: Role.STORE_KEEPER },
];

/**
 * PHARMTRACK_SEED_TEST_USERS=true (never in production): sets up CliniTrack's
 * default facility (CliniTrack code DEMO, the PharmTrack id CLINITRACK_FACILITIES
 * gives it, else FAC-1) with its pharmacy (CLINITRACK_STORES, else STORE-MP),
 * and adds the TEST_USERS with the password PHARMTRACK_TEST_PASSWORD (default
 * PharmTrack2026). Users that already exist are left alone, so a changed
 * password stays changed.
 */
export async function seedTestUsers(prisma: PrismaClient, facilities: Pick<FacilitiesService, 'refresh'> | null, log: Pick<Logger, 'log'>, env: NodeJS.ProcessEnv = process.env) {
  if (env.PHARMTRACK_SEED_TEST_USERS !== 'true') return;
  if (env.NODE_ENV === 'production') throw new Error('PHARMTRACK_SEED_TEST_USERS is ignored in production.');
  const password = env.PHARMTRACK_TEST_PASSWORD || DEFAULT_TEST_PASSWORD;
  const problem = passwordProblem(password);
  if (problem) throw new Error(`PHARMTRACK_TEST_PASSWORD: ${problem}`);

  const facilityId = facilityFor(DEMO_FACILITY.hmisCode, env) === DEMO_FACILITY.hmisCode ? 'FAC-1' : facilityFor(DEMO_FACILITY.hmisCode, env);
  const storeId = storeFor(facilityId, 'outpatient', env) ?? 'STORE-MP';
  const connector: HmisConnector = env.CLINITRACK_PROTOCOL === 'synergyone' ? 'CLINITRACK_SYNERGYONE' : 'CLINITRACK_PHARMTRACK_V1';

  const existing = await prisma.facility.findUnique({ where: { id: facilityId } });
  if (!existing) {
    await prisma.facility.create({ data: { id: facilityId, name: DEMO_FACILITY.name, hmisConnector: connector, hmisFacilityCode: DEMO_FACILITY.hmisCode } });
  } else if (existing.name === existing.id) {
    await prisma.facility.update({ where: { id: facilityId }, data: { name: DEMO_FACILITY.name } }); // set up from the settings, without a name
  }
  const pharmacy = await prisma.pharmacy.findUnique({ where: { id: storeId } });
  if (!pharmacy) {
    const any = await prisma.pharmacy.count({ where: { facilityId, isDefault: true } });
    await prisma.pharmacy.create({ data: { id: storeId, facilityId, name: DEMO_FACILITY.pharmacyName, isDefault: any === 0 } });
  } else if (pharmacy.name === pharmacy.id) {
    await prisma.pharmacy.update({ where: { id: storeId }, data: { name: DEMO_FACILITY.pharmacyName } });
  }
  await facilities?.refresh();

  const hash = await hashPassword(password);
  let added = 0;
  for (const u of TEST_USERS) {
    if (await prisma.staffMember.findUnique({ where: { username: u.username } })) continue;
    await prisma.staffMember.create({
      data: { name: u.name, username: u.username, roles: [u.role], facilityIds: [facilityId], storeId, passwordHash: hash, passwordChangedAt: new Date() },
    });
    added++;
  }
  if (added) log.log(`Added ${added} test users at ${facilityId} / ${storeId} (PHARMTRACK_SEED_TEST_USERS).`);
}
