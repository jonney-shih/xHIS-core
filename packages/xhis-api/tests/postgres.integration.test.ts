import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type { OutpatientContext } from '@xhis/core/clinical';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LoadedApprovalPolicy } from '../src/approvalPolicy.js';
import { buildApp } from '../src/app.js';
import { createPostgresServices } from '../src/postgresServices.js';
import { createDevIdentitySource, type ApiServices } from '../src/services.js';
import { PHARMACIST, PHYSICIAN, SECRET, NOW, bearer } from './support.js';

/**
 * The write path of the API against a REAL Postgres, which nothing else
 * covers: `postgres-shell`'s own integration suite proves the shell, and
 * the rest of this package runs on the in-memory shell. What only this
 * file can show is that `createPostgresServices` + the order route + the
 * shell, wired together, keep the promises the API makes -- durable,
 * audited under the policy version, tenant-isolated, idempotent on retry,
 * and never losing an order another request placed at the same time.
 *
 * Gated on `XHIS_POSTGRES_TEST_URL`, the same variable and the same
 * non-superuser role CI already provides for `postgres-shell`
 * (a superuser would bypass row-level security and prove nothing about
 * tenant isolation). Every test uses its own tenant id and removes what
 * it wrote.
 *
 * `pg` is a devDependency of this package for this file alone: the audit
 * table has no read API, so the assertions go to it directly. Production
 * code under `src/` still may not import a database driver (the
 * architecture guard says so, and checks `package.json` too).
 */
const connectionString = process.env['XHIS_POSTGRES_TEST_URL'];

const POLICY: LoadedApprovalPolicy = {
  policy: { auto: ['physician'], 'review-required': ['physician'], 'approval-required': ['physician'] },
  version: 'it-policy-7',
  approvedBy: 'integration test, not a clinical approval',
  approvedAt: '2026-12-31T00:00:00.000Z',
};

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {},
} as unknown as OutpatientContext;

const lab = (orderId: string, testCode = 'CBC') => ({ orderId, detail: { orderType: 'lab', testCode } });

