import { describe, expect, it } from 'vitest';
import type { Identity } from '@xhis/core';
import type { OutpatientContext } from '@xhis/core/clinical';
import { PHARMACIST, PHYSICIAN, bearer, makeApp } from './support.js';

const NURSE: Identity = { id: 'rn-wu', displayName: 'Wu', roles: ['charge-nurse'] };

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
  },
  soapNotes: {
    final: { noteId: 'final', encounterId: 'e1', authorStaffId: PHYSICIAN.id, subjective: 's', objective: 'o', assessment: 'a', plan: 'p', status: 'finalized', recordedAt: '2026-07-20T08:30:00.000Z', finalizedAt: '2026-07-20T08:40:00.000Z' },
    draft: { noteId: 'draft', encounterId: 'e1', authorStaffId: PHYSICIAN.id, subjective: 's', objective: 'o', assessment: 'a', plan: 'p', status: 'draft', recordedAt: '2026-07-20T08:10:00.000Z' },
  },
  cpoeOrders: {},
} as unknown as OutpatientContext;

const noteIds = (body: { soapNotes: { noteId: string }[] }) => body.soapNotes.map((n) => n.noteId);

describe('read role allowlist', () => {
  it('by default admits physicians only, and refuses every other role -- even ones the approval policy names', async () => {
    const { app } = await makeApp({ context, identities: [PHYSICIAN, NURSE, PHARMACIST] });
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(200);
    for (const who of [NURSE, PHARMACIST]) {
      for (const url of ['/encounters', '/encounters/e1']) {
        const refused = await app.inject({ url, headers: bearer(who.id) });
        expect(refused.statusCode, `${who.id} ${url}`).toBe(403);
        expect(refused.json()).toEqual({ error: { code: 'forbidden' } });
      }
    }
    await app.close();
  });

  it('an explicit allowlist replaces the default entirely (a deployment widens it on purpose)', async () => {
    const { app } = await makeApp({ context, identities: [PHYSICIAN, NURSE], read: { roles: ['charge-nurse'] } });
    expect((await app.inject({ url: '/encounters', headers: bearer(NURSE.id) })).statusCode).toBe(200);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(403);
    await app.close();
  });

  it('does not restrict writes: ordering is still decided by the approval policy', async () => {
    const { app } = await makeApp({ context, read: { roles: ['charge-nurse'] } });
    const order = await app.inject({
      method: 'POST',
      url: '/encounters/e1/orders',
      headers: bearer(PHYSICIAN.id),
      payload: { orderId: 'o-1', detail: { orderType: 'lab', testCode: 'CBC' } },
    });
    expect(order.statusCode).toBe(201);
    await app.close();
  });
});

describe('draft notes', () => {
  it('are shown to their author, and only to them; finalized notes to any permitted reader', async () => {
    const { app } = await makeApp({ context, identities: [PHYSICIAN, NURSE] });
    const author = await app.inject({ url: '/encounters/e1', headers: bearer(PHYSICIAN.id) });
    expect(noteIds(author.json()).sort()).toEqual(['draft', 'final']);
    // Widen reads to nurses on purpose: they see the finalized note, not the draft.
    const wide = await makeApp({ context, identities: [PHYSICIAN, NURSE], read: { roles: ['physician', 'charge-nurse'] } });
    const other = await wide.app.inject({ url: '/encounters/e1', headers: bearer(NURSE.id) });
    expect(noteIds(other.json())).toEqual(['final']);
    await wide.app.close();
    await app.close();
  });
});

describe('read rate limit', () => {
  it('answers 429 with Retry-After past the per-actor limit, across both read endpoints', async () => {
    const { app } = await makeApp({ context, read: { requestsPerMinute: 2 } });
    const headers = bearer(PHYSICIAN.id);
    expect((await app.inject({ url: '/encounters', headers })).statusCode).toBe(200);
    expect((await app.inject({ url: '/encounters/e1', headers })).statusCode).toBe(200);
    const limited = await app.inject({ url: '/encounters', headers });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: { code: 'rate_limited' } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    await app.close();
  });

  it('counts each actor separately, and resets with the window', async () => {
    let now = 1_800_000_000_000;
    const { app } = await makeApp({
      context,
      identities: [PHYSICIAN, NURSE],
      read: { roles: ['physician', 'charge-nurse'], requestsPerMinute: 1 },
      clock: () => new Date(now),
    });
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(200);
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(429);
    expect((await app.inject({ url: '/encounters', headers: bearer(NURSE.id) })).statusCode).toBe(200);
    now += 60_000;
    expect((await app.inject({ url: '/encounters', headers: bearer(PHYSICIAN.id) })).statusCode).toBe(200);
    await app.close();
  });

  it('is not spent by callers who are refused first, and does not limit writes', async () => {
    const { app } = await makeApp({ context, read: { requestsPerMinute: 1 } });
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ url: '/encounters', headers: bearer(PHARMACIST.id) })).statusCode).toBe(403);
    }
    for (const id of ['o-1', 'o-2']) {
      const order = await app.inject({
        method: 'POST',
        url: '/encounters/e1/orders',
        headers: bearer(PHYSICIAN.id),
        payload: { orderId: id, detail: { orderType: 'lab', testCode: 'CBC' } },
      });
      expect(order.statusCode, id).toBe(201);
    }
    await app.close();
  });
});
