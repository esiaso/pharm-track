import { checkConfig } from './config-check';
import { jobsEnabled } from './jobs';

const PROD_OK = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x@db/pt',
  AUTH_MODE: 'oidc',
  SSO_ISSUER: 'https://sso.synergyone.example',
  CLINITRACK_BASE_URL: 'https://clinitrack.internal/api/v1',
  CLINITRACK_TOKEN: 't',
  SUPPLYTRACK_BASE_URL: 'https://supplytrack.internal/api/v1',
  SUPPLYTRACK_TOKEN: 't',
  SMS_PROVIDER: 'http',
  SMS_API_URL: 'https://sms.example/send',
  SMS_API_KEY: 'k',
  FHIR_BASE_URL: 'https://pharmtrack.example/api/v1/fhir/R4',
  FHIR_FACILITIES: '{"FAC-1":"13023"}',
  RETENTION_ENABLED: 'true',
};

describe('startup settings check', () => {
  it('accepts a complete production setup', () => {
    expect(checkConfig(PROD_OK)).toEqual({ errors: [], warnings: [] });
  });

  it('checks the FHIR facility map', () => {
    expect(checkConfig({ ...PROD_OK, FHIR_FACILITIES: '{oops' }).errors).toEqual([expect.stringMatching(/FHIR_FACILITIES must be JSON/)]);
    expect(checkConfig({ ...PROD_OK, FHIR_FACILITIES: '' }).warnings).toEqual([expect.stringMatching(/FHIR_FACILITIES is not set/)]);
  });

  it('checks the settings for the siblings\' own protocols', () => {
    expect(checkConfig({ ...PROD_OK, SUPPLYTRACK_PROTOCOL: 'hmis-api' }).errors).toEqual([expect.stringMatching(/SUPPLYTRACK_API_KEY/)]);
    expect(checkConfig({ ...PROD_OK, SUPPLYTRACK_PROTOCOL: 'hmis-api', SUPPLYTRACK_API_KEY: 'silp_x' })).toEqual({ errors: [], warnings: [] });
    expect(checkConfig({ ...PROD_OK, SUPPLYTRACK_PROTOCOL: 'soap' }).errors[0]).toMatch(/pharmtrack-v1 or hmis-api/);
    const ct = checkConfig({ ...PROD_OK, CLINITRACK_PROTOCOL: 'synergyone' }).errors.join('\n');
    expect(ct).toMatch(/CLINITRACK_MESSAGES_TOKEN/);
    expect(ct).toMatch(/CLINITRACK_STORES/);
    expect(
      checkConfig({ ...PROD_OK, CLINITRACK_PROTOCOL: 'synergyone', CLINITRACK_MESSAGES_TOKEN: 'a-long-enough-token-1', CLINITRACK_STORES: '{"*":"STORE-OPD"}' }).errors,
    ).toEqual([]);
  });

  it('stops production on unsafe or missing settings', () => {
    const r = checkConfig({ ...PROD_OK, AUTH_MODE: 'dev-headers', CLINITRACK_BASE_URL: 'http://localhost:4000/api/v1', SMS_API_KEY: '', RETENTION_ACCESS_LOG_DAYS: '10' });
    expect(r.errors).toEqual([
      expect.stringMatching(/dev-headers is not allowed/),
      expect.stringMatching(/CLINITRACK_BASE_URL must point/),
      'SMS_PROVIDER=http needs SMS_API_KEY.',
      expect.stringMatching(/RETENTION_ACCESS_LOG_DAYS/),
    ]);
  });

  it('lets the connections be set up in PharmTrack instead', () => {
    const r = checkConfig({ ...PROD_OK, CLINITRACK_BASE_URL: undefined, CLINITRACK_TOKEN: undefined, SUPPLYTRACK_BASE_URL: undefined, SUPPLYTRACK_TOKEN: undefined });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/CliniTrack must be set up under Administration > Connectors/), expect.stringMatching(/SupplyTrack must be set up/)]);
    expect(checkConfig({ ...PROD_OK, CONNECTOR_SECRETS_KEY: 'short' }).errors).toEqual([expect.stringMatching(/CONNECTOR_SECRETS_KEY needs 32/)]);
  });

  it('warns about settings that work but are risky', () => {
    const r = checkConfig({ ...PROD_OK, SMS_PROVIDER: 'log', SUPPLYTRACK_TOKEN: '', RETENTION_ENABLED: '' });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(3);
  });

  it("checks the Africa's Talking settings", () => {
    const at = { ...PROD_OK, SMS_PROVIDER: 'africastalking', SMS_API_URL: '', AFRICASTALKING_USERNAME: 'clinic', SMS_SENDER_ID: 'SYNERGY', SMS_WEBHOOK_SECRET: 'a-long-webhook-secret' };
    expect(checkConfig(at)).toEqual({ errors: [], warnings: [] });
    expect(checkConfig({ ...at, AFRICASTALKING_USERNAME: '', SMS_API_KEY: '' }).errors).toEqual([
      'SMS_PROVIDER=africastalking needs AFRICASTALKING_USERNAME.',
      expect.stringMatching(/needs SMS_API_KEY/),
    ]);
    expect(checkConfig({ ...at, AFRICASTALKING_USERNAME: 'sandbox', SMS_SENDER_ID: '', SMS_WEBHOOK_SECRET: 'short' }).warnings).toEqual([
      expect.stringMatching(/simulator/),
      expect.stringMatching(/shared short code/),
      expect.stringMatching(/delivery reports .* are refused/),
    ]);
  });

  it('checks the decision support settings', () => {
    expect(checkConfig({ DATABASE_URL: 'x', DSS_KNOWLEDGE_PUBLISH: 'yes', DSS_MAJOR_INTERACTION_BLOCKS: 'maybe' }).errors).toEqual([
      'DSS_KNOWLEDGE_PUBLISH must be on or off.',
      'DSS_MAJOR_INTERACTION_BLOCKS must be on or off.',
    ]);
    expect(checkConfig({ DATABASE_URL: 'x', DSS_KNOWLEDGE_PUBLISH: 'on' }).errors).toEqual([]);
    expect(checkConfig({ ...PROD_OK, DSS_KNOWLEDGE_PUBLISH: 'on', CLINITRACK_MESSAGES_TOKEN: '' }).errors).toEqual([expect.stringMatching(/DSS_KNOWLEDGE_PUBLISH=on needs CLINITRACK_TOKEN/)]);
  });

  it('lets local development run on defaults', () => {
    expect(checkConfig({ DATABASE_URL: 'postgresql://localhost/pt' }).errors).toEqual([]);
  });

  it('runs jobs unless JOBS_ENABLED=false', () => {
    expect(jobsEnabled({})).toBe(true);
    expect(jobsEnabled({ JOBS_ENABLED: 'false' })).toBe(false);
  });
});
