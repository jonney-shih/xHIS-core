import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  const SECRET = 'x'.repeat(32);

  it('defaults to loopback, port 3000, info logging', () => {
    expect(loadConfig({ XHIS_API_AUTH_SECRET: SECRET })).toEqual({
      ok: true,
      value: { host: '127.0.0.1', port: 3000, logLevel: 'info', authSecret: SECRET, devIdentities: [], relayIntervalSeconds: 5, relayStaleSeconds: 60, readRequestsPerMinute: 120 },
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
    const directory = {
      XHIS_LDAP_URL: 'ldaps://dc.hospital.local:636',
      XHIS_LDAP_BIND_DN: 'cn=svc-xhis,ou=service,dc=hospital,dc=local',
      XHIS_LDAP_BIND_PASSWORD: 'bind-pw-Zq81',
      XHIS_LDAP_BASE_DN: 'ou=staff,dc=hospital,dc=local',
      XHIS_LDAP_GROUP_ROLE_MAP_FILE: 'groups.json',
    };

    it('is off unless XHIS_POSTGRES_URL is set', () => {
      expect(loadConfig(base)).toMatchObject({ ok: true });
      expect(JSON.stringify(loadConfig(base))).not.toContain('postgres');
    });

    it('requires a tenant id when a URL is given', () => {
      const result = loadConfig({ ...base, ...directory, XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis' });
      expect(result.ok).toBe(false);
    });

    it('accepts a URL with a tenant id and an approval policy file', () => {
      expect(
        loadConfig({
          ...base,
          ...directory,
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
          ...directory,
          XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis',
          XHIS_API_TENANT_ID: 'hospital-a',
          ...(file !== undefined && { XHIS_API_APPROVAL_POLICY_FILE: file }),
        });
        expect(result.ok, String(file)).toBe(false);
        expect(JSON.stringify(result)).toContain('XHIS_API_APPROVAL_POLICY_FILE');
      }
    });

    describe('durable data and development identities', () => {
      const durable = {
        ...base,
        XHIS_POSTGRES_URL: 'postgres://u:pw@db/xhis',
        XHIS_API_TENANT_ID: 'hospital-a',
        XHIS_API_APPROVAL_POLICY_FILE: '/etc/xhis/policy.json',
      };
      const devIdentities = '[{"id":"dr-lin","displayName":"Dr. Lin","roles":["physician"]}]';

      it('refuses Postgres with development identities, and says which variable to drop', () => {
        const result = loadConfig({ ...durable, XHIS_API_DEV_IDENTITIES: devIdentities });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.some((issue) => issue.includes('XHIS_API_DEV_IDENTITIES') && issue.includes('XHIS_POSTGRES_URL'))).toBe(true);
        }
      });

      it('refuses Postgres with no directory at all, rather than starting with nobody able to act', () => {
        const result = loadConfig(durable);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.some((issue) => issue.includes('XHIS_LDAP_URL'))).toBe(true);
      });

      it('has no switch that lets it through: no variable value makes Postgres accept development identities', () => {
        for (const extra of [{ XHIS_LDAP_ALLOW_INSECURE: 'true' }, { XHIS_API_ALLOW_DEV_IDENTITIES: 'true' }, { NODE_ENV: 'development' }]) {
          expect(loadConfig({ ...durable, XHIS_API_DEV_IDENTITIES: devIdentities, ...extra }).ok, JSON.stringify(extra)).toBe(false);
        }
      });

      it('still lets an in-memory dev run use development identities', () => {
        expect(loadConfig({ ...base, XHIS_API_DEV_IDENTITIES: devIdentities }).ok).toBe(true);
      });

      it('accepts Postgres with a directory', () => {
        expect(loadConfig({ ...durable, ...directory }).ok).toBe(true);
      });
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
        ...directory,
        XHIS_POSTGRES_URL: 'postgres://u:topsecret@db/xhis',
        XHIS_API_TENANT_ID: 'x'.repeat(129),
        XHIS_API_APPROVAL_POLICY_FILE: 'p.json',
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('topsecret');
    });
  });
  describe('LDAP identities', () => {
    const base = { XHIS_API_AUTH_SECRET: SECRET };
    const ldap = {
      XHIS_LDAP_URL: 'ldaps://dc.hospital.local:636',
      XHIS_LDAP_BIND_DN: 'cn=svc-xhis,ou=service,dc=hospital,dc=local',
      XHIS_LDAP_BIND_PASSWORD: 'bind-pw-Zq81',
      XHIS_LDAP_BASE_DN: 'ou=staff,dc=hospital,dc=local',
      XHIS_LDAP_GROUP_ROLE_MAP_FILE: 'groups.json',
    };

    it('is absent unless an XHIS_LDAP_* variable is set', () => {
      expect(JSON.stringify(loadConfig(base))).not.toContain('ldap');
    });

    it('reads the required block, with refresh 300s / max age 900s and TLS-only unless told otherwise', () => {
      expect(loadConfig({ ...base, ...ldap })).toMatchObject({
        ok: true,
        value: {
          ldap: {
            url: 'ldaps://dc.hospital.local:636',
            bindDn: 'cn=svc-xhis,ou=service,dc=hospital,dc=local',
            bindPassword: 'bind-pw-Zq81',
            baseDn: 'ou=staff,dc=hospital,dc=local',
            groupRoleMapFile: 'groups.json',
            refreshIntervalSeconds: 300,
            maxCacheAgeSeconds: 900,
            allowInsecure: false,
          },
        },
      });
    });

    it('passes the optional attribute names through, and leaves the keys out when not given', () => {
      const plain = loadConfig({ ...base, ...ldap });
      expect(JSON.stringify(plain)).not.toMatch(/userFilter|idAttribute|displayNameAttribute|groupAttribute/);
      expect(
        loadConfig({
          ...base,
          ...ldap,
          XHIS_LDAP_USER_FILTER: '(&(objectClass=person)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
          XHIS_LDAP_ID_ATTRIBUTE: 'uid',
          XHIS_LDAP_DISPLAY_NAME_ATTRIBUTE: 'cn',
          XHIS_LDAP_GROUP_ATTRIBUTE: 'isMemberOf',
        }),
      ).toMatchObject({
        ok: true,
        value: { ldap: { idAttribute: 'uid', displayNameAttribute: 'cn', groupAttribute: 'isMemberOf' } },
      });
    });

    it('treats a half-written block as an error naming every missing variable -- never a quiet fall-back to dev identities', () => {
      const result = loadConfig({ ...base, XHIS_LDAP_URL: ldap.XHIS_LDAP_URL });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        for (const name of ['BIND_DN', 'BIND_PASSWORD', 'BASE_DN', 'GROUP_ROLE_MAP_FILE']) {
          expect(result.error.some((issue) => issue.includes(`XHIS_LDAP_${name}`)), name).toBe(true);
        }
      }
    });

    it('also catches a misspelt URL variable: any other XHIS_LDAP_* setting makes the block mandatory', () => {
      const { XHIS_LDAP_URL: _omitted, ...withoutUrl } = ldap;
      const result = loadConfig({ ...base, ...withoutUrl, XHIS_LDAP_URI: ldap.XHIS_LDAP_URL });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.some((issue) => issue.includes('XHIS_LDAP_URL'))).toBe(true);
    });

    it('refuses plain ldap:// (the bind password would cross the network unencrypted) unless explicitly allowed', () => {
      const plainUrl = { ...ldap, XHIS_LDAP_URL: 'ldap://localhost:389' };
      expect(loadConfig({ ...base, ...plainUrl }).ok).toBe(false);
      expect(loadConfig({ ...base, ...plainUrl, XHIS_LDAP_ALLOW_INSECURE: 'false' }).ok).toBe(false);
      expect(loadConfig({ ...base, ...plainUrl, XHIS_LDAP_ALLOW_INSECURE: 'true' })).toMatchObject({
        ok: true,
        value: { ldap: { allowInsecure: true } },
      });
    });

    it('rejects anything that is not an ldap(s) URL, and never echoes a URL that carries credentials', () => {
      for (const bad of ['http://dc.hospital.local', 'dc.hospital.local', 'not a url']) {
        expect(loadConfig({ ...base, ...ldap, XHIS_LDAP_URL: bad }).ok, bad).toBe(false);
      }
      const result = loadConfig({ ...base, ...ldap, XHIS_LDAP_URL: 'ldap://svc:url-embedded-pw@dc.hospital.local' });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('url-embedded-pw');
    });

    it('bounds the refresh interval and the cache age, and requires the age to allow one missed refresh', () => {
      for (const bad of ['9', '3601', 'abc', '1.5', '-5']) {
        expect(loadConfig({ ...base, ...ldap, XHIS_LDAP_REFRESH_SECONDS: bad }).ok, `refresh ${bad}`).toBe(false);
      }
      expect(loadConfig({ ...base, ...ldap, XHIS_LDAP_MAX_CACHE_AGE_SECONDS: '86401' }).ok).toBe(false);
      // Default refresh is 300s, so an age below 600s leaves no room for a single failed refresh.
      expect(loadConfig({ ...base, ...ldap, XHIS_LDAP_MAX_CACHE_AGE_SECONDS: '599' }).ok).toBe(false);
      expect(loadConfig({ ...base, ...ldap, XHIS_LDAP_MAX_CACHE_AGE_SECONDS: '600' }).ok).toBe(true);
      expect(
        loadConfig({ ...base, ...ldap, XHIS_LDAP_REFRESH_SECONDS: '60', XHIS_LDAP_MAX_CACHE_AGE_SECONDS: '120' }),
      ).toMatchObject({ ok: true, value: { ldap: { refreshIntervalSeconds: 60, maxCacheAgeSeconds: 120 } } });
    });

    it('cannot be combined with dev identities: there is exactly one source of roles', () => {
      const result = loadConfig({
        ...base,
        ...ldap,
        XHIS_API_DEV_IDENTITIES: '[{"id":"dr-lin","displayName":"Dr. Lin","roles":["physician"]}]',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.some((issue) => issue.includes('XHIS_API_DEV_IDENTITIES'))).toBe(true);
    });

    it('never echoes the bind password, however the block is wrong', () => {
      const result = loadConfig({
        ...base,
        ...ldap,
        XHIS_LDAP_URL: 'http://wrong',
        XHIS_LDAP_BASE_DN: '',
        XHIS_LDAP_REFRESH_SECONDS: 'x',
        XHIS_API_PORT: 'nope',
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('bind-pw-Zq81');
    });
  });

  describe('read access settings', () => {
    const base = { XHIS_API_AUTH_SECRET: 'x'.repeat(32) };

    it('parses a read role list and a rate limit', () => {
      const result = loadConfig({ ...base, XHIS_API_READ_ROLES: ' physician, charge-nurse ', XHIS_API_READ_RATE_LIMIT: '30' });
      expect(result).toMatchObject({ ok: true, value: { readRoles: ['physician', 'charge-nurse'], readRequestsPerMinute: 30 } });
    });

    it('refuses a malformed role list rather than guessing who may read', () => {
      for (const bad of ['', 'physician,', ',physician', 'physician,,nurse', 'physician,physician']) {
        expect(loadConfig({ ...base, XHIS_API_READ_ROLES: bad }), JSON.stringify(bad)).toMatchObject({ ok: false });
      }
    });

    it('refuses a rate limit that is not a whole number in range', () => {
      for (const bad of ['0', '-1', '1.5', 'abc', '', '100001']) {
        expect(loadConfig({ ...base, XHIS_API_READ_RATE_LIMIT: bad }), JSON.stringify(bad)).toMatchObject({ ok: false });
      }
    });
  });
});

