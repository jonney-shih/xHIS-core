import { err, ok, type Identity, type Result } from '@xhis/core';

export interface ApiConfig {
  /** Loopback by default: exposing the API on a network interface is an
   * explicit deployment decision, never an accident of defaults. */
  readonly host: string;
  readonly port: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  /** Signs and verifies the stub session tokens. Required, never defaulted:
   * a default secret would be a credential everyone knows. */
  readonly authSecret: string;
  /** DEV ONLY: identities for the in-memory identity provider. Real
   * deployments resolve roles through `@xhis/ldap-identity` instead.
   * Mutually exclusive with `ldap`. */
  readonly devIdentities: readonly Identity[];
  /** Present: roles come from the directory. Absent: `devIdentities`
   * (never with `postgres`: `loadConfig` refuses that combination). */
  readonly ldap?: LdapConfig;
  /** Absent: an in-memory shell (nothing survives a restart). Present: a
   * real Postgres shell. Never logged -- it may carry a password. */
  readonly postgres?: { readonly connectionString: string; readonly tenantId: string };
  /** Path of the institution-approved approval policy (JSON,
   * `docs/APPROVAL_POLICY.md`). Required whenever `postgres` is set. */
  readonly approvalPolicyFile?: string;
  /** Seconds between passes that deliver committed lab orders to the lab.
   * 0 turns the delivery off (an order then stays "awaiting the lab"). */
  readonly relayIntervalSeconds: number;
  /** Past this many seconds without a good relay pass `/readyz` fails; 0 = report the lag, never fail. */
  readonly relayStaleSeconds: number;
  /** Roles allowed to read clinical data. Absent: every role the approval
   * policy lists (see `defaultReadRoles`). */
  readonly readRoles?: readonly string[];
  /** Reads per actor per minute; 429 beyond it. */
  readonly readRequestsPerMinute: number;
}

/** Where roles come from in a real deployment (`docs/APPROVAL_POLICY.md`,
 * `README.md`). Every field but the optional attribute names is required. */
export interface LdapConfig {
  /** `ldaps://...`. Plain `ldap://` only with `allowInsecure`. */
  readonly url: string;
  readonly bindDn: string;
  /** Never logged, never in an error message. */
  readonly bindPassword: string;
  readonly baseDn: string;
  /** Path of the JSON `{ "<group DN>": "<role>" }` map. */
  readonly groupRoleMapFile: string;
  readonly userFilter?: string;
  readonly idAttribute?: string;
  readonly displayNameAttribute?: string;
  readonly groupAttribute?: string;
  /** Pause between directory refreshes. Also the worst-case delay before a
   * revoked role stops working. */
  readonly refreshIntervalSeconds: number;
  /** A snapshot older than this is refused: everyone is turned away rather
   * than served from stale roles. */
  readonly maxCacheAgeSeconds: number;
  readonly allowInsecure: boolean;
}

