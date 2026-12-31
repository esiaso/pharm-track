import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { inboundToken } from '../integrations/connectors/settings';
import { readSessionToken } from './local-auth';
import { SsoIdentity, SsoVerifier, ssoConfigFromEnv } from './sso';

export { Role } from './roles';
export type { Actor } from './roles';
import { Actor, Role } from './roles';

const ROLES_KEY = 'roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

const PUBLIC_KEY = 'public';
/** No sign-in needed (the password sign-in itself, and the sign-in settings the web app reads). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

const WEBHOOK_KEY = 'webhook';
/**
 * For callbacks from outside services that cannot sign in (an SMS gateway's
 * delivery reports). The caller must put SMS_WEBHOOK_SECRET in the URL as
 * ?token=…; it then acts as a SYSTEM user named after the service.
 */
export const Webhook = (service: string) => SetMetadata(WEBHOOK_KEY, service);

const SERVICE_TOKEN_KEY = 'service-token';
/**
 * For a sibling system that calls with its own fixed bearer token instead of
 * an SSO token (CliniTrack's companion messages carry `<COMPANION>_TOKEN`).
 * The caller must send `Authorization: Bearer <value of envVar>` (16+
 * characters), or the token saved for that system under Administration >
 * Connectors; it then acts as a SYSTEM user named after the service. With
 * neither set, every call is refused. With `orSignedIn`, a call without
 * that token is authenticated as usual instead (SSO / roles), so the endpoint
 * takes either.
 */
export const ServiceToken = (service: string, envVar: string, opts: { orSignedIn?: boolean } = {}) =>
  SetMetadata(SERVICE_TOKEN_KEY, { service, envVar, orSignedIn: !!opts.orSignedIn });

/** True when the token matches the secret (16+ characters), compared in constant time. */
export function webhookTokenOk(token: unknown, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || typeof token !== 'string') return false;
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

let verifier: SsoVerifier | undefined;

/** For tests: replace the SSO verifier. */
export function setSsoVerifier(v: SsoVerifier | undefined) {
  verifier = v;
}

/** A PharmTrack staff member that a SynergyOne ID sign-in matched. */
export interface StaffMatch {
  id: string;
  name: string;
  roles: Role[];
  /** Facilities the person may work at; empty = any. */
  facilityIds: string[];
  /** The pharmacy (store) the person works in, if set. */
  storeId?: string | null;
  /** Sign-in name shown in the audit trail. */
  username?: string | null;
  /** When the password was last set (seconds), so older sign-ins stop working. */
  passwordVersion?: number;
}

/** PharmTrack's staff list: gives roles and facilities to a SynergyOne ID identity or a password sign-in. */
export interface StaffDirectory {
  match(identity: SsoIdentity): Promise<StaffMatch | null>;
  /** An active staff member by id (password sign-in), else null. */
  byId(staffId: string): Promise<StaffMatch | null>;
}

let directory: StaffDirectory | undefined;

/** Registered by the staff module at start-up (and by tests). */
export function setStaffDirectory(d: StaffDirectory | undefined) {
  directory = d;
}

/** 403 for a valid SynergyOne ID sign-in that PharmTrack's staff list does not know (or has switched off). */
export class NotLinkedException extends ForbiddenException {
  constructor() {
    super({
      statusCode: 403,
      error: 'NOT_LINKED',
      message: 'Your SynergyOne ID account is not linked to a PharmTrack staff member. Ask a PharmTrack administrator to add you under Staff.',
    });
  }
}

/** The sign-in modes: SynergyOne ID, PharmTrack's own passwords, or trusted headers (development). */
export type AuthMode = 'oidc' | 'local' | 'dev-headers';
export const authMode = (): AuthMode => (process.env.AUTH_MODE as AuthMode | undefined) ?? 'dev-headers';

/** The facility a staff member works at for this request: the header if allowed, else their first. */
function staffFacility(staff: StaffMatch, header: string | undefined, fromToken?: string): string | undefined {
  const facilityId = header ?? fromToken ?? staff.facilityIds[0];
  // A system administrator works at their own facility by default and may look at any other.
  if (staff.roles.includes(Role.ADMINISTRATOR)) return facilityId;
  if (facilityId && staff.facilityIds.length && !staff.facilityIds.includes(facilityId)) {
    throw new ForbiddenException(`You are not set up to work at facility ${facilityId}. Allowed: ${staff.facilityIds.join(', ')}.`);
  }
  return facilityId;
}

/**
 * Resolves the caller.
 *
 * AUTH_MODE=oidc: verifies the SynergyOne SSO bearer token.
 * AUTH_MODE=local: verifies a PharmTrack session token from POST /auth/login
 * (username and password from the staff list); the person works at the one
 * facility and pharmacy on their record (a system administrator with no
 * facility set may pick any with x-facility-id).
 * AUTH_MODE=dev-headers (the default outside production) trusts x-user-id,
 * x-user-roles and x-facility-id headers so the API can be exercised locally.
 * main.ts refuses to start with dev-headers in production.
 */
