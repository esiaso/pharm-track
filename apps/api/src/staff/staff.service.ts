import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, StaffMember } from '@prisma/client';
import { Actor, authMode, Role, setStaffDirectory, StaffDirectory, StaffMatch } from '../common/auth';
import { AuditService } from '../common/audit.service';
import { issueSessionToken } from '../common/local-auth';
import { hashPassword, passwordProblem, verifyPassword } from '../common/password';
import type { SsoIdentity } from '../common/sso';
import { FacilitiesService } from '../facilities/facilities.service';
import { PrismaService } from '../prisma/prisma.service';
import { seedTestUsers } from '../seed/test-users';
import { CreateStaffDto, UpdateStaffDto } from './staff.dto';

/** How long a sign-in's match is reused before the staff list is read again. */
const CACHE_MS = 30_000;
/** Wrong passwords allowed for one username before it is locked for LOCK_MS. */
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

const normUsername = (v?: string | null) => (v?.trim() ? v.trim().toLowerCase() : null);
const normEmployeeNo = (v?: string | null) => (v?.trim() ? v.trim().toUpperCase() : null);
const isSystemAdmin = (a: Actor) => a.roles.includes(Role.ADMINISTRATOR);

/** A staff record as the API shows it: never the password hash. */
export type StaffView = Omit<StaffMember, 'passwordHash'> & { hasPassword: boolean };
export function present(m: StaffMember): StaffView {
  const { passwordHash, ...rest } = m;
  return { ...rest, hasPassword: !!passwordHash };
}

/**
 * PharmTrack's staff list. It says what each person may do here, at which
 * facility and in which pharmacy. With SynergyOne ID (AUTH_MODE=oidc) the
 * token says who signed in, and a sign-in matches the SynergyOne subject
 * recorded at an earlier sign-in, else the employee number, else the username.
 * With AUTH_MODE=local people sign in here with a username and password.
 *
 * A system administrator (ADMINISTRATOR) manages everyone; a facility
 * administrator (FACILITY_ADMIN) manages the people of their own facility.
 */