describe.skipIf(!connectionString)('xhis-api over a real Postgres', () => {
  let pool: Pool;
  const tenants: string[] = [];
  const open: Array<() => Promise<void>> = [];

  beforeAll(() => {
    pool = new Pool({ connectionString });
  });

  afterEach(async () => {
    for (const close of open.splice(0).reverse()) await close();
  });

  afterAll(async () => {
    for (const tenantId of tenants) {
      await inTenant(tenantId, async (client) => {
        await client.query('DELETE FROM xhis_shell_commits WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM xhis_shell_audit WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM xhis_relay_cursors WHERE tenant_id = $1', [tenantId]);
      });
      // The lab's own stream is stored under a derived tenant key.
      const labKey = `${tenantId}#lab`;
      await inTenant(labKey, async (client) => {
        await client.query('DELETE FROM xhis_shell_commits WHERE tenant_id = $1', [labKey]);
        await client.query('DELETE FROM xhis_shell_audit WHERE tenant_id = $1', [labKey]);
      });
    }
    await pool.end();
  });

  /** Row-level security binds this role: every query must say whose rows it means. */
  async function inTenant<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const versionsOf = (tenantId: string) =>
    inTenant(tenantId, async (c) =>
      (await c.query<{ version: string }>('SELECT version FROM xhis_shell_commits ORDER BY version')).rows.map((r) => Number(r.version)),
    );

  const auditsOf = (tenantId: string) =>
    inTenant(tenantId, async (c) =>
      (await c.query<{ record: Record<string, unknown> }>('SELECT record FROM xhis_shell_audit ORDER BY seq')).rows.map((r) => r.record),
    );

  const readAuditsOf = (tenantId: string) =>
    inTenant(tenantId, async (c) =>
      (await c.query('SELECT actor_id, outcome, resource, encounter_id, patient_ids FROM xhis_read_audit ORDER BY seq')).rows,
    );

  /** One API instance over the database: its own pool and shell, like one server process. */
  async function boot(tenantId: string, seed = false, policy: LoadedApprovalPolicy = POLICY) {
    if (!tenants.includes(tenantId)) tenants.push(tenantId);
    const services: ApiServices = await createPostgresServices({
      connectionString: connectionString as string,
      tenantId,
      identity: createDevIdentitySource([PHYSICIAN, PHARMACIST]),
      approvalPolicy: policy,
    });
    const app = buildApp({ services, auth: { secret: SECRET }, clock: () => new Date(NOW * 1000) });
    // Idempotent: a test may close an instance itself (to simulate a restart)
    // and afterEach closes whatever is left.
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      await app.close();
      await services.close();
    };
    open.push(close);
    if (seed) {
      const shell = services.openShell();
      await shell.readLatest();
      await shell.commit(context, []);
    }
    return { app, services, close };
  }

  const newTenant = () => `api-it-${randomUUID()}`;
  const post = (app: Awaited<ReturnType<typeof boot>>['app'], payload: unknown, actor = PHYSICIAN.id) =>
    app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: bearer(actor), payload: payload as object });

  it('is ready against a real database', async () => {
    const { app } = await boot(newTenant());
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
  });

  it('an order survives a restart: a brand-new instance on the same tenant reads it back over HTTP', async () => {
    const tenantId = newTenant();
    const first = await boot(tenantId, true);
    const placed = await post(first.app, lab('ord-1'));
    expect(placed.statusCode).toBe(201);
    await first.close();

    const second = await boot(tenantId);
    const detail = await second.app.inject({ method: 'GET', url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().orders).toEqual([
      expect.objectContaining({ orderId: 'ord-1', encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' } }),
    ]);
    expect(await versionsOf(tenantId)).toEqual([1, 2]);
  });

  it('audits every attempt under the policy version: who acted, as which role, and a refusal commits nothing', async () => {
    const tenantId = newTenant();
    const { app } = await boot(tenantId, true);

    expect((await post(app, lab('ord-1'))).statusCode).toBe(201);
    expect((await post(app, lab('ord-2'), PHARMACIST.id)).statusCode).toBe(403);

    const audits = await auditsOf(tenantId);
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({
      outcome: 'committed',
      actor: { approverId: 'dr-lin', approverRole: 'physician' },
      policyVersion: 'it-policy-7',
    });
    expect(audits[1]).toMatchObject({ outcome: 'unauthorized', policyVersion: 'it-policy-7' });
    // Seed commit + the one order. The refused attempt wrote an audit row and no commit.
    expect(await versionsOf(tenantId)).toEqual([1, 2]);
  });

  it('an order and its audit record are stored together: when the audit cannot be stored, the order is not placed either', async () => {
    const tenantId = newTenant();
    // The policy version goes into the audit record and NOT into the order, so
    // a NUL in it (which jsonb refuses) fails the audit insert alone -- after
    // the order's own insert in the same transaction already succeeded.
    const unstorable = { ...POLICY, version: 'it-policy-\u0000' };
    const broken = await boot(tenantId, true, unstorable);

    const failed = await post(broken.app, lab('ord-1'));
    expect(failed.statusCode).toBe(500);

    // Not half-written: no order committed, no audit row, version untouched.
    expect(await versionsOf(tenantId)).toEqual([1]);
    expect(await auditsOf(tenantId)).toEqual([]);
    const detail = await broken.app.inject({ method: 'GET', url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
    expect(detail.json().orders).toEqual([]);

    // The same order, retried against a healthy instance, is simply placed once.
    const healthy = await boot(tenantId);
    expect((await post(healthy.app, lab('ord-1'))).statusCode).toBe(201);
    expect(await versionsOf(tenantId)).toEqual([1, 2]);
    expect(await auditsOf(tenantId)).toHaveLength(1);
  });

  it('a retry with the same order id after a lost response places nothing twice', async () => {
    const tenantId = newTenant();
    const { app } = await boot(tenantId, true);

    expect((await post(app, lab('ord-1'))).statusCode).toBe(201);
    const retry = await post(app, lab('ord-1'));
    expect(retry.statusCode).toBe(200);
    expect(retry.json().outcome).toBe('already-placed');
    expect(await versionsOf(tenantId)).toEqual([1, 2]);

    // The same id with different content is a different request: refused, not merged.
    const reused = await post(app, lab('ord-1', 'K'));
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toEqual({ error: { code: 'order_id_reused' } });
    expect(await versionsOf(tenantId)).toEqual([1, 2]);
  });

  it('tenants are isolated end to end: one tenant\'s order and encounter are invisible to another', async () => {
    const a = await boot(newTenant(), true);
    const b = await boot(newTenant());
    expect((await post(a.app, lab('ord-1'))).statusCode).toBe(201);

    const list = await b.app.inject({ method: 'GET', url: '/encounters', headers: bearer(PHYSICIAN.id) });
    expect(list.json()).toMatchObject({ total: 0, items: [] });
    const detail = await b.app.inject({ method: 'GET', url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
    expect(detail.statusCode).toBe(404);
  });

  /**
   * The promise that matters most under load: a request that was told
   * "placed" (201) is in the stored state, and a request that lost a race
   * was told to retry (409) and left no trace -- no commit, no audit row.
   * So, whatever the interleaving, commits == 1 seed + the 201s, versions
   * are contiguous, audits == the 201s, and every 201 order is readable.
   */
  async function expectNothingLost(tenantId: string, app: Awaited<ReturnType<typeof boot>>['app'], results: { orderId: string; status: number }[]) {
    const placed = results.filter((r) => r.status === 201).map((r) => r.orderId);
    const refused = results.filter((r) => r.status !== 201);

    // The only acceptable alternative to "placed" is "lost a race, retry".
    expect(refused.filter((r) => r.status !== 409)).toEqual([]);

    const versions = await versionsOf(tenantId);
    expect(versions).toEqual(Array.from({ length: placed.length + 1 }, (_, i) => i + 1));
    expect(await auditsOf(tenantId)).toHaveLength(placed.length);

    const detail = await app.inject({ method: 'GET', url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
    const stored = (detail.json().orders as { orderId: string }[]).map((o) => o.orderId).sort();
    expect(stored).toEqual([...placed].sort());
  }

  it('concurrent orders against ONE instance: every order answered 201 is stored, none is silently lost', async () => {
    const tenantId = newTenant();
    const { app } = await boot(tenantId, true);
    const ids = Array.from({ length: 16 }, (_, i) => `ord-${i}`);

    const results = await Promise.all(ids.map(async (orderId) => ({ orderId, status: (await post(app, lab(orderId))).statusCode })));
    await expectNothingLost(tenantId, app, results);
  });

  it('concurrent orders across TWO instances (two processes, one tenant): every 201 is stored, none is silently lost', async () => {
    const tenantId = newTenant();
    const a = await boot(tenantId, true);
    const b = await boot(tenantId);
    const ids = Array.from({ length: 16 }, (_, i) => `ord-${i}`);

    const results = await Promise.all(
      ids.map(async (orderId, i) => ({ orderId, status: (await post(i % 2 === 0 ? a.app : b.app, lab(orderId))).statusCode })),
    );
    await expectNothingLost(tenantId, a.app, results);
  });

  it('a read is recorded durably, before the data is returned: who, which resource, which patients', async () => {
    const tenantId = `api-test-${randomUUID()}`;
    const { app } = await boot(tenantId, true);

    const list = await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) });
    expect(list.statusCode).toBe(200);
    const denied = await app.inject({ url: '/encounters/e1', headers: bearer(PHARMACIST.id) });
    expect(denied.statusCode).toBe(403);

    const rows = await readAuditsOf(tenantId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_id: PHYSICIAN.id, outcome: 'allowed', resource: 'encounters' });
    expect((rows[0]!['patient_ids'] as string[]).length).toBeGreaterThan(0);
    expect(rows[1]).toEqual({ actor_id: PHARMACIST.id, outcome: 'denied', resource: 'encounter', encounter_id: 'e1', patient_ids: [] });
  });

  it('a read with no valid token, and a rate-limited one, are recorded too', async () => {
    const tenantId = `api-test-${randomUUID()}`;
    const { services } = await boot(tenantId, true);
    const app = buildApp({
      services,
      auth: { secret: SECRET },
      clock: () => new Date(NOW * 1000),
      read: { requestsPerMinute: 1 },
    });
    open.push(() => app.close());

    expect((await app.inject({ url: '/encounters' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(200);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(429);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(429);

    const rows = await readAuditsOf(tenantId);
    expect(rows.map((r) => [r['actor_id'], r['outcome']])).toEqual([
      ['', 'unauthenticated'],
      [PHYSICIAN.id, 'allowed'],
      [PHYSICIAN.id, 'rate_limited'], // one row for the window, not one per refused call
    ]);
  });

  describe('order status after placing (the department relays)', () => {
    // Each department has its own stream, its own cursor and its own relay.
    const DEPARTMENTS = [
      { name: 'lab', relay: 'relayToLab', read: 'readLab', key: 'orders', cursor: 'outpatient-to-lab', detail: { orderType: 'lab', testCode: 'CBC' } },
      { name: 'imaging', relay: 'relayToImaging', read: 'readImaging', key: 'studies', cursor: 'outpatient-to-imaging', detail: { orderType: 'imaging', modality: 'CT' } },
      {
        name: 'pharmacy',
        relay: 'relayToPharmacy',
        read: 'readPharmacy',
        key: 'prescriptions',
        cursor: 'outpatient-to-pharmacy',
        detail: { orderType: 'pharmacy', medicationCode: 'AMOX500' },
      },
    ] as const;
    type Department = (typeof DEPARTMENTS)[number];
    const order = (d: Department, orderId: string) => ({ orderId, detail: d.detail });

    const statusOf = async (app: Awaited<ReturnType<typeof boot>>['app'], orderId: string) => {
      const detail = await app.inject({ method: 'GET', url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
      expect(detail.statusCode).toBe(200);
      return (detail.json().orders as { orderId: string; fulfilment: unknown }[]).find((o) => o.orderId === orderId)?.fulfilment;
    };
    /** What a department's own stored stream holds, straight from the database. */
    const storedBy = (tenantId: string, d: Department) =>
      inTenant(`${tenantId}#${d.name}`, async (c) =>
        Object.keys(
          (await c.query<{ context: Record<string, Record<string, unknown>> }>('SELECT context FROM xhis_shell_commits ORDER BY version DESC LIMIT 1')).rows[0]?.context[d.key] ?? {},
        ).sort(),
      );
    const versionsOfStream = (tenantId: string, d: Department) =>
      inTenant(`${tenantId}#${d.name}`, async (c) => (await c.query('SELECT version FROM xhis_shell_commits')).rowCount);
    /** Run passes until nothing more happens, tolerating a lost race with the other instance. */
    async function drain(instances: ApiServices[], d: Department): Promise<void> {
      for (let round = 0; round < 10; round += 1) {
        const results = await Promise.allSettled(instances.map((s) => s[d.relay]()));
        const quiet = results.every((r) => r.status === 'fulfilled' && r.value.entries === 0);
        for (const r of results) {
          if (r.status === 'rejected' && !instances[0]!.isCommitConflict(r.reason)) throw r.reason;
        }
        if (quiet) return;
      }
      throw new Error('the relay did not settle');
    }

    describe.each(DEPARTMENTS)('$name', (d) => {
      it('an order is awaiting, then received once relayed, and both survive a restart', async () => {
        const tenantId = newTenant();
        const first = await boot(tenantId, true);
        expect((await post(first.app, order(d, 'ord-1'))).statusCode).toBe(201);
        expect(await statusOf(first.app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'awaiting' });

        expect(await first.services[d.relay]()).toMatchObject({ ordered: 1, failures: [] });
        expect(await statusOf(first.app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'received' });
        await first.close();

        // A brand-new instance: the department's state and the cursor were stored, not remembered.
        const second = await boot(tenantId);
        expect(await statusOf(second.app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'received' });
        expect(await second.services[d.relay]()).toMatchObject({ entries: 0, ordered: 0 });
        expect(await storedBy(tenantId, d)).toEqual(['ord-1']);
      });

      it('two instances relaying at once deliver every order exactly once', async () => {
        const tenantId = newTenant();
        const a = await boot(tenantId, true);
        const b = await boot(tenantId);
        const ids = Array.from({ length: 10 }, (_, i) => `ord-${i}`);
        for (const orderId of ids) expect((await post(a.app, order(d, orderId))).statusCode).toBe(201);

        await drain([a.services, b.services], d);

        expect(await storedBy(tenantId, d)).toEqual([...ids].sort());
        for (const orderId of ids) {
          expect(await statusOf(a.app, orderId)).toEqual({ tracked: true, department: d.name, stage: 'received' });
          expect(await statusOf(b.app, orderId)).toEqual({ tracked: true, department: d.name, stage: 'received' });
        }
      });

      it('a crash between the department commit and the cursor advance redelivers harmlessly', async () => {
        const tenantId = newTenant();
        const { app, services } = await boot(tenantId, true);
        await post(app, order(d, 'ord-1'));
        await services[d.relay]();
        const versionsBefore = await versionsOfStream(tenantId, d);

        // As if the process died after committing to the department and before moving the cursor.
        await inTenant(tenantId, (c) => c.query('UPDATE xhis_relay_cursors SET processed_through = 0 WHERE name = $1', [d.cursor]));
        const replay = await services[d.relay]();

        expect(replay).toMatchObject({ ordered: 0, failures: [] });
        expect(replay.entries).toBeGreaterThan(0);
        expect(await versionsOfStream(tenantId, d)).toBe(versionsBefore);
        expect(await statusOf(app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'received' });
      });

      it("one tenant's delivered order never makes another tenant's order look received", async () => {
        const a = await boot(newTenant(), true);
        const b = await boot(newTenant(), true);
        await post(a.app, order(d, 'ord-1'));
        await post(b.app, order(d, 'ord-1'));
        await a.services[d.relay]();

        expect(await statusOf(a.app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'received' });
        expect(await statusOf(b.app, 'ord-1')).toEqual({ tracked: true, department: d.name, stage: 'awaiting' });
      });

      it('when its stream cannot be read the encounter is still served, and only this department\'s order is unknown', async () => {
        const { app, services } = await boot(newTenant(), true);
        for (const other of DEPARTMENTS) await post(app, order(other, `ord-${other.name}`));
        for (const other of DEPARTMENTS) await services[other.relay]();
        const broken: ApiServices = { ...services, [d.read]: () => Promise.reject(new Error('store down')) };
        const brokenApp = buildApp({ services: broken, auth: { secret: SECRET }, clock: () => new Date(NOW * 1000) });
        open.push(() => brokenApp.close());

        for (const other of DEPARTMENTS) {
          expect(await statusOf(brokenApp, `ord-${other.name}`)).toEqual({
            tracked: true,
            department: other.name,
            stage: other === d ? 'unknown' : 'received',
          });
        }
      });
    });

    it('each order reaches only its own department, in the database as well as on screen', async () => {
      const tenantId = newTenant();
      const { app, services } = await boot(tenantId, true);
      for (const d of DEPARTMENTS) expect((await post(app, order(d, `ord-${d.name}`))).statusCode).toBe(201);

      // Each relay only knows its own orders: running one delivers one.
      for (const d of DEPARTMENTS) expect(await services[d.relay]()).toMatchObject({ ordered: 1, failures: [] });

      for (const d of DEPARTMENTS) expect(await storedBy(tenantId, d)).toEqual([`ord-${d.name}`]);
    });
  });
});
