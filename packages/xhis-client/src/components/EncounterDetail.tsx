import { useEffect } from 'react';
import type { ApiClient } from '../api/client.js';
import { describeFailure } from '../failureMessages.js';
import { describeFulfilment, describeOrder, formatTime, RECEIVED_NOTE } from '../format.js';
import { useLoad } from '../useLoad.js';
import { OrderForm } from './OrderForm.js';

interface Props {
  readonly api: ApiClient;
  readonly encounterId: string;
  readonly onSessionEnded: () => void;
}

/**
 * One encounter with its orders as the server holds them. A new order shows
 * up here only because this component re-reads the encounter after the
 * server confirmed it -- never because the form appended it locally.
 */
export function EncounterDetail({ api, encounterId, onSessionEnded }: Props) {
  const [state, reload] = useLoad(() => api.getEncounter(encounterId), [api, encounterId]);

  const failure = state.status === 'failed' ? state.failure : state.status === 'loaded' ? state.refreshFailure : undefined;
  const sessionEnded = failure !== undefined && describeFailure(failure).sessionEnded;
  useEffect(() => {
    if (sessionEnded) onSessionEnded();
    // Fires when the session ends, not when the parent re-renders with a new callback.
  }, [sessionEnded]);

  return (
    <section aria-labelledby="encounter-detail-heading">
      <h2 id="encounter-detail-heading">就診 {encounterId}</h2>

      {state.status === 'loading' && <p aria-busy="true">載入中…</p>}
      {state.status === 'failed' && <p role="alert">{describeFailure(state.failure).title}</p>}
      {state.status === 'loaded' && (
        <>
          {state.refreshFailure !== undefined && (
            <p role="alert">無法重新整理，下列醫令可能不是最新的：{describeFailure(state.refreshFailure).title}</p>
          )}
          <p>
            病人 {state.value.encounter.patientId}　狀態：
            {state.value.encounter.status === 'checked-in' ? '已報到' : '已完成'}
          </p>

          <h3>既有醫令</h3>
          {state.value.orders.length === 0 ? (
            <p>尚無醫令。</p>
          ) : (
            <ul>
              {state.value.orders.map((order) => (
                <li key={order.orderId}>
                  {describeOrder(order.detail)}（<time dateTime={order.placedAt}>{formatTime(order.placedAt)}</time>）
                  <span data-testid={`fulfilment-${order.orderId}`}>　{describeFulfilment(order.fulfilment)}</span>
                </li>
              ))}
            </ul>
          )}
          {state.value.orders.some((order) => order.fulfilment.tracked && order.fulfilment.stage === 'received') && (
            <p data-testid="received-note">{RECEIVED_NOTE}</p>
          )}

          {/* After the list, not beside the heading: a status changes while the screen is open (received, then resulted) and is only as fresh as the last read. */}
          <button type="button" onClick={reload}>
            重新整理狀態
          </button>

          {state.value.encounter.status === 'checked-in' ? (
            <>
              {(['lab', 'imaging', 'pharmacy'] as const).map((kind) => (
                <OrderForm
                  key={`${encounterId}:${kind}`}
                  kind={kind}
                  api={api}
                  encounterId={encounterId}
                  onConfirmed={reload}
                  onSessionEnded={onSessionEnded}
                />
              ))}
            </>
          ) : (
            <p>這筆就診已完成，無法再開立醫令。</p>
          )}
        </>
      )}
    </section>
  );
}
