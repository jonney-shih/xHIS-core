import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  const SECRET = 'x'.repeat(32);

  it('defaults to loopback, port 3000, info logging', () => {
    expect(loadConfig({ XHIS_API_AUTH_SECRET: SECRET })).toEqual({
      ok: true,
      value: { host: '127.0.0.1', port: 3000, logLevel: 'info', authSecret: SECRET, devIdentities: [] },
    });
  });

  it('refuses to start without an auth secret, or with a short one -- there is no default', () => {
    expect(loadConfig({}).ok).toBe(false);
    expect(loadConfig({ XHIS_API_AUTH_SECRET: 'x'.repeat(31) }).ok).toBe(false);
    expect(loadConfig({ XHIS_API_AUTH_SECRET: 'x'.repeat(32) }).ok).toBe(true);
  });

  it('never echoes the secret in an error message', () => {
    const result = loadConfig({ XHIS_API_AUTH_SECRET: 'short-secret', XHIS_API_PORT: 'x' });
    expect(JSON.stringify(result)).not.toContain('short-secret');
  });

  it('parses dev identities, and rejects malformed ones', () => {
    const ok = loadConfig({
      XHIS_API_AUTH_SECRET: SECRET,
      XHIS_API_DEV_IDENTITIES: '[{"id":"dr-lin","displayName":"Dr. Lin","roles":["physician"]}]',
    });
    expect(ok).toMatchObject({ ok: true, value: { devIdentities: [{ id: 'dr-lin', roles: ['physician'] }] } });

    for (const bad of ['not json', '{}', '[{"id":"","displayName":"x","roles":[]}]', '[{"id":"a","displayName":"x","roles":[1]}]']) {
      expect(loadConfig({ XHIS_API_AUTH_SECRET: SECRET, XHIS_API_DEV_IDENTITIES: bad }).ok, bad).toBe(false);
    }
  });

  it('reads host, port and log level from the environment', () => {
    expect(
      loadConfig({ XHIS_API_AUTH_SECRET: SECRET, XHIS_API_HOST: '0.0.0.0', XHIS_API_PORT: '8080', XHIS_API_LOG_LEVEL: 'warn' }),
    ).toMatchObject({ ok: true, value: { host: '0.0.0.0', port: 8080, logLevel: 'warn' } });
  });

  it.each(['0', '65536', '-1', '80.5', 'abc', '', ' 80'])('rejects port %j', (port) => {
    const result = loadConfig({ XHIS_API_AUTH_SECRET: SECRET, XHIS_API_PORT: port });
    expect(result.ok).toBe(false);
  });

  it('rejects an unknown log level and an empty host, reporting every problem at once', () => {
    const result = loadConfig({ XHIS_API_HOST: '', XHIS_API_LOG_LEVEL: 'loud', XHIS_API_PORT: 'x', XHIS_API_AUTH_SECRET: SECRET });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.error).toHaveLength(3);
  });

  describe('postgres persistence', () => {
    const base = { XHIS_API_AUTH_SECRET: SECRET };

    it('is off unless XHIS_POSTGRES_URL is set', () => {
      expect(loadConfig(base)).toMatchObject({ ok: true });
      expect(JSON.stringify(loadConfig(base))).not.toContain('postgres');
    });

    it('requires a tenant id when a URL is given', () => {
      const result = loadConfig({ ...base, XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis' });
      expect(result.ok).toBe(false);
    });

    it('accepts a URL with a tenant id and an approval policy file', () => {
      expect(
        loadConfig({
          ...base,
          XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis',
          XHIS_API_TENANT_ID: 'hospital-a',
          XHIS_API_APPROVAL_POLICY_FILE: '/etc/xhis/policy.json',
        }),
      ).toMatchObject({
        ok: true,
        value: {
          postgres: { connectionString: 'postgres://u:pw@db/xhis', tenantId: 'hospital-a' },
          approvalPolicyFile: '/etc/xhis/policy.json',
        },
      });
    });

    it('refuses durable storage without an approval policy file: real data is never governed by the placeholder', () => {
      for (const file of [undefined, '']) {
        const result = loadConfig({
          ...base,
          XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis',
          XHIS_API_TENANT_ID: 'hospital-a',
          ...(file !== undefined && { XHIS_API_APPROVAL_POLICY_FILE: file }),
        });
        expect(result.ok, String(file)).toBe(false);
        expect(JSON.stringify(result)).toContain('XHIS_API_APPROVAL_POLICY_FILE');
      }
    });

    it('lets an in-memory dev run supply a policy file too, and omits the key when none is given', () => {
      expect(loadConfig({ ...base, XHIS_API_APPROVAL_POLICY_FILE: 'p.json' })).toMatchObject({
        ok: true,
        value: { approvalPolicyFile: 'p.json' },
      });
      expect(JSON.stringify(loadConfig(base))).not.toContain('approvalPolicyFile');
    });

    it('rejects an over-long tenant id, and never echoes the connection string in an error', () => {
      const result = loadConfig({
        ...base,
        XHIS_POSTGRES_URL: 'postgres://u:topsecret@db/xhis',
        XHIS_API_TENANT_ID: 'x'.repeat(129),
        XHIS_API_APPROVAL_POLICY_FILE: 'p.json',
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('topsecret');
    });
  });
});
