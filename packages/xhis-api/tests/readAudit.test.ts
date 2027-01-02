import { describe, expect, it } from 'vitest';
import type { OutpatientContext } from '@xhis/core/clinical';
import { UNAUTHENTICATED_AUDIT_PER_MINUTE } from '../src/auth/readAccess.js';
import { createInMemoryReadAudit, type ReadAuditSink } from '../src/readAudit.js';
import { NOW_ISO, PHARMACIST, PHYSICIAN, bearer, makeApp } from './support.js';

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
    e2: { encounterId: 'e2', patientId: 'p1', status: 'completed', checkedInAt: '2026-07-20T09:00:00.000Z', completedAt: '2026-07-20T10:00:00.000Z' },
    e3: { encounterId: 'e3', patientId: 'p2', status: 'checked-in', checkedInAt: '2026-07-20T09:30:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {},
} as unknown as OutpatientContext;

async function setup(options: { read?: { requestsPerMinute?: number }; sink?: ReadAuditSink } = {}) {
  const audit = createInMemoryReadAudit();
  const { app } = await makeApp({
    context,
    identities: [PHYSICIAN, PHARMACIST],
    overrides: { readAudit: options.sink ?? audit },
    ...(options.read && { read: options.read }),
  });
  return { app, audit };
}

describe('read audit', () => {
  it('records a list read: who, when, and every distinct patient in the page', async () => {
    const { app, audit } = await setup();
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(200);

    expect(audit.entries).toHaveLength(1);
    const entry = audit.entries[0]!;
    expect(entry).toMatchObject({ actorId: PHYSICIAN.id, outcome: 'allowed', resource: 'encounters', occurredAt: NOW_ISO });
    expect([...entry.patientIds].sort()).toEqual(['p1', 'p2']);
    await app.close();
  });

  it('records a detail read with the encounter and its patient', async () => {
    const { app, audit } = await setup();
    await app.inject({ url: '/encounters/e3', headers: bearer(PHYSICIAN.id) });
    expect(audit.entries).toEqual([
      { occurredAt: NOW_ISO, actorId: PHYSICIAN.id, outcome: 'allowed', resource: 'encounter', encounterId: 'e3', patientIds: ['p2'] },
    ]);
    await app.close();
  });

  it('records a refused read by a known caller, with no patient data', async () => {
    const { app, audit } = await setup();
    expect((await app.inject({ url: '/encounters', headers: bearer(PHARMACIST.id) })).statusCode).toBe(403);
    expect((await app.inject({ url: '/encounters/e1', headers: bearer(PHARMACIST.id) })).statusCode).toBe(403);
    expect(audit.entries).toEqual([
      { occurredAt: NOW_ISO, actorId: PHARMACIST.id, outcome: 'denied', resource: 'encounters', patientIds: [] },
      { occurredAt: NOW_ISO, actorId: PHARMACIST.id, outcome: 'denied', resource: 'encounter', encounterId: 'e1', patientIds: [] },
    ]);
    await app.close();
  });

  it('records a read attempted with no valid token, with no actor (none can be verified)', async () => {
    const { app, audit } = await setup();
    expect((await app.inject({ url: '/encounters' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/encounters/e1', headers: { authorization: 'Bearer garbage' } })).statusCode).toBe(401);
    expect(audit.entries).toEqual([
      { occurredAt: NOW_ISO, actorId: '', outcome: 'unauthenticated', resource: 'encounters', patientIds: [] },
      { occurredAt: NOW_ISO, actorId: '', outcome: 'unauthenticated', resource: 'encounter', encounterId: 'e1', patientIds: [] },
    ]);
    await app.close();
  });

  it('does not audit a failed login to anything that is not a read of patient data', async () => {
    const { app, audit } = await setup();
    expect((await app.inject({ url: '/whoami' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/encounters/e1/orders', payload: {} })).statusCode).toBe(401);
    expect(audit.entries).toEqual([]);
    await app.close();
  });

  it('stores the id a caller chose only within a bound, and never a token', async () => {
    const { app, audit } = await setup();
    // Fastify refuses a very long path parameter before any hook runs (404, nothing to audit);
    // a long-but-accepted one is stored, and is bounded by the route itself.
    await app.inject({ url: `/encounters/${'x'.repeat(5000)}`, headers: { authorization: 'Bearer secret-looking-token' } });
    await app.inject({ url: `/encounters/${'y'.repeat(90)}`, headers: { authorization: 'Bearer secret-looking-token' } });
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]!.encounterId).toBe('y'.repeat(90));
    expect(JSON.stringify(audit.entries)).not.toContain('secret-looking-token');
    await app.close();
  });

  it('caps unauthenticated audit rows per minute, so a flood cannot fill the store -- and every request still gets its 401', async () => {
    const { app, audit } = await setup();
    for (let i = 0; i < UNAUTHENTICATED_AUDIT_PER_MINUTE + 40; i++) {
      expect((await app.inject({ url: '/encounters' })).statusCode).toBe(401);
    }
    expect(audit.entries).toHaveLength(UNAUTHENTICATED_AUDIT_PER_MINUTE);
    await app.close();
  });

  it('records the first refusal by the rate limit in a minute, not every refused call', async () => {
    const { app, audit } = await setup({ read: { requestsPerMinute: 1 } });
    const headers = bearer(PHYSICIAN.id);
    expect((await app.inject({ url: '/encounters', headers })).statusCode).toBe(200);
    for (let i = 0; i < 5; i++) expect((await app.inject({ url: '/encounters', headers })).statusCode).toBe(429);

    expect(audit.entries.map((e) => e.outcome)).toEqual(['allowed', 'rate_limited']);
    expect(audit.entries[1]).toEqual({ occurredAt: NOW_ISO, actorId: PHYSICIAN.id, outcome: 'rate_limited', resource: 'encounters', patientIds: [] });
    await app.close();
  });

  it('still answers 401 and 429 when the audit store is down', async () => {
    const broken: ReadAuditSink = { record: () => Promise.reject(new Error('audit store down')) };
    const { app } = await setup({ sink: broken, read: { requestsPerMinute: 1 } });
    expect((await app.inject({ url: '/encounters' })).statusCode).toBe(401);
    // The first read fails closed (503) and still spends the budget, so the next is limited.
    await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) });
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(429);
    await app.close();
  });

  it('records nothing for requests that name no read: 404 and a token for an identity the directory does not know', async () => {
    const { app, audit } = await setup();
    expect((await app.inject({ url: '/encounters/nope', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(404);
    expect((await app.inject({ url: '/encounters', headers: bearer('stranger') })).statusCode).toBe(403);
    expect(audit.entries).toEqual([]);
    await app.close();
  });

  it('fails closed: if the read cannot be recorded, the patient data is NOT returned', async () => {
    const broken: ReadAuditSink = { record: () => Promise.reject(new Error('audit store down')) };
    const { app } = await setup({ sink: broken });
    for (const url of ['/encounters', '/encounters/e1']) {
      const response = await app.inject({ url, headers: bearer(PHYSICIAN.id) });
      expect(response.statusCode, url).toBe(503);
      expect(response.json()).toEqual({ error: { code: 'audit_unavailable' } });
      expect(response.body).not.toContain('p1');
    }
    await app.close();
  });

  it('still answers 403 to a refused caller when the audit store is down (nothing was disclosed)', async () => {
    const broken: ReadAuditSink = { record: () => Promise.reject(new Error('audit store down')) };
    const { app } = await setup({ sink: broken });
    expect((await app.inject({ url: '/encounters', headers: bearer(PHARMACIST.id) })).statusCode).toBe(403);
    await app.close();
  });

  it('takes the actor from the verified token, never the request', async () => {
    const { app, audit } = await setup();
    await app.inject({ url: '/encounters?actorId=someone-else', headers: { ...bearer(PHYSICIAN.id), 'x-actor': 'someone-else' } });
    // The query parameter is rejected by the route schema; the header is ignored.
    await app.inject({ url: '/encounters', headers: { ...bearer(PHYSICIAN.id), 'x-actor': 'someone-else' } });
    expect(audit.entries.map((e) => e.actorId)).toEqual([PHYSICIAN.id]);
    await app.close();
  });
});
