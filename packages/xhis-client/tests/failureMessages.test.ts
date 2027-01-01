import { describe, expect, it } from 'vitest';
import type { ApiFailure } from '../src/api/types.js';
import { describeFailure } from '../src/failureMessages.js';

describe('describeFailure', () => {
  it('shows the server reason code verbatim, whether or not we have friendlier wording for it', () => {
    expect(describeFailure({ kind: 'order_rejected', reason: 'EncounterNotCheckedIn' }).reasonCode).toBe('EncounterNotCheckedIn');
    expect(describeFailure({ kind: 'order_rejected', reason: 'SomethingNew' })).toMatchObject({ reasonCode: 'SomethingNew' });
  });

  it('marks the outcome unknown exactly when the order may have been committed without us hearing', () => {
    const unknown: ApiFailure[] = [{ kind: 'network' }, { kind: 'server_error', status: 500 }, { kind: 'malformed_response' }];
    const known: ApiFailure[] = [
      { kind: 'unauthenticated' },
      { kind: 'forbidden' },
      { kind: 'not_found' },
      { kind: 'bad_request', issues: [] },
      { kind: 'order_rejected', reason: 'EncounterNotFound' },
      { kind: 'order_id_reused' },
      { kind: 'conflict' },
    ];
    for (const failure of unknown) expect(describeFailure(failure).unknownOutcome, failure.kind).toBe(true);
    for (const failure of known) expect(describeFailure(failure).unknownOutcome, failure.kind).toBe(false);
  });

  it('says a retry is safe only where it is', () => {
    expect(describeFailure({ kind: 'network' }).detail).toContain('安全');
    expect(describeFailure({ kind: 'forbidden' }).detail).toBeUndefined();
  });

  it('only an invalid session sends the user back to sign-in', () => {
    expect(describeFailure({ kind: 'unauthenticated' }).sessionEnded).toBe(true);
    expect(describeFailure({ kind: 'forbidden' }).sessionEnded).toBe(false);
  });

  it('lists the server issues for a rejected body', () => {
    const view = describeFailure({ kind: 'bad_request', issues: [{ path: 'detail', message: 'is required' }, { path: '', message: 'extra' }] });
    expect(view.detail).toBe('detail：is required；extra');
  });
});