export async function resolveActor(headers: Record<string, string | string[] | undefined>): Promise<Actor | null> {
  const mode = authMode();
  const header = typeof headers['x-facility-id'] === 'string' && headers['x-facility-id'] ? (headers['x-facility-id'] as string) : undefined;
  if (mode === 'local') {
    const auth = headers['authorization'];
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
    const session = await readSessionToken(auth.slice(7).trim());
    if (!session) return null;
    const staff = directory ? await directory.byId(session.staffId) : null;
    // Switched off, removed, or the password changed since this sign-in.
    if (!staff || (staff.passwordVersion ?? 0) > session.pwd) return null;
    return {
      id: staff.username ?? staff.id,
      roles: staff.roles,
      facilityId: staffFacility(staff, header),
      staff: { id: staff.id, name: staff.name, facilityIds: staff.facilityIds, storeId: staff.storeId ?? null },
    };
  }
  if (mode === 'oidc') {
    const auth = headers['authorization'];
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
    verifier ??= new SsoVerifier(ssoConfigFromEnv());
    const claims = await verifier.verifyClaims(auth.slice(7).trim());
    if (!claims) return null;
    if (verifier.config.rolesFrom === 'token') {
      const actor = verifier.toActor(claims);
      // A user may work across facilities; the token's facility wins, else the header picks one.
      if (actor && !actor.facilityId && header) actor.facilityId = header;
      return actor;
    }
    const identity = verifier.identity(claims);
    const staff = directory ? await directory.match(identity) : null;
    if (!staff) throw new NotLinkedException();
    // The header picks the facility being worked at, else the token's, else the person's first.
    return {
      id: identity.username ?? identity.subject,
      roles: staff.roles,
      facilityId: staffFacility(staff, header, identity.facilityId),
      staff: { id: staff.id, name: staff.name, facilityIds: staff.facilityIds, storeId: staff.storeId ?? null },
    };
  }
  if (mode !== 'dev-headers') return null;
  const id = headers['x-user-id'];
  if (typeof id !== 'string' || !id) return null;
  const roles = String(headers['x-user-roles'] ?? '')
    .split(',')
    .map((r) => r.trim().toUpperCase())
    .filter((r): r is Role => (Object.values(Role) as string[]).includes(r));
  return { id, roles, facilityId: header };
}

/**
 * A staff member limited to some facilities may not name another one in the
 * path (`:facilityId`), the query (`?facilityId=`) or the body (`facilityId`).
 */
export function assertFacilityAllowed(actor: Actor, req: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }) {
  const allowed = actor.staff?.facilityIds;
  if (!allowed?.length || actor.roles.includes(Role.ADMINISTRATOR)) return;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
  for (const v of [req.params?.facilityId, req.query?.facilityId, body.facilityId]) {
    if (typeof v === 'string' && v && !allowed.includes(v)) {
      throw new ForbiddenException(`You are not set up to work at facility ${v}. Allowed: ${allowed.join(', ')}.`);
    }
  }
}

/** The facility a request is about: the one asked for, else the caller's own when they are limited to some. */
export function scopedFacility(actor: Actor, asked?: string): string | undefined {
  if (asked) return asked;
  const limited = !!actor.staff?.facilityIds.length && !actor.roles.includes(Role.ADMINISTRATOR);
  return limited ? actor.facilityId : undefined;
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    if (req.path === '/health' || req.path === '/health/ready' || req.url?.startsWith('/docs')) return true;
    const webhook = this.reflector.get<string | undefined>(WEBHOOK_KEY, ctx.getHandler());
    if (webhook) {
      if (!webhookTokenOk(req.query?.token, process.env.SMS_WEBHOOK_SECRET)) throw new UnauthorizedException('Missing or invalid webhook token.');
      req.actor = { id: webhook, roles: [Role.SYSTEM] } satisfies Actor;
      return true;
    }
    const service = this.reflector.get<{ service: string; envVar: string; orSignedIn?: boolean } | undefined>(SERVICE_TOKEN_KEY, ctx.getHandler());
    if (service) {
      const bearer = /^Bearer (.+)$/i.exec(String(req.headers?.authorization ?? ''))?.[1]?.trim();
      if (webhookTokenOk(bearer, inboundToken(service.envVar))) {
        req.actor = { id: service.service, roles: [Role.SYSTEM] } satisfies Actor;
        return true;
      }
      if (!service.orSignedIn) throw new UnauthorizedException(`Missing or invalid ${service.service} token.`);
    }
    if (this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()])) return true;
    const actor = await resolveActor(req.headers);
    if (!actor) throw new UnauthorizedException('Missing or invalid credentials.');
    req.actor = actor;
    assertFacilityAllowed(actor, req);
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required || required.length === 0) return true;
    if (actor.roles.includes(Role.ADMINISTRATOR) || required.some((r) => actor.roles.includes(r))) return true;
    throw new ForbiddenException(`Requires one of: ${required.join(', ')}`);
  }
}

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  return ctx.switchToHttp().getRequest().actor;
});

/** Reads the Idempotency-Key header sent by the calling system. */
export const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext): string | undefined => {
  const v = ctx.switchToHttp().getRequest().headers['idempotency-key'];
  return typeof v === 'string' && v ? v : undefined;
});

export function primaryRole(actor: Actor): string {
  return actor.roles[0] ?? 'UNKNOWN';
}
