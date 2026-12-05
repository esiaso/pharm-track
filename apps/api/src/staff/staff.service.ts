import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, StaffMember } from '@prisma/client';
import { Actor, Role, setStaffDirectory, StaffDirectory, StaffMatch } from '../common/auth';
import { AuditService } from '../common/audit.service';
import type { SsoIdentity } from '../common/sso';
import { PrismaService } from '../prisma/prisma.service';
import { CreateStaffDto, UpdateStaffDto } from './staff.dto';

/** How long a sign-in's match is reused before the staff list is read again. */
const CACHE_MS = 30_000;

const normUsername = (v?: string | null) => (v?.trim() ? v.trim().toLowerCase() : null);
const normEmployeeNo = (v?: string | null) => (v?.trim() ? v.trim().toUpperCase() : null);

/**
 * PharmTrack's staff list. SynergyOne ID says who signed in; this says what
 * they may do here. A sign-in matches the SynergyOne subject recorded at an
 * earlier sign-in, else the employee number, else the username; the subject is
 * then recorded so a later change of username keeps the link.
 */
@Injectable()
export class StaffService implements StaffDirectory, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Staff');
  private readonly cache = new Map<string, { at: number; match: StaffMatch | null }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    setStaffDirectory(this);
    await this.bootstrapFirstAdmin().catch((e) => this.log.warn(`First administrator not created: ${(e as Error).message}`));
  }

  onModuleDestroy() {
    setStaffDirectory(undefined);
  }

  /**
   * PHARMTRACK_FIRST_ADMIN (a SynergyOne ID username): while the staff list is
   * empty, that person is added as an administrator so someone can sign in and
   * add everyone else.
   */
  async bootstrapFirstAdmin(env = process.env) {
    const username = normUsername(env.PHARMTRACK_FIRST_ADMIN);
    if (!username || env.AUTH_MODE !== 'oidc') return;
    if ((await this.prisma.staffMember.count()) > 0) return;
    await this.prisma.staffMember.create({ data: { name: username, username, roles: [Role.ADMINISTRATOR], facilityIds: [] } });
    this.log.log(`Added ${username} as the first PharmTrack administrator.`);
  }

  async match(identity: SsoIdentity): Promise<StaffMatch | null> {
    const hit = this.cache.get(identity.subject);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.match;
    const member = await this.find(identity);
    let match: StaffMatch | null = null;
    if (member?.active) {
      await this.prisma.staffMember.update({
        where: { id: member.id },
        data: { lastSignInAt: new Date(), ...(member.ssoSubject ? {} : { ssoSubject: identity.subject }) },
      });
      match = { id: member.id, name: member.name, roles: member.roles.filter(isRole), facilityIds: member.facilityIds };
    }
    this.cache.set(identity.subject, { at: Date.now(), match });
    return match;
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

  list() {
    return this.prisma.staffMember.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }] });
  }

  async create(actor: Actor, dto: CreateStaffDto) {
    const username = normUsername(dto.username);
    const employeeNumber = normEmployeeNo(dto.employeeNumber);
    if (!username && !employeeNumber) throw new BadRequestException('Give the SynergyOne ID username, the employee number, or both.');
    const created = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const m = await tx.staffMember.create({
          data: { name: dto.name.trim(), username, employeeNumber, roles: dto.roles, facilityIds: dto.facilityIds ?? [], active: dto.active ?? true },
        });
        await this.audit.log(tx, actor, 'staff.create', 'StaffMember', m.id, undefined, m);
        return m;
      }),
    );
    this.cache.clear();
    return created;
  }

  async update(actor: Actor, id: string, dto: UpdateStaffDto) {
    const before = await this.prisma.staffMember.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('No such staff member.');
    const data: Prisma.StaffMemberUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.username !== undefined) data.username = normUsername(dto.username);
    if (dto.employeeNumber !== undefined) data.employeeNumber = normEmployeeNo(dto.employeeNumber);
    if (dto.roles !== undefined) data.roles = dto.roles;
    if (dto.facilityIds !== undefined) data.facilityIds = dto.facilityIds;
    if (dto.active !== undefined) data.active = dto.active;
    if (dto.unlink) data.ssoSubject = null;
    const username = data.username !== undefined ? data.username : before.username;
    const employeeNumber = data.employeeNumber !== undefined ? data.employeeNumber : before.employeeNumber;
    if (!username && !employeeNumber) throw new BadRequestException('Keep the SynergyOne ID username, the employee number, or both.');
    if (before.id === actor.staff?.id && (dto.active === false || (dto.roles && !dto.roles.includes(Role.ADMINISTRATOR)))) {
      throw new BadRequestException('You cannot switch off your own account or remove your own administrator role.');
    }
    const updated = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const m = await tx.staffMember.update({ where: { id }, data });
        await this.audit.log(tx, actor, dto.unlink ? 'staff.unlink' : 'staff.update', 'StaffMember', id, before, m);
        return m;
      }),
    );
    this.cache.clear();
    return updated;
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