const MIN_SECRET_LENGTH = 32;
const DEFAULT_READ_REQUESTS_PER_MINUTE = 120;
const DEFAULT_LDAP_REFRESH_SECONDS = 300;
const DEFAULT_LDAP_MAX_CACHE_AGE_SECONDS = 900;
const DEFAULT_RELAY_INTERVAL_SECONDS = 5;
const MIN_RELAY_STALE_SECONDS = 60;

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/**
 * Pure: takes the environment as an argument rather than reading
 * `process.env`, so every case is testable and a bad value is reported
 * before anything starts listening.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Result<ApiConfig, readonly string[]> {
  const issues: string[] = [];

  const host = env['XHIS_API_HOST'] ?? '127.0.0.1';
  if (host.length === 0) issues.push("'XHIS_API_HOST' must not be empty");

  const rawPort = env['XHIS_API_PORT'] ?? '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
    issues.push(`'XHIS_API_PORT' must be an integer from 1 to 65535, got '${rawPort}'`);
  }

  const rawLevel = env['XHIS_API_LOG_LEVEL'] ?? 'info';
  const logLevel = LOG_LEVELS.find((level) => level === rawLevel);
  if (logLevel === undefined) {
    issues.push(`'XHIS_API_LOG_LEVEL' must be one of ${LOG_LEVELS.join(', ')}, got '${rawLevel}'`);
  }

  const authSecret = env['XHIS_API_AUTH_SECRET'] ?? '';
  if (authSecret.length < MIN_SECRET_LENGTH) {
    issues.push(`'XHIS_API_AUTH_SECRET' is required and must be at least ${MIN_SECRET_LENGTH} characters`);
  }

  const devIdentities = parseDevIdentities(env['XHIS_API_DEV_IDENTITIES'], issues);
  const ldap = parseLdap(env, issues);
  if (ldap !== undefined && devIdentities.length > 0) {
    issues.push("'XHIS_API_DEV_IDENTITIES' cannot be combined with LDAP ('XHIS_LDAP_URL'): there must be exactly one source of roles");
  }

  const postgresUrl = env['XHIS_POSTGRES_URL'];
  // Durable data is never governed by development identities: they are
  // names and roles typed into an environment variable, with nothing
  // behind them. There is deliberately no switch to allow it.
  if (postgresUrl !== undefined && postgresUrl !== '' && ldap === undefined) {
    issues.push(
      devIdentities.length > 0
        ? "'XHIS_API_DEV_IDENTITIES' cannot be used with 'XHIS_POSTGRES_URL': durable data needs roles from the directory ('XHIS_LDAP_URL' and the rest of the LDAP block)"
        : "'XHIS_POSTGRES_URL' requires roles from the directory ('XHIS_LDAP_URL' and the rest of the LDAP block): durable data must not run on development identities",
    );
  }
  const tenantId = env['XHIS_API_TENANT_ID'];
  let postgres: ApiConfig['postgres'];
  if (postgresUrl !== undefined && postgresUrl !== '') {
    if (tenantId === undefined || tenantId.length === 0 || tenantId.length > 128) {
      issues.push("'XHIS_API_TENANT_ID' (1-128 characters) is required when 'XHIS_POSTGRES_URL' is set");
    } else {
      postgres = { connectionString: postgresUrl, tenantId };
    }
  }

  const policyFile = env['XHIS_API_APPROVAL_POLICY_FILE'];
  const approvalPolicyFile = policyFile !== undefined && policyFile !== '' ? policyFile : undefined;
  if (postgres !== undefined && approvalPolicyFile === undefined) {
    issues.push(
      "'XHIS_API_APPROVAL_POLICY_FILE' is required when 'XHIS_POSTGRES_URL' is set: durable data must not be governed by the built-in example policy",
    );
  }

  const relayIntervalSeconds = boundedInteger(env, 'XHIS_API_RELAY_INTERVAL_SECONDS', DEFAULT_RELAY_INTERVAL_SECONDS, 0, 3600, issues);

  // A relay is judged stale when it has had no good pass for this long. Left
  // to itself it is 6 intervals (never less than a minute); an explicit value
  // must leave room for at least two, or one slow pass would flap readiness.
  const defaultStaleSeconds = Math.max(MIN_RELAY_STALE_SECONDS, 6 * relayIntervalSeconds);
  const relayStaleSeconds = boundedInteger(env, 'XHIS_API_RELAY_STALE_SECONDS', defaultStaleSeconds, 0, 86_400, issues);
  if (relayIntervalSeconds > 0 && relayStaleSeconds > 0 && relayStaleSeconds < 2 * relayIntervalSeconds) {
    issues.push(
      `'XHIS_API_RELAY_STALE_SECONDS' (${relayStaleSeconds}) must be at least twice 'XHIS_API_RELAY_INTERVAL_SECONDS' (${relayIntervalSeconds}), or 0 to report lag without ever failing readiness`,
    );
  }

  const readRoles = parseReadRoles(env['XHIS_API_READ_ROLES'], issues);

  const rawRate = env['XHIS_API_READ_RATE_LIMIT'] ?? String(DEFAULT_READ_REQUESTS_PER_MINUTE);
  const readRequestsPerMinute = Number(rawRate);
  if (!/^\d+$/.test(rawRate) || readRequestsPerMinute < 1 || readRequestsPerMinute > 100_000) {
    issues.push(`'XHIS_API_READ_RATE_LIMIT' must be an integer from 1 to 100000 (reads per actor per minute), got '${rawRate}'`);
  }

  if (issues.length > 0 || logLevel === undefined) {
    return err(issues);
  }
  return ok({
    host,
    port,
    logLevel,
    authSecret,
    devIdentities,
    relayIntervalSeconds,
    relayStaleSeconds,
    ...(ldap && { ldap }),
    ...(postgres && { postgres }),
    ...(approvalPolicyFile !== undefined && { approvalPolicyFile }),
    ...(readRoles !== undefined && { readRoles }),
    readRequestsPerMinute,
  });
}

/** `physician,charge-nurse`. Strict: an empty entry or a duplicate is a
 * typo, and a typo in an access list must stop the process, not quietly
 * widen or narrow who can read patient data. An explicitly empty value is
 * refused too -- "nobody may read" is never what a deployment means. */
function parseReadRoles(raw: string | undefined, issues: string[]): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  const roles = raw.split(',').map((role) => role.trim());
  if (roles.some((role) => role === '')) {
    issues.push("'XHIS_API_READ_ROLES' must be a comma-separated list of non-empty role names");
    return undefined;
  }
  if (new Set(roles).size !== roles.length) {
    issues.push("'XHIS_API_READ_ROLES' lists a role more than once");
    return undefined;
  }
  return roles;
}

