import { useId, useRef, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type { Order } from '../api/types.js';
import { describeFailure, type FailureView } from '../failureMessages.js';
import { describeOrder, formatTime } from '../format.js';
import { checkOrderDraft, newOrderId, type OrderKind } from '../orderDraft.js';

/** The words for each kind of order. Wording only: what the server accepts is the server's business. */
export const ORDER_FORMS: Readonly<
  Record<
    OrderKind,
    {
      readonly heading: string;
      readonly codeLabel: string;
      readonly empty: string;
      readonly tooLong: string;
      /** What this kind of order does NOT do today, shown with the form so no one assumes it does. */
      readonly notice?: string;
    }
  >
> = {
  lab: { heading: '開立檢驗醫令', codeLabel: '檢驗代碼', empty: '請輸入檢驗代碼。', tooLong: '檢驗代碼太長（最多 128 個字元）。' },
  imaging: {
    heading: '開立影像醫令',
    codeLabel: '檢查種類（modality）',
    empty: '請輸入檢查種類。',
    tooLong: '檢查種類太長（最多 128 個字元）。',
    // Facts about the system as built, not advice: a physician must not be left to assume the rest is handled.
    notice: '這張醫令只記錄檢查種類：沒有檢查部位、側別、臨床適應症與緊急程度；下單後會記入放射科的系統，但目前放射科沒有作業畫面，不代表已有人安排檢查。',
  },
  pharmacy: {
    heading: '開立藥物醫令',
    codeLabel: '藥品代碼',
    empty: '請輸入藥品代碼。',
    tooLong: '藥品代碼太長（最多 128 個字元）。',
    // Facts about the system as built, not advice: a physician must not be left to assume the rest is handled.
    notice: '這張醫令只記錄藥品代碼：沒有數量、劑量、途徑、頻率與療程；系統不會檢查過敏或藥物交互作用；下單後會記入藥局的系統，但目前藥局沒有作業畫面，不代表藥師已看到或處理。',
  },
};

interface Props {
  readonly kind: OrderKind;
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

/**
 * Compose and submit one order of a given kind (lab, imaging or pharmacy). All kinds
 * share every rule below; only the field and its wording differ.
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
export function OrderForm({ kind, api, encounterId, onConfirmed, onSessionEnded, makeOrderId = newOrderId }: Props) {
  const words = ORDER_FORMS[kind];
  const headingId = useId();
  const noticeId = useId();
  const [code, setCode] = useState('');
  const [orderId, setOrderId] = useState(() => makeOrderId());
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    const check = checkOrderDraft({ kind, orderId, code });
    if (!check.ok) {
      setPhase({ kind: 'invalid', message: check.problem === 'code-empty' ? words.empty : words.tooLong });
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
        setCode('');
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
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 id={headingId}>{words.heading}</h3>
      <label>
        {words.codeLabel}
        <input
          type="text"
          value={code}
          maxLength={256}
          autoComplete="off"
          aria-describedby={words.notice === undefined ? undefined : noticeId}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      {words.notice !== undefined && <p id={noticeId}>{words.notice}</p>}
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
