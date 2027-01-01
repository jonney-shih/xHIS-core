import type { OutpatientContext } from '@xhis/core/clinical';
import { describe, expect, it } from 'vitest';
import { NOW_ISO, PHYSICIAN, bearer, makeApp } from './support.js';

/**
 * Pins, without needing a database, the rule `ApiServices.openShell`
 * documents: every request opens its own shell and uses that one shell for
 * its whole read-then-commit. The Postgres shell numbers a commit from the
 * version ITS last read saw, so a shell shared by overlapping requests
 * loses updates (proved against a real Postgres by
 * `postgres.integration.test.ts`); this keeps the rule from regressing on a
 * machine that has no Postgres to catch it.
 */
const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {},
} as unknown as OutpatientContext;

describe('one shell per request', () => {
  it('opens a shell for each request, and a request reads and commits through the SAME one', async () => {
    const { app, services } = await makeApp({ context });
    const base = services.openShell();
    const opened: { readCalls: number; commitCalls: number }[] = [];
    const counting: typeof services = {
      ...services,
      openShell: () => {
        const mine = { readCalls: 0, commitCalls: 0 };
        opened.push(mine);
        return {
          readLatest: () => {
            mine.readCalls += 1;
            return base.readLatest();
          },
          commit: (ctx, effects) => {
            mine.commitCalls += 1;
            return base.commit(ctx, effects);
          },
          recordAudit: (record) => base.recordAudit(record),
        };
      },
    };
    const { buildApp } = await import('../src/app.js');
    const { SECRET } = await import('./support.js');
    const counted = buildApp({ services: counting, auth: { secret: SECRET }, clock: () => new Date(NOW_ISO) });

    const headers = bearer(PHYSICIAN.id);
    const responses = await Promise.all([
      counted.inject({ method: 'GET', url: '/encounters', headers }),
      counted.inject({ method: 'GET', url: '/encounters/e1', headers }),
      counted.inject({ method: 'POST', url: '/encounters/e1/orders', headers, payload: { orderId: 'o1', detail: { orderType: 'lab', testCode: 'CBC' } } }),
      counted.inject({ method: 'POST', url: '/encounters/e1/orders', headers, payload: { orderId: 'o2', detail: { orderType: 'lab', testCode: 'K' } } }),
    ]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 201, 201]);

    // Four requests, four shells: none was shared.
    expect(opened).toHaveLength(4);
    // The two writers each read and then committed on their own shell; no shell committed without reading first.
    const writers = opened.filter((s) => s.commitCalls > 0);
    expect(writers).toHaveLength(2);
    for (const shell of writers) {
      expect(shell.readCalls).toBeGreaterThan(0);
      expect(shell.commitCalls).toBe(1);
    }
    // /readyz opens one too, rather than reusing a request's.
    await counted.inject({ method: 'GET', url: '/readyz' });
    expect(opened).toHaveLength(5);

    await counted.close();
    await app.close();
  });
});
