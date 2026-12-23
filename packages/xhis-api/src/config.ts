import { err, ok, type Result } from '@xhis/core';

export interface ApiConfig {
  /** Loopback by default: exposing the API on a network interface is an
   * explicit deployment decision, never an accident of defaults. */
  readonly host: string;
  readonly port: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
}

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

  if (issues.length > 0 || logLevel === undefined) {
    return err(issues);
  }
  return ok({ host, port, logLevel });
}
