import type { DirectoryClient, DirectoryEntry } from '@xhis/ldap-identity';
import type { OutpatientContext } from '@xhis/core/clinical';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { createManagedLdapIdentity } from '../src/ldapIdentity.js';
import { createInMemoryServices } from '../src/services.js';
import { NOW, SECRET, bearer } from './support.js';

/**
 * The directory-backed identity source, driven through the real HTTP app:
 * a person's roles come from their directory groups, a change in the
 * directory takes effect on the next refresh, and a directory that has
 * gone quiet for too long turns everyone away -- loudly, via /readyz.
 */
const PHYSICIANS = 'cn=physicians,ou=groups,dc=hospital,dc=local';
const VIEWERS = 'cn=viewers,ou=groups,dc=hospital,dc=local';
const REFRESH_MS = 60_000;
const MAX_AGE_MS = 120_000;

const LIN: DirectoryEntry = { id: 'dr-lin', displayName: 'Dr. Lin (directory)', groupDns: [PHYSICIANS] };
const VIEWER: DirectoryEntry = { id: 'viewer-ho', displayName: 'Ho', groupDns: [VIEWERS] };
const UNGROUPED: DirectoryEntry = { id: 'intern-x', displayName: 'Intern X', groupDns: ['cn=unmapped,dc=x'] };

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {},
} as unknown as OutpatientContext;

const labOrder = { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } };

async function setup(initial: readonly DirectoryEntry[]) {
  let entries = initial;
  let down = false;
  const client: DirectoryClient = {
    async fetchAllEntries() {
      if (down) throw new Error('directory unreachable');
      return entries;
    },
  };
  const identity = createManagedLdapIdentity({
    client,
    groupToRole: { [PHYSICIANS]: 'physician', [VIEWERS]: 'viewer' },
    refreshIntervalMs: REFRESH_MS,
    maxCacheAgeMs: MAX_AGE_MS,
    clock: () => new Date(),
    onRefreshError: () => undefined,
  });
  const services = createInMemoryServices([], undefined, { provider: identity.provider, ready: identity.ready });
  await services.openShell().commit(context, []);
  const app = buildApp({ services, auth: { secret: SECRET }, clock: () => new Date() });
  return {
    app,
    services,
    identity,
    start: () => identity.start(),
    setEntries: (next: readonly DirectoryEntry[]) => {
      entries = next;
    },
    setDown: (value: boolean) => {
      down = value;
    },
  };
}

describe('xhis-api with directory-backed identities', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a directory physician can read and place an order, audited under the role their group grants', async () => {
    const t = await setup([LIN]);
    await t.start();

    const whoami = await t.app.inject({ method: 'GET', url: '/whoami', headers: bearer('dr-lin') });
    expect(whoami.json()).toEqual({ actorId: 'dr-lin', displayName: 'Dr. Lin (directory)', roles: ['physician'] });

    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(200);
    const placed = await t.app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: bearer('dr-lin'), payload: labOrder });
    expect(placed.statusCode).toBe(201);
    // The in-memory shell exposes its audit log; the ImperativeShell type does not.
    const audit = (t.services.openShell() as unknown as { auditLog: readonly unknown[] }).auditLog;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: 'committed', actor: { approverId: 'dr-lin', approverRole: 'physician' } });

    t.identity.stop();
    await t.app.close();
  });

  it('403 for a token whose holder is not in the directory, or is there but in no mapped group', async () => {
    const t = await setup([LIN, UNGROUPED]);
    await t.start();

    for (const who of ['stranger', 'intern-x']) {
      expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer(who) })).statusCode, who).toBe(403);
      expect(
        (await t.app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: bearer(who), payload: labOrder })).statusCode,
        who,
      ).toBe(403);
    }
    t.identity.stop();
    await t.app.close();
  });

  it('a mapped role the approval policy does not list may neither read nor order', async () => {
    const t = await setup([VIEWER]);
    await t.start();
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('viewer-ho') })).statusCode).toBe(403);
    const order = await t.app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: bearer('viewer-ho'), payload: labOrder });
    expect(order.statusCode).toBe(403);
    expect(order.json()).toEqual({ error: { code: 'forbidden' } });
    t.identity.stop();
    await t.app.close();
  });

  it('moving a person out of the physicians group takes effect at the next refresh -- not before, and not later', async () => {
    const t = await setup([LIN]);
    await t.start();
    const order = (id: string) =>
      t.app.inject({
        method: 'POST',
        url: '/encounters/e1/orders',
        headers: bearer('dr-lin'),
        payload: { orderId: id, detail: { orderType: 'lab', testCode: 'K' } },
      });

    expect((await order('ord-a')).statusCode).toBe(201);

    t.setEntries([{ ...LIN, groupDns: [VIEWERS] }]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    expect((await order('ord-b')).statusCode).toBe(201); // still the old snapshot

    await vi.advanceTimersByTimeAsync(1);
    expect((await order('ord-c')).statusCode).toBe(403); // refreshed: now only a viewer
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(403); // ...and a viewer may not read either

    t.identity.stop();
    await t.app.close();
  });

  it('a person deleted from the directory is refused everywhere after the next refresh', async () => {
    const t = await setup([LIN]);
    await t.start();
    t.setEntries([]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/whoami', headers: bearer('dr-lin') })).json()).toMatchObject({ roles: [] });
    t.identity.stop();
    await t.app.close();
  });

  it('/readyz is 503 until the first directory load, then 200', async () => {
    const t = await setup([LIN]);
    expect((await t.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    expect((await t.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await t.start();
    expect((await t.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    t.identity.stop();
    await t.app.close();
  });

  it('when the directory stays unreachable past the max age: /readyz 503 with no detail, everyone refused, liveness unaffected; it heals by itself', async () => {
    const t = await setup([LIN]);
    await t.start();
    t.setDown(true);

    await vi.advanceTimersByTimeAsync(MAX_AGE_MS); // snapshot exactly at the limit: still served
    expect((await t.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(200);

    await vi.advanceTimersByTimeAsync(1_000);
    const ready = await t.app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ status: 'unavailable' });
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(403);
    expect(
      (await t.app.inject({ method: 'POST', url: '/encounters/e1/orders', headers: bearer('dr-lin'), payload: labOrder })).statusCode,
    ).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);

    t.setDown(false);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect((await t.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/encounters', headers: bearer('dr-lin') })).statusCode).toBe(200);

    t.identity.stop();
    await t.app.close();
  });
});
