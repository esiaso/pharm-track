import { createRemoteJWKSet, JWTPayload, jwtVerify } from 'jose';
import { Actor, Role } from './roles';

/**
 * SynergyOne SSO, assumed to be a standard OpenID Connect provider (for example
 * Keycloak). The API accepts its access tokens as `Authorization: Bearer …`.
 *
 *   AUTH_MODE=oidc
 *   SSO_ISSUER=https://sso.synergyone.example/realms/synergy
 *   SSO_AUDIENCE=pharmtrack                       (expected `aud`)
 *   SSO_JWKS_URL=…                                (optional; discovered from the issuer if unset)
 *   SSO_ROLES_CLAIM=realm_access.roles            (dotted path; default "roles")
 *   SSO_ROLE_MAP={"pharm-pharmacist":"PHARMACIST"} (optional; external → PharmTrack role names)
 *   SSO_FACILITY_CLAIM=facility_id                (optional)
 *   SSO_ROLES_FROM=pharmtrack                     (default; or "token")
 *   SSO_EMPLOYEE_NO_CLAIM=employee_number         (default)
 *   SSO_INTERNAL_URL=…                            (optional; how the API reaches the issuer, e.g. from Docker)
 *
 * SSO_ROLES_FROM=pharmtrack (the default, and how SynergyOne ID is set up: its
 * realm carries no app roles): the token says who the person is, and their
 * roles and facilities come from PharmTrack's staff list, matched on the
 * employee number (then the username). SSO_ROLES_FROM=token: roles come from
 * SSO_ROLES_CLAIM / SSO_ROLE_MAP in the token itself.
 */
export interface SsoConfig {
  issuer: string;
  audience?: string;
  jwksUrl?: string;
  rolesClaim: string;
  roleMap: Record<string, string>;
  facilityClaim: string;
  /** Where roles come from: PharmTrack's staff list (default) or the token. */
  rolesFrom?: 'pharmtrack' | 'token';
  employeeNoClaim?: string;
  /** Base URL the API uses to reach the issuer when it differs from the one in tokens (API in Docker, issuer on localhost). */
  internalUrl?: string;
}

/** Who the token says signed in, before PharmTrack's staff list gives roles. */
export interface SsoIdentity {
  subject: string;
  username?: string;
  employeeNumber?: string;
  name?: string;
  email?: string;
  /** Facility named in the token, if the issuer sends one. */
  facilityId?: string;
}

export function ssoConfigFromEnv(env = process.env): SsoConfig {
  if (!env.SSO_ISSUER) throw new Error('AUTH_MODE=oidc needs SSO_ISSUER.');
  const rolesFrom = env.SSO_ROLES_FROM || 'pharmtrack';
  if (rolesFrom !== 'pharmtrack' && rolesFrom !== 'token') throw new Error(`SSO_ROLES_FROM must be pharmtrack or token, not "${rolesFrom}".`);
  return {
    issuer: env.SSO_ISSUER,
    audience: env.SSO_AUDIENCE || undefined,
    jwksUrl: env.SSO_JWKS_URL || undefined,
    rolesClaim: env.SSO_ROLES_CLAIM || 'roles',
    roleMap: env.SSO_ROLE_MAP ? (JSON.parse(env.SSO_ROLE_MAP) as Record<string, string>) : {},
    facilityClaim: env.SSO_FACILITY_CLAIM || 'facility_id',
    rolesFrom,
    employeeNoClaim: env.SSO_EMPLOYEE_NO_CLAIM || 'employee_number',
    internalUrl: env.SSO_INTERNAL_URL || undefined,
  };
}

export class SsoVerifier {
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(readonly config: SsoConfig) {}

  /** Verifies the token's signature, issuer, audience and expiry; returns the actor (roles from the token) or null. */
  async verify(token: string): Promise<Actor | null> {
    const payload = await this.verifyClaims(token);
    return payload ? this.toActor(payload) : null;
  }

  /** Verifies the token and returns its claims, or null. */
  async verifyClaims(token: string): Promise<JWTPayload | null> {
    try {
      const issuers = [this.config.issuer, this.config.internalUrl].filter((i): i is string => !!i);
      const { payload } = await jwtVerify(token, await this.keys(), {
        issuer: issuers,
        audience: this.config.audience,
        clockTolerance: 30,
      });
      return payload.sub ? payload : null;
    } catch {
      return null;
    }
  }

  /** The person the token names: subject, username, employee number, name, e-mail and facility. */
  identity(payload: JWTPayload): SsoIdentity {
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
    const p = payload as Record<string, unknown>;
    return {
      subject: payload.sub!,
      username: str(p.preferred_username),
      employeeNumber: str(readPath(payload, this.config.employeeNoClaim || 'employee_number')),
      name: str(p.name),
      email: str(p.email),
      facilityId: str(readPath(payload, this.config.facilityClaim)),
    };
  }

  toActor(payload: JWTPayload): Actor | null {
    if (!payload.sub) return null;
    const raw = readPath(payload, this.config.rolesClaim);
    const external = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[ ,]+/) : [];
    const known = Object.values(Role) as string[];
    const roles = [...new Set(external.map((r) => this.config.roleMap[r] ?? r.toUpperCase()).filter((r) => known.includes(r)))] as Role[];
    const facility = readPath(payload, this.config.facilityClaim);
    const name = (payload as Record<string, unknown>).preferred_username;
    return { id: typeof name === 'string' ? name : payload.sub, roles, facilityId: typeof facility === 'string' ? facility : undefined };
  }

  private async keys() {
    if (!this.jwks) {
      let url = this.config.jwksUrl;
      if (!url) {
        const issuer = this.config.issuer.replace(/\/$/, '');
        const internal = this.config.internalUrl?.replace(/\/$/, '');
        const res = await fetch(`${internal ?? issuer}/.well-known/openid-configuration`);
        if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
        url = ((await res.json()) as { jwks_uri: string }).jwks_uri;
        // Discovery names the keys at the browser's address; from inside Docker use the internal one.
        if (internal && url.startsWith(issuer)) url = internal + url.slice(issuer.length);
      }
      this.jwks = createRemoteJWKSet(new URL(url));
    }
    return this.jwks;
  }
}

function readPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}
