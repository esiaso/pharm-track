import { jwtVerify, SignJWT } from 'jose';

/**
 * Session tokens for PharmTrack's own password sign-in (AUTH_MODE=local).
 * HS256, signed with AUTH_SECRET (32+ characters; required in production).
 * The token carries only the staff record's id; roles, facility and pharmacy
 * are read from the staff list on every request (cached briefly), so a change
 * or a switched-off account takes effect without waiting for the token to end.
 */
const ISSUER = 'pharmtrack';
const AUDIENCE = 'pharmtrack-web';
/** Development only: a fixed secret so sign-ins survive an API restart. */
const DEV_SECRET = 'pharmtrack-development-only-secret-do-not-use-in-production';

export function authSecret(env: Record<string, string | undefined> = process.env): Uint8Array {
  const s = env.AUTH_SECRET;
  if (s && s.length >= 32) return new TextEncoder().encode(s);
  if (env.NODE_ENV === 'production') throw new Error('AUTH_MODE=local needs AUTH_SECRET (32+ characters) in production.');
  return new TextEncoder().encode(DEV_SECRET);
}

/** How long a sign-in lasts, in hours (AUTH_SESSION_HOURS, default 12). */
export function sessionHours(env: Record<string, string | undefined> = process.env): number {
  const h = Number(env.AUTH_SESSION_HOURS);
  return Number.isFinite(h) && h > 0 && h <= 24 * 7 ? h : 12;
}

export async function issueSessionToken(staffId: string, passwordChangedAt?: Date | null): Promise<{ token: string; expiresAt: string }> {
  const hours = sessionHours();
  const exp = Math.floor(Date.now() / 1000) + Math.round(hours * 3600);
  const token = await new SignJWT({ pwd: passwordChangedAt ? Math.floor(passwordChangedAt.getTime() / 1000) : 0 })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(staffId)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(authSecret());
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** The staff id and password version in a valid token, else null. */
export async function readSessionToken(token: string): Promise<{ staffId: string; pwd: number } | null> {
  try {
    const { payload } = await jwtVerify(token, authSecret(), { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
    return payload.sub ? { staffId: payload.sub, pwd: typeof payload.pwd === 'number' ? payload.pwd : 0 } : null;
  } catch {
    return null;
  }
}
