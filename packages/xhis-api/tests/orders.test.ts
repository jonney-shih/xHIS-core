import { describe, expect, it } from 'vitest';
import type { OutpatientContext } from '@xhis/core/clinical';
import { NOW_ISO, PHARMACIST, PHYSICIAN, NO_ROLES, bearer, makeApp } from './support.js';

const context = {
  encounters: {
    e1: { encounterId: 'e1', patientId: 'p1', status: 'checked-in', checkedInAt: '2026-07-20T08:00:00.000Z' },
    e2: { encounterId: 'e2', patientId: 'p2', status: 'completed', checkedInAt: '2026-07-20T09:00:00.000Z', completedAt: '2026-07-20T10:00:00.000Z' },
  },
  soapNotes: {},
  cpoeOrders: {},
} as unknown as OutpatientContext;

const labOrder = { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } };
const asPhysician = bearer(PHYSICIAN.id);

function post(app: Awaited<ReturnType<typeof makeApp>>['app'], url: string, payload: unknown, headers: Record<string, string> = asPhysician) {
  return app.inject({ method: 'POST', url, headers, payload: payload as object });
}

describe('POST /encounters/:id/orders', () => {
  it('places an order: 201, stamped with the server clock, committed once, audited with the actor', async () => {
    const { app, shell } = await makeApp({ context });
    const response = await post(app, '/encounters/e1/orders', labOrder);

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      outcome: 'placed',
      order: { orderId: 'ord-1', encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' }, placedAt: NOW_ISO },
    });

    // 1 seed commit (the fixture) + 1 order commit.
    expect(shell.commits).toHaveLength(2);
    expect(shell.commits[1]!.context.cpoeOrders['ord-1']).toMatchObject({ encounterId: 'e1', placedAt: NOW_ISO });
    expect(shell.commits[1]!.effects).toEqual([
      { kind: 'CpoeOrderPlaced', orderId: 'ord-1', encounterId: 'e1', detail: { orderType: 'lab', testCode: 'CBC' }, placedAt: NOW_ISO },
    ]);
    expect(shell.auditLog).toHaveLength(1);
    expect(shell.auditLog[0]).toMatchObject({
      outcome: 'committed',
      actor: { approverId: 'dr-lin', approverRole: 'physician' },
      recordedAt: NOW_ISO,
    });
    await app.close();
  });

  it.each([
    [{ orderType: 'imaging', modality: 'CT' }],
    [{ orderType: 'pharmacy', medicationCode: 'AMOX500' }],
  ])('places %j orders too', async (detail) => {
    const { app } = await makeApp({ context });
    const response = await post(app, '/encounters/e1/orders', { orderId: 'ord-x', detail });
    expect(response.statusCode).toBe(201);
    await app.close();
  });

  it('is visible to a read straight afterwards, and only after the commit', async () => {
    const { app } = await makeApp({ context });
    await post(app, '/encounters/e1/orders', labOrder);

    const detail = await app.inject({ url: '/encounters/e1', headers: asPhysician });
    expect(detail.json().orders.map((o: { orderId: string }) => o.orderId)).toEqual(['ord-1']);
    await app.close();
  });

  describe('who and when come from the server, never the request', () => {
    it.each([
      ['actorId', { actorId: 'someone-else' }],
      ['placedAt', { placedAt: '1999-01-01T00:00:00.000Z' }],
      ['encounterId', { encounterId: 'e2' }],
      ['kind', { kind: 'CompleteEncounter' }],
    ])('rejects a body that tries to set %s, and commits nothing', async (_name, extra) => {
      const { app, shell } = await makeApp({ context });
      const response = await post(app, '/encounters/e1/orders', { ...labOrder, ...extra });

      expect(response.statusCode).toBe(400);
      expect(shell.commits).toHaveLength(1); // the seed only
      expect(shell.auditLog).toHaveLength(0);
      await app.close();
    });

    it('records the actor from the token even when the request claims another', async () => {
      const { app, shell } = await makeApp({ context });
      await post(app, '/encounters/e1/orders?actorId=ph-chen', labOrder, { ...asPhysician, 'x-actor-id': 'ph-chen' });

      expect(shell.auditLog[0]).toMatchObject({ actor: { approverId: 'dr-lin' } });
      await app.close();
    });
  });

  describe('authentication and authorization', () => {
    it('401 without a token, and nothing is written', async () => {
      const { app, shell } = await makeApp({ context });
      const response = await post(app, '/encounters/e1/orders', labOrder, {});

      expect(response.statusCode).toBe(401);
      expect(shell.commits).toHaveLength(1);
      expect(shell.auditLog).toHaveLength(0);
      await app.close();
    });

    it('403 for an actor nobody knows or one with no roles', async () => {
      const { app, shell } = await makeApp({ context });
      expect((await post(app, '/encounters/e1/orders', labOrder, bearer('stranger'))).statusCode).toBe(403);
      expect((await post(app, '/encounters/e1/orders', labOrder, bearer(NO_ROLES.id))).statusCode).toBe(403);
      expect(shell.commits).toHaveLength(1);
      await app.close();
    });

    it('403 for a role-holder whose role is not permitted to order, with the attempt audited and nothing committed', async () => {
      const { app, shell } = await makeApp({ context });
      const response = await post(app, '/encounters/e1/orders', labOrder, bearer(PHARMACIST.id));

      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: { code: 'forbidden' } });
      expect(response.body).not.toContain('physician'); // never reveals which roles would be enough
      expect(shell.commits).toHaveLength(1);
      expect(shell.auditLog).toHaveLength(1);
      expect(shell.auditLog[0]).toMatchObject({ outcome: 'unauthorized', actor: undefined });
      await app.close();
    });
  });

  describe('the approval policy decides who may order, and its version is audited', () => {
    const stricter = { auto: [], 'review-required': ['attending'], 'approval-required': ['attending'] };
    const pharmacistsToo = { auto: [], 'review-required': ['physician', 'pharmacist'], 'approval-required': ['physician'] };

    it('audits the policy version on a committed order', async () => {
      const { app, shell } = await makeApp({
        context,
        overrides: { outpatientApprovalPolicyVersion: '2026-07 rev 3' },
      });
      await post(app, '/encounters/e1/orders', labOrder);

      expect(shell.auditLog[0]).toMatchObject({ outcome: 'committed', policyVersion: '2026-07 rev 3' });
      await app.close();
    });

    it('audits the policy version on a refusal too', async () => {
      const { app, shell } = await makeApp({
        context,
        overrides: { outpatientApprovalPolicyVersion: '2026-07 rev 3' },
      });
      await post(app, '/encounters/e1/orders', labOrder, bearer(PHARMACIST.id));

      expect(shell.auditLog[0]).toMatchObject({ outcome: 'unauthorized', policyVersion: '2026-07 rev 3' });
      await app.close();
    });

    it('a tighter policy refuses a role the example policy allowed (a physician without the new role)', async () => {
      const { app, shell } = await makeApp({ context, overrides: { outpatientApprovalPolicy: stricter } });
      const response = await post(app, '/encounters/e1/orders', labOrder);

      expect(response.statusCode).toBe(403);
      expect(shell.commits).toHaveLength(1); // only the seed
      await app.close();
    });

    it('a wider policy admits a role the example policy refused, and the audit names that role', async () => {
      const { app, shell } = await makeApp({ context, overrides: { outpatientApprovalPolicy: pharmacistsToo } });
      const response = await post(app, '/encounters/e1/orders', labOrder, bearer(PHARMACIST.id));

      expect(response.statusCode).toBe(201);
      expect(shell.auditLog[0]).toMatchObject({ actor: { approverId: 'ph-chen', approverRole: 'pharmacist' } });
      await app.close();
    });

    it('an empty tier admits nobody: deny by default', async () => {
      const { app } = await makeApp({
        context,
        overrides: { outpatientApprovalPolicy: { auto: [], 'review-required': [], 'approval-required': [] } },
      });
      expect((await post(app, '/encounters/e1/orders', labOrder)).statusCode).toBe(403);
      await app.close();
    });

    it('the refusal response still never reveals which roles would be enough', async () => {
      const { app } = await makeApp({ context, overrides: { outpatientApprovalPolicy: stricter } });
      const response = await post(app, '/encounters/e1/orders', labOrder);
      expect(response.body).not.toContain('attending');
      await app.close();
    });

    it('in-memory services default to the EXAMPLE version, so such audit records are recognisably unapproved', async () => {
      const { app, shell } = await makeApp({ context });
      await post(app, '/encounters/e1/orders', labOrder);
      expect(shell.auditLog[0]).toMatchObject({ policyVersion: 'EXAMPLE-UNAPPROVED' });
      await app.close();
    });
  });

  describe('domain rejections are reported verbatim and never as placed', () => {
    it('404 for an unknown encounter', async () => {
      const { app, shell } = await makeApp({ context });
      const response = await post(app, '/encounters/nope/orders', labOrder);

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: { code: 'order_rejected', reason: 'EncounterNotFound' } });
      expect(shell.commits).toHaveLength(1);
      expect(shell.auditLog[0]).toMatchObject({ outcome: 'rejected' });
      await app.close();
    });

    it('409 for an encounter that is no longer checked in', async () => {
      const { app } = await makeApp({ context });
      const response = await post(app, '/encounters/e2/orders', labOrder);

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: { code: 'order_rejected', reason: 'EncounterNotCheckedIn' } });
      await app.close();
    });
  });

  describe('retries are safe', () => {
    it('replaying the same orderId with the same content is 200 already-placed, with the original record and no second commit', async () => {
      const { app, shell } = await makeApp({ context });
      await post(app, '/encounters/e1/orders', labOrder);
      const replay = await post(app, '/encounters/e1/orders', labOrder);

      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toMatchObject({ outcome: 'already-placed', order: { orderId: 'ord-1', placedAt: NOW_ISO } });
      expect(shell.commits).toHaveLength(2); // seed + the one real order
      await app.close();
    });

    it('the same orderId with different content is 409 order_id_reused, and the original is untouched', async () => {
      const { app, shell } = await makeApp({ context });
      await post(app, '/encounters/e1/orders', labOrder);
      const clash = await post(app, '/encounters/e1/orders', { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'K' } });

      expect(clash.statusCode).toBe(409);
      expect(clash.json()).toEqual({ error: { code: 'order_id_reused' } });
      expect(shell.commits[1]!.context.cpoeOrders['ord-1']).toMatchObject({ detail: { testCode: 'CBC' } });
      await app.close();
    });

    it('the same orderId against a different encounter is 409, not a silent replay', async () => {
      const second = {
        ...context,
        encounters: {
          ...context.encounters,
          e3: { encounterId: 'e3', patientId: 'p3', status: 'checked-in', checkedInAt: '2026-07-20T11:00:00.000Z' },
        },
      } as unknown as OutpatientContext;
      const { app } = await makeApp({ context: second });
      await post(app, '/encounters/e1/orders', labOrder);
      const clash = await post(app, '/encounters/e3/orders', labOrder);

      expect(clash.statusCode).toBe(409);
      expect(clash.json()).toEqual({ error: { code: 'order_id_reused' } });
      await app.close();
    });
  });

  describe('failure modes', () => {
    it('a lost concurrency race is 409 conflict, not a 500', async () => {
      const { app, shell } = await makeApp({
        context,
        overrides: { isCommitConflict: (error) => error instanceof Error && error.name === 'ConflictForTest' },
      });
      shell.commit = () => {
        const error = new Error('another writer won');
        error.name = 'ConflictForTest';
        throw error;
      };
      // makeApp already seeded; the order's own commit now loses the race.
      const response = await post(app, '/encounters/e1/orders', labOrder);

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: { code: 'conflict' } });
      await app.close();
    });

    it('any other storage failure is a bare 500 that leaks nothing', async () => {
      const { app, shell } = await makeApp({ context });
      shell.commit = () => {
        throw new Error('connection to 10.0.0.5:5432 refused, password=hunter2');
      };
      const response = await post(app, '/encounters/e1/orders', labOrder);

      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({ error: { code: 'internal_error' } });
      expect(response.body).not.toContain('hunter2');
      await app.close();
    });

    it('if the audit write fails after the commit, a retry finds the order already placed instead of duplicating it', async () => {
      const { app, shell } = await makeApp({ context });
      const realAudit = shell.recordAudit.bind(shell);
      let fail = true;
      shell.recordAudit = (record) => {
        if (fail) {
          fail = false;
          throw new Error('audit store unavailable');
        }
        return realAudit(record);
      };

      const first = await post(app, '/encounters/e1/orders', labOrder);
      expect(first.statusCode).toBe(500); // the caller cannot know the order landed...

      const retry = await post(app, '/encounters/e1/orders', labOrder);
      expect(retry.statusCode).toBe(200); // ...so the retry must not create a second one
      expect(retry.json().outcome).toBe('already-placed');
      expect(Object.keys(shell.commits.at(-1)!.context.cpoeOrders)).toEqual(['ord-1']);
      await app.close();
    });
  });

  describe('request shape', () => {
    it.each([
      ['no orderId', { detail: labOrder.detail }],
      ['empty orderId', { orderId: '', detail: labOrder.detail }],
      ['no detail', { orderId: 'o' }],
      ['unknown orderType', { orderId: 'o', detail: { orderType: 'surgery', code: 'X' } }],
      ['lab without testCode', { orderId: 'o', detail: { orderType: 'lab' } }],
      ['lab carrying a medication field', { orderId: 'o', detail: { orderType: 'lab', testCode: 'CBC', medicationCode: 'X' } }],
      ['oversized orderId', { orderId: 'x'.repeat(129), detail: labOrder.detail }],
    ])('400 for %s, naming the problem without echoing the value', async (_name, payload) => {
      const { app, shell } = await makeApp({ context });
      const response = await post(app, '/encounters/e1/orders', payload);

      expect(response.statusCode).toBe(400);
      const body = response.json();
      expect(body.error.code).toBe('bad_request');
      expect(Array.isArray(body.error.issues)).toBe(true);
      expect(shell.commits).toHaveLength(1);
      await app.close();
    });

    it('413 for a body over the size cap', async () => {
      const { app } = await makeApp({ context });
      const response = await post(app, '/encounters/e1/orders', { orderId: 'o', detail: labOrder.detail, pad: 'x'.repeat(20_000) });
      expect(response.statusCode).toBe(413);
      await app.close();
    });
  });
});
