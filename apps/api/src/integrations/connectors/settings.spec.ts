import { seal, secretsKey, unseal } from './seal';
import { connection, resolveConnection, setSavedConnectors } from './settings';

const LONG = 'k'.repeat(32);

describe('connector keys', () => {
  it('are readable only with the same key and for the same purpose', () => {
    const env = { CONNECTOR_SECRETS_KEY: LONG };
    const s = seal('silp_x', 'SUPPLYTRACK.secret', env);
    expect(s).not.toContain('silp_x');
    expect(unseal(s, 'SUPPLYTRACK.secret', env)).toBe('silp_x');
    expect(() => unseal(s, 'CLINITRACK.secret', env)).toThrow();
    expect(() => unseal(s, 'SUPPLYTRACK.secret', { CONNECTOR_SECRETS_KEY: 'j'.repeat(32) })).toThrow();
  });

  it('cannot be saved in production without CONNECTOR_SECRETS_KEY', () => {
    expect(secretsKey({ NODE_ENV: 'production' })).toBeNull();
    expect(secretsKey({ NODE_ENV: 'production', CONNECTOR_SECRETS_KEY: 'short' })).toBeNull();
    expect(() => seal('x', 'p', { NODE_ENV: 'production' })).toThrow(/CONNECTOR_SECRETS_KEY/);
    expect(secretsKey({})).toBeTruthy();
  });
});

describe('connection in use', () => {
  const env = { SUPPLYTRACK_PROTOCOL: 'hmis-api', SUPPLYTRACK_BASE_URL: 'https://st.example/api/v1/', SUPPLYTRACK_API_KEY: 'server', SUPPLYTRACK_TOKEN: 'v1-token' };
  const row = { protocol: 'hmis-api', baseUrl: 'https://st.example/other', secret: null, inboundSecret: null, batches: null };

  it('is the server settings without a saved connector', () => {
    expect(resolveConnection('SUPPLYTRACK', null, env)).toMatchObject({ source: 'server', protocol: 'hmis-api', baseUrl: 'https://st.example/api/v1', secret: 'server' });
    expect(resolveConnection('CLINITRACK', null, {})).toMatchObject({ source: null, protocol: 'pharmtrack-v1', baseUrl: 'http://localhost:4000/api/v1' });
  });

  it("takes the server settings' key only to the same host", () => {
    expect(resolveConnection('SUPPLYTRACK', row, env).secret).toBe('server');
    expect(resolveConnection('SUPPLYTRACK', { ...row, baseUrl: 'https://elsewhere.example' }, env).secret).toBeUndefined();
    expect(resolveConnection('SUPPLYTRACK', { ...row, protocol: 'pharmtrack-v1' }, env).secret).toBe('v1-token');
  });

  it('does not fall back to localhost in production', () => {
    const saved = { ...process.env };
    process.env.NODE_ENV = 'production';
    delete process.env.CLINITRACK_BASE_URL;
    setSavedConnectors({});
    try {
      expect(() => connection('CLINITRACK')).toThrow(/not connected yet/);
    } finally {
      process.env = saved;
    }
  });
});
