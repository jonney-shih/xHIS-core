import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createPostgresShellHandle } from '../src/connection.js';
import { createPostgresRelayCursor, readEffectsAfter } from '../src/relay.js';

/** A pool that fails the test if anything reaches it: every check below
 * must be rejected before a query is sent. */
const untouchedPool = {
  connect: () => Promise.reject(new Error('the pool must not be used')),
} as unknown as Pool;

describe('relay argument checks', () => {
  it.each([-1, 1.5, Number.NaN])('readEffectsAfter rejects fromIndex %s before querying', async (fromIndex) => {
    await expect(readEffectsAfter(untouchedPool, 'tenant-a', fromIndex)).rejects.toThrow(RangeError);
  });

  it.each([0, -3, 2.5])('readEffectsAfter rejects limit %s before querying', async (limit) => {
    await expect(readEffectsAfter(untouchedPool, 'tenant-a', 0, limit)).rejects.toThrow(RangeError);
  });

  it('a relay cursor needs a name', () => {
    expect(() => createPostgresRelayCursor(untouchedPool, 'tenant-a', '')).toThrow(RangeError);
  });

  it.each([-1, 0.5, Number.NaN])('a relay cursor refuses to advance to %s before querying', async (position) => {
    await expect(createPostgresRelayCursor(untouchedPool, 'tenant-a', 'r').advance(position)).rejects.toThrow(RangeError);
  });
});

describe('createPostgresShellHandle stream and tenant names', () => {
  const connectionString = 'postgresql://nobody:nobody@127.0.0.1:1/none';

  it("refuses a tenant id containing '#', which could name another tenant's stream", () => {
    expect(() => createPostgresShellHandle({ connectionString, tenantId: 'a#lab' })).toThrow(RangeError);
  });

  it.each(['', 'Lab', '1lab', 'la b', 'lab#x', 'lab_x'])('refuses the stream name %j', async (stream) => {
    const handle = createPostgresShellHandle({ connectionString, tenantId: 'a' });
    try {
      expect(() => handle.createStreamShell(stream)).toThrow(RangeError);
    } finally {
      await handle.close();
    }
  });

  it('accepts a lower-case hyphenated stream name', async () => {
    const handle = createPostgresShellHandle({ connectionString, tenantId: 'a' });
    try {
      expect(() => handle.createStreamShell('lab')).not.toThrow();
      expect(() => handle.createStreamShell('lab-results')).not.toThrow();
    } finally {
      await handle.close();
    }
  });
});
