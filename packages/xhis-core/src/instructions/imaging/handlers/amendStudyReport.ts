import type { Handler } from '../../../core/execution/handler.js';
import { err, ok } from '../../../core/execution/result.js';
import type { ImagingContext, ImagingEffect, ImagingError, ImagingInstruction } from '../types.js';

type AmendStudyReport = Extract<ImagingInstruction, { kind: 'AmendStudyReport' }>;

export const amendStudyReportHandler: Handler<ImagingContext, AmendStudyReport, ImagingEffect, ImagingError> = (
  ctx,
  instruction,
) => {
  const existing = ctx.studies[instruction.studyId];

  if (!existing) {
    return err({ kind: 'StudyNotFound', studyId: instruction.studyId });
  }

  // `reportText` is only ever set together with status 'reported', so this
  // single check also guarantees `existing.reportText` below is a string.
  if (existing.status !== 'reported' || existing.reportText === undefined) {
    return err({ kind: 'StudyNotReported', studyId: instruction.studyId });
  }

  if (existing.reportText === instruction.reportText) {
    return err({ kind: 'StudyReportUnchanged', studyId: instruction.studyId });
  }

  const context: ImagingContext = {
    studies: {
      ...ctx.studies,
      [instruction.studyId]: {
        ...existing,
        reportText: instruction.reportText,
        reportAmendments: [
          ...(existing.reportAmendments ?? []),
          { previousReportText: existing.reportText, amendedAt: instruction.amendedAt },
        ],
      },
    },
  };

  return ok({
    context,
    effects: [
      {
        kind: 'StudyReportAmended',
        studyId: instruction.studyId,
        encounterId: existing.encounterId,
        reportText: instruction.reportText,
        previousReportText: existing.reportText,
        amendedAt: instruction.amendedAt,
      },
    ],
  });
};
