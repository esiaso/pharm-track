import { ssoConfigFromEnv } from './sso';
import { labelSizeFromEnv, printersFromEnv } from '../domain/labels';
import { retentionFromEnv } from '../domain/retention';
import { fhirConfigFromEnv } from '../domain/fhir';
import { clinitrackSettingErrors } from '../integrations/clinitrack/settings';
import { dssSettingErrors } from '../dss/settings';

export type ConfigReport = { errors: string[]; warnings: string[] };

const isLocal = (url: string | undefined) => !url || /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/.test(url);

/**
 * Checks settings before the API starts. In production (NODE_ENV=production)
 * errors stop the process; elsewhere they are only reported, so local
 * development keeps working with the defaults.
 */
export function checkConfig(env: Record<string, string | undefined> = process.env): ConfigReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const prod = env.NODE_ENV === 'production';

  if (!env.DATABASE_URL) errors.push('DATABASE_URL is not set.');
  const auth = env.AUTH_MODE ?? 'dev-headers';
  if (auth === 'oidc') {
    try {
      ssoConfigFromEnv(env);
    } catch (e) {
      errors.push((e as Error).message);
    }
  } else if (auth === 'local') {
    if (prod && (env.AUTH_SECRET ?? '').length < 32) errors.push('AUTH_MODE=local needs AUTH_SECRET (32+ random characters) in production: it signs sign-in tokens.');
    else if (!prod && !env.AUTH_SECRET) warnings.push('AUTH_SECRET is not set; sign-in tokens use a development secret.');
  } else if (auth !== 'dev-headers') errors.push(`AUTH_MODE must be oidc, local or dev-headers, not "${auth}".`);
  else if (prod) errors.push('AUTH_MODE=dev-headers is not allowed in production. Set AUTH_MODE=oidc (SynergyOne ID) or AUTH_MODE=local (PharmTrack passwords).');
  if (env.PHARMTRACK_SEED_TEST_USERS === 'true') {
    if (prod) errors.push('PHARMTRACK_SEED_TEST_USERS=true is not allowed in production: it adds accounts with a known password.');
    else warnings.push('PHARMTRACK_SEED_TEST_USERS=true: test users with a known password are added at the CliniTrack default facility.');
  }

  for (const [name, url, token] of [
    ['CLINITRACK', env.CLINITRACK_BASE_URL, env.CLINITRACK_TOKEN],
    ['SUPPLYTRACK', env.SUPPLYTRACK_BASE_URL, env.SUPPLYTRACK_PROTOCOL === 'hmis-api' ? env.SUPPLYTRACK_API_KEY : env.SUPPLYTRACK_TOKEN],
  ] as const) {
    const label = name === 'CLINITRACK' ? 'CliniTrack' : 'SupplyTrack';
    if (prod && !url) {
      warnings.push(`${name}_BASE_URL is not set: ${label} must be set up under Administration > Connectors before PharmTrack can use it.`);
      continue;
    }
    if (prod && isLocal(url)) errors.push(`${name}_BASE_URL must point at the ${label} service in production.`);
    if (prod && url && !url.startsWith('https://')) warnings.push(`${name}_BASE_URL is not https; patient data would travel unencrypted unless the network is private.`);
    if (prod && !token) warnings.push(`${name === 'SUPPLYTRACK' && env.SUPPLYTRACK_PROTOCOL === 'hmis-api' ? 'SUPPLYTRACK_API_KEY' : `${name}_TOKEN`} is not set; calls to ${label} carry no credentials, unless a key is saved under Administration > Connectors.`);
  }

  if (env.CONNECTOR_SECRETS_KEY && env.CONNECTOR_SECRETS_KEY.length < 32) errors.push('CONNECTOR_SECRETS_KEY needs 32 or more random characters: it encrypts the keys saved under Administration > Connectors.');

  errors.push(...clinitrackSettingErrors(env as NodeJS.ProcessEnv));
  errors.push(...dssSettingErrors(env));
  if (prod && env.DSS_KNOWLEDGE_PUBLISH?.trim().toLowerCase() === 'on' && (!env.CLINITRACK_TOKEN || !env.CLINITRACK_MESSAGES_TOKEN))
    errors.push('DSS_KNOWLEDGE_PUBLISH=on needs CLINITRACK_TOKEN and CLINITRACK_MESSAGES_TOKEN in production, so knowledge releases travel with credentials.');
  if (env.SUPPLYTRACK_PROTOCOL && !['pharmtrack-v1', 'hmis-api'].includes(env.SUPPLYTRACK_PROTOCOL)) {
    errors.push(`SUPPLYTRACK_PROTOCOL must be pharmtrack-v1 or hmis-api, not "${env.SUPPLYTRACK_PROTOCOL}".`);
  }
  if (env.SUPPLYTRACK_PROTOCOL === 'hmis-api') {
    if (!env.SUPPLYTRACK_API_KEY) errors.push('SUPPLYTRACK_PROTOCOL=hmis-api needs SUPPLYTRACK_API_KEY (an API key with the hmis scope, from SupplyTrack → API clients).');
    if (env.SUPPLYTRACK_BATCHES === 'untracked') warnings.push('SUPPLYTRACK_BATCHES=untracked: labels and recall tracing show no real batch; SupplyTrack picks the batch.');
  }

  const sms = env.SMS_PROVIDER ?? 'log';
  if (sms === 'http') {
    if (!env.SMS_API_URL) errors.push('SMS_PROVIDER=http needs SMS_API_URL.');
    if (!env.SMS_API_KEY) errors.push('SMS_PROVIDER=http needs SMS_API_KEY.');
  } else if (sms === 'africastalking') {
    if (!env.AFRICASTALKING_USERNAME) errors.push('SMS_PROVIDER=africastalking needs AFRICASTALKING_USERNAME.');
    if (!env.SMS_API_KEY) errors.push('SMS_PROVIDER=africastalking needs SMS_API_KEY (the Africa\'s Talking API key).');
    if (prod && env.AFRICASTALKING_USERNAME === 'sandbox') warnings.push('AFRICASTALKING_USERNAME=sandbox: SMS go to the Africa\'s Talking simulator, not to patients.');
    if (!env.SMS_SENDER_ID) warnings.push('SMS_SENDER_ID is not set: Africa\'s Talking sends from its shared short code.');
    if (!env.SMS_WEBHOOK_SECRET || env.SMS_WEBHOOK_SECRET.length < 16) warnings.push('SMS_WEBHOOK_SECRET (16+ characters) is not set: delivery reports from Africa\'s Talking are refused.');
  } else if (sms === 'log') {
    if (prod) warnings.push('SMS_PROVIDER=log: patient SMS are written to the log, not sent.');
  } else errors.push(`SMS_PROVIDER must be africastalking, http or log, not "${sms}".`);

  for (const check of [retentionFromEnv, labelSizeFromEnv, printersFromEnv]) {
    try {
      check(env);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  for (const k of ['ADR_SERIOUS_DAYS', 'ADR_NON_SERIOUS_DAYS']) {
    const v = env[k];
    if (v !== undefined && v !== '' && !(Number.isInteger(Number(v)) && Number(v) > 0)) errors.push(`${k} must be a positive whole number of days.`);
  }
  if (env.HPT_CODE_PATTERN) {
    try {
      new RegExp(env.HPT_CODE_PATTERN);
    } catch {
      errors.push('HPT_CODE_PATTERN is not a valid regular expression.');
    }
  }
  if (env.FHIR_FACILITIES) {
    try {
      fhirConfigFromEnv({ FHIR_FACILITIES: env.FHIR_FACILITIES });
    } catch (e) {
      errors.push((e as Error).message);
    }
  } else if (prod) warnings.push('FHIR_FACILITIES is not set; FHIR dispenses and provenance name the facility by its PharmTrack id, not its MFL code (Kenya DHA ePrescription guide).');
  if (prod && !env.FHIR_BASE_URL) warnings.push('FHIR_BASE_URL is not set; FHIR links are built from the request host, which may be an internal name behind a proxy.');
  if (prod && env.RETENTION_ENABLED !== 'true') warnings.push('RETENTION_ENABLED is not true; the 7-year retention job will not run.');
  return { errors, warnings };
}
