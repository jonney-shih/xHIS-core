import { useRef, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type { Order } from '../api/types.js';
import { describeFailure, type FailureView } from '../failureMessages.js';
import { describeOrder, formatTime } from '../format.js';
import { checkLabDraft, newOrderId } from '../orderDraft.js';

interface Props {
  readonly api: ApiClient;
  readonly encounterId: string;
  /** Called after the server confirmed an order, so the caller can re-read the server's own list. */
  readonly onConfirmed: () => void;
  readonly onSessionEnded: () => void;
  readonly makeOrderId?: () => string;
}

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'confirmed'; readonly outcome: 'placed' | 'already-placed'; readonly order: Order }
  | { readonly kind: 'failed'; readonly view: FailureView };

const INVALID_MESSAGES = {
  'testCode-empty': '請輸入檢驗代碼。',
  'testCode-too-long': '檢驗代碼太長（最多 128 個字元）。',
} as const;

/**
 * Compose and submit one lab order.
 *
 * What this form promises:
 * - "已開立" appears only after the server said so (a 201, or a 200
 *   `already-placed`). While waiting, after an error, and after an
 *   unreadable response it never does -- an order is never shown as placed
 *   optimistically.
 * - A rejection shows the server's reason code verbatim.
 * - One order id per order being composed, kept across retries. If the
 *   outcome is unknown (timeout, 5xx), pressing submit again sends the same
 *   id, and the server answers `already-placed` rather than creating a
 *   second order. A new id is made only after the server confirmed one.
 * - One request in flight at a time, enforced with a ref so two quick
 *   clicks before the next render cannot both send.
 *
 * Mount it with `key={encounterId}` so switching encounters starts a clean
 * form instead of carrying a draft across patients.
 */
export function LabOrderForm({ api, encounterId, onConfirmed, onSessionEnded, makeOrderId = newOrderId }: Props) {
  const [testCode, setTestCode] = useState('');
  const [orderId, setOrderId] = useState(() => makeOrderId());
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    const check = checkLabDraft({ orderId, testCode });
    if (!check.ok) {
      setPhase({ kind: 'invalid', message: INVALID_MESSAGES[check.problem] });
      return;
    }

    inFlight.current = true;
    setPhase({ kind: 'submitting' });
    try {
      const result = await api.placeOrder(encounterId, check.request);
      if (result.ok) {
        setPhase({ kind: 'confirmed', outcome: result.value.outcome, order: result.value.order });
        // The order is real now: the next one is a different order and needs its own id.
        setOrderId(makeOrderId());
        setTestCode('');
        onConfirmed();
      } else {
        const view = describeFailure(result.failure);
        setPhase({ kind: 'failed', view });
        if (view.sessionEnded) onSessionEnded();
      }
    } finally {
      inFlight.current = false;
    }
  }

  const submitting = phase.kind === 'submitting';

  return (
    <form
      aria-labelledby="lab-order-heading"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 id="lab-order-heading">開立檢驗醫令</h3>
      <label>
        檢驗代碼
        <input
          type="text"
          value={testCode}
          maxLength={256}
          autoComplete="off"
          onChange={(event) => setTestCode(event.target.value)}
        />
      </label>
      <button type="submit" disabled={submitting}>
        {submitting ? '送出中…' : '送出醫令'}
      </button>

      <div aria-live="polite">
        {phase.kind === 'invalid' && <p role="alert">{phase.message}</p>}
        {submitting && <p aria-busy="true">送出中，尚未確認。</p>}
        {phase.kind === 'confirmed' && (
          <p role="status">
            {phase.outcome === 'placed' ? '已開立：' : '此醫令先前已開立：'}
            {describeOrder(phase.order.detail)}（
            <time dateTime={phase.order.placedAt}>{formatTime(phase.order.placedAt)}</time>）
          </p>
        )}
        {phase.kind === 'failed' && (
          <div role="alert">
            <p>{phase.view.unknownOutcome ? '尚未確認：' : '未開立：'}{phase.view.title}</p>
            {phase.view.detail !== undefined && <p>{phase.view.detail}</p>}
            {phase.view.reasonCode !== undefined && <p>伺服器原因代碼：{phase.view.reasonCode}</p>}
          </div>
        )}
      </div>
    </form>
  );
}
