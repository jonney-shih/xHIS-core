import type { Handler } from '../../../core/execution/handler.js';
import { err, ok } from '../../../core/execution/result.js';
import type { LabContext, LabEffect, LabError, LabInstruction } from '../types.js';

type AmendLabResult = Extract<LabInstruction, { kind: 'AmendLabResult' }>;

export const amendLabResultHandler: Handler<LabContext, AmendLabResult, LabEffect, LabError> = (ctx, instruction) => {
  const existing = ctx.orders[instruction.orderId];

  if (!existing) {
    return err({ kind: 'LabOrderNotFound', orderId: instruction.orderId });
  }

  // `result` is only ever set together with status 'resulted', so this
  // single check also guarantees `existing.result` below is a string.
  if (existing.status !== 'resulted' || existing.result === undefined) {
    return err({ kind: 'LabOrderNotResulted', orderId: instruction.orderId });
  }

  if (existing.result === instruction.result) {
    return err({ kind: 'LabResultUnchanged', orderId: instruction.orderId });
  }

  const context: LabContext = {
    orders: {
      ...ctx.orders,
      [instruction.orderId]: {
        ...existing,
        result: instruction.result,
        amendments: [
          ...(existing.amendments ?? []),
          { previousResult: existing.result, amendedAt: instruction.amendedAt },
        ],
      },
    },
  };

  return ok({
    context,
    effects: [
      {
        kind: 'LabResultAmended',
        orderId: instruction.orderId,
        encounterId: existing.encounterId,
        result: instruction.result,
        previousResult: existing.result,
        amendedAt: instruction.amendedAt,
      },
    ],
  });
};