@Injectable()
export class StaffService implements StaffDirectory, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Staff');
  private readonly cache = new Map<string, { at: number; match: StaffMatch | null }>();
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly facilities: FacilitiesService,
  ) {}

  async onModuleInit() {
    setStaffDirectory(this);
    await this.bootstrapFirstAdmin().catch((e) => this.log.warn(`First administrator not created: ${(e as Error).message}`));
    await seedTestUsers(this.prisma, this.facilities, this.log).catch((e) => this.log.warn(`Test users not added: ${(e as Error).message}`));
  }

  onModuleDestroy() {
    setStaffDirectory(undefined);
  }

  /**
   * PHARMTRACK_FIRST_ADMIN: while the staff list is empty, that person is
   * added as a system administrator so someone can sign in and add everyone
   * else. With AUTH_MODE=oidc it is a SynergyOne ID username; with
   * AUTH_MODE=local it also needs PHARMTRACK_FIRST_ADMIN_PASSWORD.
   */
  async bootstrapFirstAdmin(env = process.env) {
    const username = normUsername(env.PHARMTRACK_FIRST_ADMIN);
    if (!username || (env.AUTH_MODE !== 'oidc' && env.AUTH_MODE !== 'local')) return;
    if ((await this.prisma.staffMember.count()) > 0) return;
    let passwordHash: string | null = null;
    if (env.AUTH_MODE === 'local') {
      const pw = env.PHARMTRACK_FIRST_ADMIN_PASSWORD ?? '';
      const problem = passwordProblem(pw);
      if (problem) throw new Error(`PHARMTRACK_FIRST_ADMIN_PASSWORD: ${problem}`);
      passwordHash = await hashPassword(pw);
    }
    await this.prisma.staffMember.create({
      data: { name: username, username, roles: [Role.ADMINISTRATOR], facilityIds: [], passwordHash, passwordChangedAt: passwordHash ? new Date() : null },
    });
    this.log.log(`Added ${username} as the first PharmTrack system administrator.`);
  }

  // ─── Sign-in ─────────────────────────────────────────────────────────────

  async match(identity: SsoIdentity): Promise<StaffMatch | null> {
    const hit = this.cache.get(`sso:${identity.subject}`);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.match;
    const member = await this.find(identity);
    let match: StaffMatch | null = null;
    if (member?.active) {
      await this.prisma.staffMember.update({
        where: { id: member.id },
        data: { lastSignInAt: new Date(), ...(member.ssoSubject ? {} : { ssoSubject: identity.subject }) },
      });
      match = toMatch(member);
    }
    this.cache.set(`sso:${identity.subject}`, { at: Date.now(), match });
    return match;
  }

  async byId(staffId: string): Promise<StaffMatch | null> {
    const hit = this.cache.get(`id:${staffId}`);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.match;
    const member = await this.prisma.staffMember.findUnique({ where: { id: staffId } }).catch(() => null);
    const match = member?.active ? toMatch(member) : null;
    this.cache.set(`id:${staffId}`, { at: Date.now(), match });
    return match;
  }

  /** PharmTrack password sign-in (AUTH_MODE=local). The same answer for an unknown user and a wrong password. */
  async login(usernameRaw: string, password: string) {
    if (authMode() !== 'local') throw new BadRequestException('PharmTrack password sign-in is off here (AUTH_MODE is not local).');
    const username = normUsername(usernameRaw) ?? '';
    const lock = this.failures.get(username);
    if (lock && lock.count >= MAX_FAILURES && lock.until > Date.now()) {
      throw new HttpException(`Too many wrong passwords. Try again in ${Math.ceil((lock.until - Date.now()) / 60_000)} minutes, or ask an administrator to reset it.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    const member = await this.prisma.staffMember.findUnique({ where: { username } });
    const ok = await verifyPassword(password, member?.passwordHash);
    if (!ok || !member) {
      const prev = lock && lock.until > Date.now() ? lock.count : 0;
      this.failures.set(username, { count: prev + 1, until: Date.now() + LOCK_MS });
      throw new UnauthorizedException('Wrong username or password.');
    }
    if (!member.active) throw new ForbiddenException('This account is switched off. Ask your facility administrator.');
    if (!member.roles.includes(Role.ADMINISTRATOR) && member.facilityIds.length !== 1) {
      throw new ForbiddenException('Your account is not tied to a facility yet. Ask your facility administrator.');
    }
    this.failures.delete(username);
    await this.prisma.staffMember.update({ where: { id: member.id }, data: { lastSignInAt: new Date() } });
    return issueSessionToken(member.id, member.passwordChangedAt);
  }

  /** A signed-in person changes their own password; their other sign-ins end. */
  async changeOwnPassword(actor: Actor, currentPassword: string, newPassword: string) {
    if (!actor.staff) throw new BadRequestException('Only a PharmTrack staff sign-in has a password here.');
    const member = await this.prisma.staffMember.findUniqueOrThrow({ where: { id: actor.staff.id } });
    if (!(await verifyPassword(currentPassword, member.passwordHash))) throw new BadRequestException('The current password is wrong.');
    const problem = passwordProblem(newPassword);
    if (problem) throw new BadRequestException(problem);
    const changedAt = nextPasswordTime(member.passwordChangedAt);
    await this.prisma.$transaction(async (tx) => {
      await tx.staffMember.update({ where: { id: member.id }, data: { passwordHash: await hashPassword(newPassword), passwordChangedAt: changedAt } });
      await this.audit.log(tx, actor, 'staff.password', 'StaffMember', member.id, undefined, { by: 'self' });
    });
    this.cache.clear();
    return issueSessionToken(member.id, changedAt);
  }

  private async find(identity: SsoIdentity): Promise<StaffMember | null> {
    const linked = await this.prisma.staffMember.findUnique({ where: { ssoSubject: identity.subject } });
    if (linked) return linked;
    // Not linked yet: only a record still free to link (never one tied to another account).
    const employeeNumber = normEmployeeNo(identity.employeeNumber);
    if (employeeNumber) {
      const m = await this.prisma.staffMember.findUnique({ where: { employeeNumber } });
      if (m) return m.ssoSubject ? null : m;
    }
    const username = normUsername(identity.username);
    if (username) {
      const m = await this.prisma.staffMember.findUnique({ where: { username } });
      if (m && !m.ssoSubject) return m;
    }
    return null;
  }

  // ─── Managing the list ───────────────────────────────────────────────────

  /** Everyone for a system administrator; a facility administrator sees the people of their facility. */
  async list(actor: Actor) {
    const where: Prisma.StaffMemberWhereInput = isSystemAdmin(actor) ? {} : { facilityIds: { has: this.ownFacility(actor) } };
    return (await this.prisma.staffMember.findMany({ where, orderBy: [{ active: 'desc' }, { name: 'asc' }] })).map(present);
  }

  async create(actor: Actor, dto: CreateStaffDto) {
    const username = normUsername(dto.username);
    const employeeNumber = normEmployeeNo(dto.employeeNumber);
    if (!username && !employeeNumber) throw new BadRequestException('Give the username, the employee number, or both.');
    const facilityIds = this.allowedFacilities(actor, dto.facilityIds ?? []);
    this.checkRolesAllowed(actor, dto.roles);
    const storeId = dto.storeId?.trim() || null;
    const passwordHash = dto.password ? await this.newPasswordHash(dto.password) : null;
    await this.checkSignIn({ username, roles: dto.roles, facilityIds, storeId, hasPassword: !!passwordHash });
    const created = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const m = await tx.staffMember.create({
          data: {
            name: dto.name.trim(), username, employeeNumber, roles: dto.roles, facilityIds, storeId, active: dto.active ?? true,
            passwordHash, passwordChangedAt: passwordHash ? new Date() : null,
          },
        });
        await this.audit.log(tx, actor, 'staff.create', 'StaffMember', m.id, undefined, present(m));
        return m;
      }),
    );
    this.cache.clear();
    return present(created);
  }

  async update(actor: Actor, id: string, dto: UpdateStaffDto) {
    const before = await this.prisma.staffMember.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('No such staff member.');
    if (!isSystemAdmin(actor)) {
      const own = this.ownFacility(actor);
      if (!before.facilityIds.includes(own)) throw new NotFoundException('No such staff member at your facility.');
      if (before.roles.includes(Role.ADMINISTRATOR) || before.roles.includes(Role.SYSTEM)) {
        throw new ForbiddenException('Only a system administrator can change a system administrator or a system account.');
      }
    }
    const data: Prisma.StaffMemberUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.username !== undefined) data.username = normUsername(dto.username);
    if (dto.employeeNumber !== undefined) data.employeeNumber = normEmployeeNo(dto.employeeNumber);
    if (dto.roles !== undefined) {
      this.checkRolesAllowed(actor, dto.roles);
      data.roles = dto.roles;
    }
    if (dto.facilityIds !== undefined) data.facilityIds = this.allowedFacilities(actor, dto.facilityIds);
    if (dto.storeId !== undefined) data.storeId = dto.storeId.trim() || null;
    if (dto.active !== undefined) data.active = dto.active;
    if (dto.unlink) data.ssoSubject = null;
    if (dto.password) {
      data.passwordHash = await this.newPasswordHash(dto.password);
      data.passwordChangedAt = nextPasswordTime(before.passwordChangedAt);
    }
    const after = {
      username: data.username !== undefined ? (data.username as string | null) : before.username,
      employeeNumber: data.employeeNumber !== undefined ? (data.employeeNumber as string | null) : before.employeeNumber,
      roles: (data.roles as string[] | undefined) ?? before.roles,
      facilityIds: (data.facilityIds as string[] | undefined) ?? before.facilityIds,
      storeId: data.storeId !== undefined ? (data.storeId as string | null) : before.storeId,
    };
    if (!after.username && !after.employeeNumber) throw new BadRequestException('Keep the username, the employee number, or both.');
    const self = before.id === actor.staff?.id;
    if (self && (dto.active === false || (dto.roles && before.roles.some((r) => (r === Role.ADMINISTRATOR || r === Role.FACILITY_ADMIN) && !dto.roles!.includes(r))))) {
      throw new BadRequestException('You cannot switch off your own account or remove your own administrator role.');
    }
    await this.checkSignIn({ ...after, hasPassword: !!(data.passwordHash ?? before.passwordHash) });
    const updated = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const m = await tx.staffMember.update({ where: { id }, data });
        const action = dto.unlink ? 'staff.unlink' : dto.password && Object.keys(data).length === 2 ? 'staff.password' : 'staff.update';
        await this.audit.log(tx, actor, action, 'StaffMember', id, present(before), present(m));
        return m;
      }),
    );
    this.cache.clear();
    return present(updated);
  }

  // ─── Rules ───────────────────────────────────────────────────────────────

  private ownFacility(actor: Actor): string {
    if (!actor.facilityId) throw new ForbiddenException('Your account is not tied to a facility.');
    return actor.facilityId;
  }

  /** A facility administrator can only give people their own facility. */
  private allowedFacilities(actor: Actor, asked: string[]): string[] {
    if (isSystemAdmin(actor)) return asked;
    const own = this.ownFacility(actor);
    if (asked.some((f) => f !== own)) throw new ForbiddenException(`You can only add people to your own facility (${own}).`);
    return [own];
  }

  private checkRolesAllowed(actor: Actor, roles: Role[]) {
    if (isSystemAdmin(actor)) return;
    const refused = roles.filter((r) => r === Role.ADMINISTRATOR || r === Role.SYSTEM);
    if (refused.length) throw new ForbiddenException(`Only a system administrator can give the ${refused.join(' or ')} role.`);
  }

  private async newPasswordHash(password: string) {
    const problem = passwordProblem(password);
    if (problem) throw new BadRequestException(problem);
    return hashPassword(password);
  }

  /**
   * A password sign-in is tied to one facility (set up under Facilities) and,
   * for everyone but administrators, one of its pharmacies. A pharmacy given
   * for anyone must belong to their facility.
   */
  private async checkSignIn(m: { username: string | null; roles: string[]; facilityIds: string[]; storeId: string | null; hasPassword: boolean }) {
    const pharmacy = m.storeId ? await this.prisma.pharmacy.findUnique({ where: { id: m.storeId } }) : null;
    if (pharmacy && m.facilityIds.length && !m.facilityIds.includes(pharmacy.facilityId)) {
      throw new BadRequestException(`Pharmacy ${pharmacy.id} belongs to facility ${pharmacy.facilityId}, not ${m.facilityIds.join(', ')}.`);
    }
    if (!m.hasPassword) return;
    if (!m.username) throw new BadRequestException('A password sign-in needs a username.');
    const sysAdmin = m.roles.includes(Role.ADMINISTRATOR);
    if (m.facilityIds.length !== 1 && !(sysAdmin && m.facilityIds.length === 0)) throw new BadRequestException('A password sign-in is tied to exactly one facility.');
    const [fid] = m.facilityIds;
    if (fid) {
      const facility = await this.prisma.facility.findUnique({ where: { id: fid } });
      if (!facility) throw new BadRequestException(`Facility ${fid} is not set up. A system administrator adds it under Administration > Facilities.`);
      if (m.storeId && !pharmacy) throw new BadRequestException(`${m.storeId} is not a pharmacy at ${facility.name}.`);
    }
    if (!m.storeId && !sysAdmin && !m.roles.includes(Role.FACILITY_ADMIN)) throw new BadRequestException('Choose the pharmacy this person works in.');
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const field = String((e.meta?.target as string[] | undefined)?.[0] ?? 'value');
        throw new ConflictException(`Another staff member already has that ${field === 'employeeNumber' ? 'employee number' : field}.`);
      }
      throw e;
    }
  }
}

function isRole(r: string): r is Role {
  return (Object.values(Role) as string[]).includes(r);
}

function toMatch(m: StaffMember): StaffMatch {
  return {
    id: m.id,
    name: m.name,
    roles: m.roles.filter(isRole),
    facilityIds: m.facilityIds,
    storeId: m.storeId,
    username: m.username,
    passwordVersion: m.passwordChangedAt ? Math.floor(m.passwordChangedAt.getTime() / 1000) : 0,
  };
}

/** Tokens carry the password time in whole seconds: a new one must be at least a second later, so earlier sign-ins end. */
function nextPasswordTime(prev: Date | null): Date {
  const now = new Date();
  if (prev && Math.floor(now.getTime() / 1000) <= Math.floor(prev.getTime() / 1000)) return new Date((Math.floor(prev.getTime() / 1000) + 1) * 1000);
  return now;
}
