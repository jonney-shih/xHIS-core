import { describe, expect, it } from 'vitest';
import type { OutpatientContext } from '@xhis/core/clinical';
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

  it('records nothing for requests that reach no patient data: 401, unknown identity, 404, 429', async () => {
    const { app, audit } = await setup({ read: { requestsPerMinute: 1 } });
    expect((await app.inject({ url: '/encounters' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/encounters', headers: bearer('stranger') })).statusCode).toBe(403);
    expect((await app.inject({ url: '/encounters/nope', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(404);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(429);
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
