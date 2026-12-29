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
   * deployments resolve roles through `@xhis/ldap-identity` instead. */
  readonly devIdentities: readonly Identity[];
  /** Absent: an in-memory shell (nothing survives a restart). Present: a
   * real Postgres shell. Never logged -- it may carry a password. */
  readonly postgres?: { readonly connectionString: string; readonly tenantId: string };
  /** Path of the institution-approved approval policy (JSON,
   * `docs/APPROVAL_POLICY.md`). Required whenever `postgres` is set. */
  readonly approvalPolicyFile?: string;
}

const MIN_SECRET_LENGTH = 32;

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

  const postgresUrl = env['XHIS_POSTGRES_URL'];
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

  if (issues.length > 0 || logLevel === undefined) {
    return err(issues);
  }
  return ok({
    host,
    port,
    logLevel,
    authSecret,
    devIdentities,
    ...(postgres && { postgres }),
    ...(approvalPolicyFile !== undefined && { approvalPolicyFile }),
  });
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
