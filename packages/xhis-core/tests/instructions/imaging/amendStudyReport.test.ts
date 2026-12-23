import { describe, expect, it } from 'vitest';
import { amendStudyReportHandler } from '../../../src/instructions/imaging/handlers/amendStudyReport.js';
import { imagingEngine } from '../../../src/instructions/imaging/engine.js';
import { isoTimestamp, studyId } from '../../../src/instructions/imaging/ids.js';
import { encounterId } from '../../../src/instructions/patient/ids.js';
import type { ImagingContext, StudyRecord } from '../../../src/instructions/imaging/types.js';

const base: StudyRecord = {
  studyId: studyId('study-1'),
  encounterId: encounterId('encounter-1'),
  modality: 'CT',
  status: 'reported',
  orderedAt: isoTimestamp('2026-07-20T00:00:00.000Z'),
  performedAt: isoTimestamp('2026-07-20T01:00:00.000Z'),
  storageRef: 's3://pacs-bucket/studies/study-1/series-1.dcm',
  reportText: 'No acute findings.',
  reportedAt: isoTimestamp('2026-07-20T02:00:00.000Z'),
};

const reported: ImagingContext = { studies: { 'study-1': base } };

function amend(reportText: string, amendedAt = '2026-07-20T08:00:00.000Z') {
  return {
    kind: 'AmendStudyReport' as const,
    studyId: studyId('study-1'),
    reportText,
    amendedAt: isoTimestamp(amendedAt),
  };
}

describe('amendStudyReportHandler', () => {
  it('replaces the report, keeps the replaced text and the original reportedAt, and emits StudyReportAmended', () => {
    const result = amendStudyReportHandler(reported, amend('Right apical pneumothorax.'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    expect(result.value.context.studies['study-1']).toEqual({
      ...base,
      reportText: 'Right apical pneumothorax.',
      reportAmendments: [{ previousReportText: 'No acute findings.', amendedAt: '2026-07-20T08:00:00.000Z' }],
    });
    expect(result.value.effects).toEqual([
      {
        kind: 'StudyReportAmended',
        studyId: 'study-1',
        encounterId: 'encounter-1',
        reportText: 'Right apical pneumothorax.',
        previousReportText: 'No acute findings.',
        amendedAt: '2026-07-20T08:00:00.000Z',
      },
    ]);
  });

  it('keeps every earlier report across repeated amendments, oldest first', () => {
    const first = amendStudyReportHandler(reported, amend('Pneumothorax.', '2026-07-20T08:00:00.000Z'));
    if (!first.ok) throw new Error('expected ok');
    const second = amendStudyReportHandler(first.value.context, amend('Small pneumothorax.', '2026-07-20T09:00:00.000Z'));
    if (!second.ok) throw new Error('expected ok');

    const study = second.value.context.studies['study-1']!;
    expect(study.reportText).toBe('Small pneumothorax.');
    expect(study.reportAmendments).toEqual([
      { previousReportText: 'No acute findings.', amendedAt: '2026-07-20T08:00:00.000Z' },
      { previousReportText: 'Pneumothorax.', amendedAt: '2026-07-20T09:00:00.000Z' },
    ]);
  });

  it('does not mutate the context it was given', () => {
    amendStudyReportHandler(reported, amend('Pneumothorax.'));
    expect(reported.studies['study-1']).toEqual(base);
  });

  it('rejects a study that does not exist', () => {
    expect(amendStudyReportHandler({ studies: {} }, amend('x'))).toEqual({
      ok: false,
      error: { kind: 'StudyNotFound', studyId: 'study-1' },
    });
  });

  it.each(['ordered', 'performed', 'cancelled'] as const)(
    'rejects a %s study -- an amendment must not stand in for a first report',
    (status) => {
      const ctx: ImagingContext = {
        studies: { 'study-1': { ...base, status, reportText: undefined, reportedAt: undefined } },
      };
      expect(amendStudyReportHandler(ctx, amend('Pneumothorax.'))).toEqual({
        ok: false,
        error: { kind: 'StudyNotReported', studyId: 'study-1' },
      });
    },
  );

  it('rejects an amendment identical to the current report', () => {
    expect(amendStudyReportHandler(reported, amend('No acute findings.'))).toEqual({
      ok: false,
      error: { kind: 'StudyReportUnchanged', studyId: 'study-1' },
    });
  });

  it('is dispatched by the imaging engine, and ReportStudy still refuses an already-reported study', () => {
    expect(imagingEngine.execute(reported, amend('Pneumothorax.')).ok).toBe(true);

    const report = imagingEngine.execute(reported, {
      kind: 'ReportStudy',
      studyId: studyId('study-1'),
      reportText: 'Pneumothorax.',
      reportedAt: isoTimestamp('2026-07-20T08:00:00.000Z'),
    });
    expect(report).toEqual({ ok: false, error: { kind: 'StudyNotPerformed', studyId: 'study-1' } });
  });
});