function parseDevIdentities(raw: string | undefined, issues: string[]): readonly Identity[] {
  if (raw === undefined || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    issues.push("'XHIS_API_DEV_IDENTITIES' must be valid JSON");
    return [];
  }
  const valid =
    Array.isArray(parsed) &&
    parsed.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Identity).id === 'string' &&
        (item as Identity).id.length > 0 &&
        typeof (item as Identity).displayName === 'string' &&
        Array.isArray((item as Identity).roles) &&
        (item as Identity).roles.every((role) => typeof role === 'string'),
    );
  if (!valid) {
    issues.push("'XHIS_API_DEV_IDENTITIES' must be a JSON array of { id, displayName, roles: string[] }");
    return [];
  }
  return parsed as Identity[];
}

const LDAP_PREFIX = 'XHIS_LDAP_';

function optionalString(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const value = env[name];
  return value !== undefined && value !== '' ? value : undefined;
}

function boundedInteger(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  min: number,
  max: number,
  issues: string[],
): number {
  const raw = optionalString(env, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) {
    issues.push(`'${name}' must be an integer from ${min} to ${max}`);
    return fallback;
  }
  return value;
}

/**
 * Reads the `XHIS_LDAP_*` block. Partial configuration is an error, never a
 * quiet fall-back to dev identities: if any `XHIS_LDAP_*` variable is set,
 * the whole block must be valid. (A misspelt `XHIS_LDAP_URL` would
 * otherwise start a service whose roles come from somewhere nobody meant.)
 * Nothing here echoes a value: the URL may embed credentials and the bind
 * password is a secret, so issues name the variable only.
 */
function parseLdap(env: Readonly<Record<string, string | undefined>>, issues: string[]): LdapConfig | undefined {
  const anySet = Object.keys(env).some((key) => key.startsWith(LDAP_PREFIX) && optionalString(env, key) !== undefined);
  if (!anySet) return undefined;

  const before = issues.length;
  const required = {
    url: 'XHIS_LDAP_URL',
    bindDn: 'XHIS_LDAP_BIND_DN',
    bindPassword: 'XHIS_LDAP_BIND_PASSWORD',
    baseDn: 'XHIS_LDAP_BASE_DN',
    groupRoleMapFile: 'XHIS_LDAP_GROUP_ROLE_MAP_FILE',
  } as const;
  const values: Record<keyof typeof required, string> = { url: '', bindDn: '', bindPassword: '', baseDn: '', groupRoleMapFile: '' };
  for (const [field, name] of Object.entries(required) as [keyof typeof required, string][]) {
    const value = optionalString(env, name);
    if (value === undefined) {
      issues.push(`'${name}' is required when any XHIS_LDAP_* variable is set`);
    } else {
      values[field] = value;
    }
  }

  const allowInsecure = env['XHIS_LDAP_ALLOW_INSECURE'] === 'true';
  if (values.url !== '') {
    let protocol: string | undefined;
    try {
      protocol = new URL(values.url).protocol;
    } catch {
      protocol = undefined;
    }
    if (protocol !== 'ldaps:' && protocol !== 'ldap:') {
      issues.push("'XHIS_LDAP_URL' must be an ldaps:// URL");
    } else if (protocol === 'ldap:' && !allowInsecure) {
      issues.push(
        "'XHIS_LDAP_URL' must be an ldaps:// URL: plain ldap:// sends the bind password unencrypted (set XHIS_LDAP_ALLOW_INSECURE=true only for a local test directory)",
      );
    }
  }

  const refreshIntervalSeconds = boundedInteger(env, 'XHIS_LDAP_REFRESH_SECONDS', DEFAULT_LDAP_REFRESH_SECONDS, 10, 3600, issues);
  const maxCacheAgeSeconds = boundedInteger(env, 'XHIS_LDAP_MAX_CACHE_AGE_SECONDS', DEFAULT_LDAP_MAX_CACHE_AGE_SECONDS, 20, 86_400, issues);
  if (maxCacheAgeSeconds < refreshIntervalSeconds * 2) {
    // With less, one failed refresh is enough to turn everyone away.
    issues.push("'XHIS_LDAP_MAX_CACHE_AGE_SECONDS' must be at least twice 'XHIS_LDAP_REFRESH_SECONDS', so a single failed refresh does not lock everyone out");
  }

  if (issues.length > before) return undefined;

  const userFilter = optionalString(env, 'XHIS_LDAP_USER_FILTER');
  const idAttribute = optionalString(env, 'XHIS_LDAP_ID_ATTRIBUTE');
  const displayNameAttribute = optionalString(env, 'XHIS_LDAP_DISPLAY_NAME_ATTRIBUTE');
  const groupAttribute = optionalString(env, 'XHIS_LDAP_GROUP_ATTRIBUTE');
  return {
    ...values,
    ...(userFilter !== undefined && { userFilter }),
    ...(idAttribute !== undefined && { idAttribute }),
    ...(displayNameAttribute !== undefined && { displayNameAttribute }),
    ...(groupAttribute !== undefined && { groupAttribute }),
    refreshIntervalSeconds,
    maxCacheAgeSeconds,
    allowInsecure,
  };
}