describe('XHIS_API_RELAY_STALE_SECONDS', () => {
  const base = { XHIS_API_AUTH_SECRET: 'x'.repeat(32) };

  it('defaults to a minute, or six intervals when that is longer', () => {
    expect(loadConfig(base)).toMatchObject({ ok: true, value: { relayStaleSeconds: 60 } });
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '30' })).toMatchObject({ ok: true, value: { relayStaleSeconds: 180 } });
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '3600' })).toMatchObject({ ok: true, value: { relayStaleSeconds: 21_600 } });
  });

  it('takes an explicit value of at least two intervals, and 0 means never fail readiness', () => {
    expect(loadConfig({ ...base, XHIS_API_RELAY_STALE_SECONDS: '10' })).toMatchObject({ ok: true, value: { relayStaleSeconds: 10 } });
    expect(loadConfig({ ...base, XHIS_API_RELAY_STALE_SECONDS: '0' })).toMatchObject({ ok: true, value: { relayStaleSeconds: 0 } });
  });

  it('refuses a value too short to tell a stuck relay from a slow pass', () => {
    const result = loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '5', XHIS_API_RELAY_STALE_SECONDS: '9' });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('XHIS_API_RELAY_STALE_SECONDS');
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '5', XHIS_API_RELAY_STALE_SECONDS: '10' })).toMatchObject({ ok: true });
  });

  it('does not judge the value against an interval when delivery is off', () => {
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '0', XHIS_API_RELAY_STALE_SECONDS: '1' })).toMatchObject({ ok: true });
  });

  it.each(['-1', '86401', '1.5', 'soon'])('refuses %j', (value) => {
    const result = loadConfig({ ...base, XHIS_API_RELAY_STALE_SECONDS: value });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('XHIS_API_RELAY_STALE_SECONDS');
  });
});

describe('XHIS_API_RELAY_INTERVAL_SECONDS', () => {
  const base = { XHIS_API_AUTH_SECRET: 'x'.repeat(32) };

  it('defaults to 5 seconds', () => {
    expect(loadConfig(base)).toMatchObject({ ok: true, value: { relayIntervalSeconds: 5 } });
  });

  it('takes a value, and 0 turns the delivery off', () => {
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '30' })).toMatchObject({ ok: true, value: { relayIntervalSeconds: 30 } });
    expect(loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: '0' })).toMatchObject({ ok: true, value: { relayIntervalSeconds: 0 } });
  });

  it.each(['-1', '3601', '1.5', 'soon', ''])('refuses %j', (value) => {
    const result = loadConfig({ ...base, XHIS_API_RELAY_INTERVAL_SECONDS: value });
    // An empty value is treated as unset; everything else is a reported error.
    if (value === '') {
      expect(result).toMatchObject({ ok: true, value: { relayIntervalSeconds: 5 } });
    } else {
      expect(result).toMatchObject({ ok: false });
      expect(JSON.stringify(result)).toContain('XHIS_API_RELAY_INTERVAL_SECONDS');
    }
  });
});
