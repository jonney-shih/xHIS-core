import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('defaults to loopback, port 3000, info logging', () => {
    expect(loadConfig({})).toEqual({ ok: true, value: { host: '127.0.0.1', port: 3000, logLevel: 'info' } });
  });

  it('reads host, port and log level from the environment', () => {
    expect(loadConfig({ XHIS_API_HOST: '0.0.0.0', XHIS_API_PORT: '8080', XHIS_API_LOG_LEVEL: 'warn' })).toEqual({
      ok: true,
      value: { host: '0.0.0.0', port: 8080, logLevel: 'warn' },
    });
  });

  it.each(['0', '65536', '-1', '80.5', 'abc', '', ' 80'])('rejects port %j', (port) => {
    const result = loadConfig({ XHIS_API_PORT: port });
    expect(result.ok).toBe(false);
  });

  it('rejects an unknown log level and an empty host, reporting every problem at once', () => {
    const result = loadConfig({ XHIS_API_HOST: '', XHIS_API_LOG_LEVEL: 'loud', XHIS_API_PORT: 'x' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.error).toHaveLength(3);
  });
});
