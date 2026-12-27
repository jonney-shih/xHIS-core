import { useEffect } from 'react';
import type { ApiClient } from '../api/client.js';
import { describeFailure } from '../failureMessages.js';
import { formatTime } from '../format.js';
import { useLoad } from '../useLoad.js';

interface Props {
  readonly api: ApiClient;
  readonly selectedId: string | undefined;
  readonly onSelect: (encounterId: string) => void;
  readonly onSessionEnded: () => void;
}

/** The checked-in encounters, newest first, exactly as the server returns them. */
export function EncounterList({ api, selectedId, onSelect, onSessionEnded }: Props) {
  const [state, reload] = useLoad(() => api.listEncounters({ status: 'checked-in', limit: 50 }), [api]);

  const failure = state.status === 'failed' ? state.failure : state.status === 'loaded' ? state.refreshFailure : undefined;
  const sessionEnded = failure !== undefined && describeFailure(failure).sessionEnded;
  useEffect(() => {
    if (sessionEnded) onSessionEnded();
    // Fires when the session ends, not when the parent re-renders with a new callback.
  }, [sessionEnded]);

  return (
    <section aria-labelledby="encounter-list-heading">
      <h2 id="encounter-list-heading">已報到的就診</h2>
      <button type="button" onClick={reload}>
        重新整理
      </button>

      {state.status === 'loading' && <p aria-busy="true">載入中…</p>}
      {state.status === 'failed' && <p role="alert">{describeFailure(state.failure).title}</p>}
      {state.status === 'loaded' && state.refreshFailure !== undefined && (
        <p role="alert">無法重新整理，下列就診可能不是最新的：{describeFailure(state.refreshFailure).title}</p>
      )}
      {state.status === 'loaded' && state.value.items.length === 0 && <p>目前沒有已報到的就診。</p>}
      {state.status === 'loaded' && state.value.items.length > 0 && (
        <>
          {state.value.total > state.value.items.length && (
            <p>
              共 {state.value.total} 筆，僅顯示最新 {state.value.items.length} 筆。
            </p>
          )}
          <ul>
            {state.value.items.map((encounter) => (
              <li key={encounter.encounterId}>
                <button
                  type="button"
                  aria-pressed={encounter.encounterId === selectedId}
                  onClick={() => onSelect(encounter.encounterId)}
                >
                  病人 {encounter.patientId}{'\u3000'}就診 {encounter.encounterId}{'\u3000'}
                  <time dateTime={encounter.checkedInAt}>{formatTime(encounter.checkedInAt)}</time>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
