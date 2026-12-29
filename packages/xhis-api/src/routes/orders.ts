import { validateInstruction } from '@xhis/core';
import {
  actHuman,
  outpatientEngine,
  outpatientInstructionValidators,
  outpatientRiskTiers,
  resolveActorForInstructions,
  type CpoeOrderDetail,
  type CpoeOrderRecord,
  type OutpatientError,
  type OutpatientInstruction,
} from '@xhis/core/clinical';
import type { FastifyInstance } from 'fastify';
import { EMPTY_OUTPATIENT_CONTEXT } from '../readModel/encounters.js';
import type { ApiServices } from '../services.js';

const nonEmpty = { type: 'string', minLength: 1, maxLength: 128 } as const;

const orderBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['orderId', 'detail'],
  properties: {
    // Chosen by the client and reused on retry: it is the idempotency key.
    orderId: nonEmpty,
    detail: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['orderType', 'testCode'],
          properties: { orderType: { const: 'lab' }, testCode: nonEmpty },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['orderType', 'modality'],
          properties: { orderType: { const: 'imaging' }, modality: nonEmpty },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['orderType', 'medicationCode'],
          properties: { orderType: { const: 'pharmacy' }, medicationCode: nonEmpty },
        },
      ],
    },
  },
} as const;

function sameDetail(a: CpoeOrderDetail, b: CpoeOrderDetail): boolean {
  switch (a.orderType) {
    case 'lab':
      return b.orderType === 'lab' && a.testCode === b.testCode;
    case 'imaging':
      return b.orderType === 'imaging' && a.modality === b.modality;
    case 'pharmacy':
      return b.orderType === 'pharmacy' && a.medicationCode === b.medicationCode;
  }
}

function orderResponse(order: CpoeOrderRecord) {
  return { orderId: order.orderId, encounterId: order.encounterId, detail: order.detail, placedAt: order.placedAt };
}

/**
 * `POST /encounters/:id/orders` -- the first write (`docs/CPOE_CLIENT_PLAN.md`
 * step 4). Adds no clinical logic: it translates a request into the
 * `PlaceCpoeOrder` instruction and hands it to the same `actHuman()` path
 * every human-issued instruction takes.
 *
 * What the request does NOT control, on purpose:
 * - who is ordering -- the verified token's actor, via `request.actorId`;
 * - which encounter -- the path only (the body schema rejects `encounterId`);
 * - when -- `placedAt` is the server clock, never client-supplied (the body
 *   schema rejects it), so the record's time cannot be back- or forward-dated.
 *
 * What the response guarantees: `201` is returned only after the commit
 * succeeded. Nothing is reported as placed optimistically.
 *
 * Retries: `orderId` is the idempotency key. Replaying the same `orderId`
 * with the same content returns `200 already-placed` with the original
 * record, so a client that lost the response (or hit a failure after the
 * commit) can retry without creating a duplicate order -- which for a
 * medication would be a clinical hazard. The same `orderId` with different
 * content is a `409`.
 */
export function registerOrderRoutes(scope: FastifyInstance, services: ApiServices, clock: () => Date): void {
  scope.post<{ Params: { id: string }; Body: { orderId: string; detail: CpoeOrderDetail } }>(
    '/encounters/:id/orders',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1, maxLength: 256 } },
          required: ['id'],
        },
        body: orderBodySchema,
      },
    },
    async (request, reply) => {
      const actorId = request.actorId as string;
      const encounterId = request.params.id;
      const { orderId, detail } = request.body;
      const placedAt = clock().toISOString();

      // The server validates again with the domain's own validators; the
      // JSON schema above is a request-shape check, this is the authority.
      const validated = validateInstruction<OutpatientInstruction>(outpatientInstructionValidators, {
        kind: 'PlaceCpoeOrder',
        orderId,
        encounterId,
        detail,
        placedAt,
      });
      if (!validated.ok) {
        return reply
          .status(400)
          .send({ error: { code: 'bad_request', issues: validated.error.map((message) => ({ path: '', message })) } });
      }
      const instruction = validated.value;
      if (instruction.kind !== 'PlaceCpoeOrder') {
        // Unreachable: the validator is looked up by the kind we just set.
        throw new Error('PlaceCpoeOrder validation returned a different instruction kind');
      }

      const authorization = resolveActorForInstructions(
        services.identityProvider,
        outpatientRiskTiers,
        services.outpatientApprovalPolicy,
        [instruction],
        { actorId, assertedAt: placedAt },
      );

      // actHuman re-executes against the latest committed state; capture
      // the typed domain error from that exact evaluation.
      const seen: { error?: OutpatientError } = {};
      const shell = services.outpatientShell;

      let outcome;
      try {
        outcome = await actHuman(shell, {
          instructions: [instruction],
          baselineContext: (await shell.readLatest()) ?? EMPTY_OUTPATIENT_CONTEXT,
          reexecute: (context) => {
            const result = outpatientEngine.executeSequence(context, [instruction]);
            if (!result.ok) seen.error = result.error.error;
            return result;
          },
          authorization,
          policyVersion: services.outpatientApprovalPolicyVersion,
          recordedAt: placedAt,
        });
      } catch (error) {
        if (services.isCommitConflict(error)) {
          request.log.warn({ actorId, encounterId, orderId }, 'order commit lost a concurrency race');
          return reply.status(409).send({ error: { code: 'conflict' } });
        }
        throw error;
      }

      request.log.info({ event: 'order', actorId, encounterId, orderId, outcome, policyVersion: services.outpatientApprovalPolicyVersion }, 'order attempt');

      if (outcome === 'committed') {
        return reply.status(201).send({
          outcome: 'placed',
          order: orderResponse({
            orderId: instruction.orderId,
            encounterId: instruction.encounterId,
            detail: instruction.detail,
            placedAt: instruction.placedAt,
          }),
        });
      }

      if (outcome === 'unauthorized') {
        return reply.status(403).send({ error: { code: 'forbidden' } });
      }

      const rejection = seen.error;
      if (rejection?.kind === 'CpoeOrderAlreadyExists') {
        const existing = ((await shell.readLatest()) ?? EMPTY_OUTPATIENT_CONTEXT).cpoeOrders[orderId];
        if (existing && existing.encounterId === encounterId && sameDetail(existing.detail, detail)) {
          return reply.status(200).send({ outcome: 'already-placed', order: orderResponse(existing) });
        }
        return reply.status(409).send({ error: { code: 'order_id_reused' } });
      }

      const reason = rejection?.kind ?? 'Unknown';
      const status = reason === 'EncounterNotFound' ? 404 : reason === 'EncounterNotCheckedIn' ? 409 : 422;
      return reply.status(status).send({ error: { code: 'order_rejected', reason } });
    },
  );
}
