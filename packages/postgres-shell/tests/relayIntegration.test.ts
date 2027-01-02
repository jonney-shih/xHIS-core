import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPostgresShellHandle } from '../src/connection.js';

/**
 * The relay storage against a real Postgres: the effect reader, the
 * durable cursor and the derived stream shells. Same gate as
 * `postgresShellIntegration.test.ts`: set `XHIS_POSTGRES_TEST_URL` to a
 * disposable database, connecting as a role that is NOT a superuser (a
 * superuser bypasses row-level security, which several of these prove).
 */
const connectionString = process.env.XHIS_POSTGRES_TEST_URL;

type Fx = { kind: 'Fx'; n: number };
type Ctx = { n: number };

function handleFor(tenantId: string) {
  return createPostgresShellHandle({ connectionString: connectionString!, tenantId });
}

describe.skipIf(!connectionString)('relay storage against a real Postgres instance', () => {
  it('reads effects after a position, oldest first, and bounds a pass with a limit', async () => {
    const tenantId = `relay-${randomUUID()}`;
    const handle = handleFor(tenantId);
    try {
      await handle.ensureSchema();
      const shell = handle.createShell<Ctx, { kind: 'Noop' }, Fx>();
      expect(await handle.readEffectsAfter<Fx>(0)).toEqual([]);

      await shell.readLatest();
      for (let n = 1; n <= 5; n += 1) {
        await shell.commit({ n }, [{ kind: 'Fx', n }]);
      }

      const all = await handle.readEffectsAfter<Fx>(0);
      expect(all.map((c) => c.effects[0]!.n)).toEqual([1, 2, 3, 4, 5]);
      expect((await handle.readEffectsAfter<Fx>(3)).map((c) => c.effects[0]!.n)).toEqual([4, 5]);
      expect(await handle.readEffectsAfter<Fx>(5)).toEqual([]);
      expect((await handle.readEffectsAfter<Fx>(1, 2)).map((c) => c.effects[0]!.n)).toEqual([2, 3]);
      // The context snapshot is not part of what is read.
      expect(Object.keys(all[0]!)).toEqual(['effects']);
    } finally {
      await handle.close();
    }
  });

  it("never reads another tenant's commits", async () => {
    const a = handleFor(`relay-a-${randomUUID()}`);
    const b = handleFor(`relay-b-${randomUUID()}`);
    try {
      await a.ensureSchema();
      const shellA = a.createShell<Ctx, { kind: 'Noop' }, Fx>();
      await shellA.readLatest();
      await shellA.commit({ n: 1 }, [{ kind: 'Fx', n: 1 }]);

      expect(await a.readEffectsAfter<Fx>(0)).toHaveLength(1);
      expect(await b.readEffectsAfter<Fx>(0)).toEqual([]);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('a relay cursor starts at 0, persists, never moves backwards, and is per name', async () => {
    const tenantId = `relay-${randomUUID()}`;
    const handle = handleFor(tenantId);
    try {
      await handle.ensureSchema();
      const cursor = handle.relayCursor('to-lab');
      expect(await cursor.read()).toBe(0);

      await cursor.advance(3);
      expect(await cursor.read()).toBe(3);
      await cursor.advance(2);
      expect(await cursor.read()).toBe(3);
      await cursor.advance(7);
      expect(await handle.relayCursor('to-lab').read()).toBe(7);

      expect(await handle.relayCursor('to-imaging').read()).toBe(0);
    } finally {
      await handle.close();
    }
  });

  it("two handles advancing one cursor out of order leave the furthest position", async () => {
    const tenantId = `relay-${randomUUID()}`;
    const one = handleFor(tenantId);
    const two = handleFor(tenantId);
    try {
      await one.ensureSchema();
      await Promise.all([two.relayCursor('r').advance(9), one.relayCursor('r').advance(4)]);
      expect(await one.relayCursor('r').read()).toBe(9);
    } finally {
      await one.close();
      await two.close();
    }
  });

  it("a tenant cannot read or move another tenant's cursor", async () => {
    const a = handleFor(`relay-a-${randomUUID()}`);
    const b = handleFor(`relay-b-${randomUUID()}`);
    try {
      await a.ensureSchema();
      await a.relayCursor('to-lab').advance(5);
      expect(await b.relayCursor('to-lab').read()).toBe(0);
      await b.relayCursor('to-lab').advance(2);
      expect(await a.relayCursor('to-lab').read()).toBe(5);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('a stream shell has its own versions and is invisible to the main stream and to other tenants', async () => {
    const tenantId = `relay-${randomUUID()}`;
    const handle = handleFor(tenantId);
    const other = handleFor(`relay-other-${randomUUID()}`);
    try {
      await handle.ensureSchema();
      const main = handle.createShell<Ctx, { kind: 'Noop' }, Fx>();
      const lab = handle.createStreamShell<Ctx, { kind: 'Noop' }, Fx>('lab');

      await main.readLatest();
      await lab.readLatest();
      await main.commit({ n: 1 }, [{ kind: 'Fx', n: 1 }]);
      await lab.commit({ n: 100 }, [{ kind: 'Fx', n: 100 }]);
      await lab.commit({ n: 101 }, [{ kind: 'Fx', n: 101 }]);

      expect(await main.readLatest()).toEqual({ n: 1 });
      expect(await handle.createStreamShell<Ctx, { kind: 'Noop' }, Fx>('lab').readLatest()).toEqual({ n: 101 });
      expect(await other.createStreamShell<Ctx, { kind: 'Noop' }, Fx>('lab').readLatest()).toBeUndefined();
      // The main stream's effect reader sees only the main stream.
      expect((await handle.readEffectsAfter<Fx>(0)).map((c) => c.effects[0]!.n)).toEqual([1]);
    } finally {
      await handle.close();
      await other.close();
    }
  });

  it('ensureSchema can run twice (and alongside an existing schema) without error', async () => {
    const handle = handleFor(`relay-${randomUUID()}`);
    try {
      await handle.ensureSchema();
      await handle.ensureSchema();
    } finally {
      await handle.close();
    }
  });
});
