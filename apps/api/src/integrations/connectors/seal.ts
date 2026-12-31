import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Keeps connector keys encrypted in the database (AES-256-GCM), as
 * `v1.<iv>.<tag>.<text>` in base64url. The key comes from
 * CONNECTOR_SECRETS_KEY, so a copy of the database alone does not give the
 * keys away. `purpose` (system and field) is authenticated: a value cannot be
 * moved to another field.
 */
const DEVELOPMENT_KEY = 'pharmtrack-development-only-connector-key';
export const SECRETS_KEY_HELP = 'Set CONNECTOR_SECRETS_KEY (32+ random characters, the same for the API and the jobs worker) in the server settings to save keys here.';

/** The configured key, or null when keys cannot be saved (production without CONNECTOR_SECRETS_KEY). */
export function secretsKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const k = env.CONNECTOR_SECRETS_KEY ?? '';
  if (k.length >= 32) return k;
  return env.NODE_ENV === 'production' || k ? null : DEVELOPMENT_KEY;
}

function derive(env: NodeJS.ProcessEnv): Buffer {
  const k = secretsKey(env);
  if (!k) throw new Error(SECRETS_KEY_HELP);
  return Buffer.from(hkdfSync('sha256', k, '', 'pharmtrack/connector-secrets/v1', 32));
}

export function seal(plain: string, purpose: string, env: NodeJS.ProcessEnv = process.env): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', derive(env), iv).setAAD(Buffer.from(purpose));
  const text = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', ...[iv, c.getAuthTag(), text].map((b) => b.toString('base64url'))].join('.');
}

/** Throws when the value was sealed with another key, for another purpose, or was changed. */
export function unseal(sealed: string, purpose: string, env: NodeJS.ProcessEnv = process.env): string {
  const [v, iv, tag, text] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || text === undefined) throw new Error('Not a sealed value.');
  const d = createDecipheriv('aes-256-gcm', derive(env), Buffer.from(iv, 'base64url'), { authTagLength: 16 })
    .setAAD(Buffer.from(purpose))
    .setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(text, 'base64url')), d.final()]).toString('utf8');
}
