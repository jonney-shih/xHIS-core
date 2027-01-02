import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Order, PlaceOrderRequest, PlaceOrderSuccess } from '../../src/api/types.js';
import { OrderForm } from '../../src/components/OrderForm.js';
import type { OrderKind } from '../../src/orderDraft.js';
import { bad, deferred, fakeApi, imagingOrder, labOrder, ok, pharmacyOrder } from '../support.js';

interface Case {
  readonly kind: OrderKind;
  readonly heading: string;
  readonly label: string;
  readonly emptyMessage: string;
  readonly code: string;
  readonly detail: (code: string) => PlaceOrderRequest['detail'];
  readonly order: (id: string, code?: string) => Order;
  readonly shown: (code: string) => string;
}

const CASES: readonly Case[] = [
  {
    kind: 'lab',
    heading: '開立檢驗醫令',
    label: '檢驗代碼',
    emptyMessage: '請輸入檢驗代碼。',
    code: 'CBC',
    detail: (code) => ({ orderType: 'lab', testCode: code }),
    order: labOrder,
    shown: (code) => `檢驗　${code}`,
  },
  {
    kind: 'imaging',
    heading: '開立影像醫令',
    label: '檢查種類（modality）',
    emptyMessage: '請輸入檢查種類。',
    code: 'CT',
    detail: (code) => ({ orderType: 'imaging', modality: code }),
    order: imagingOrder,
    shown: (code) => `影像　${code}`,
  },
  {
    kind: 'pharmacy',
    heading: '開立藥物醫令',
    label: '藥品代碼',
    emptyMessage: '請輸入藥品代碼。',
    code: 'AMOX500',
    detail: (code) => ({ orderType: 'pharmacy', medicationCode: code }),
    order: pharmacyOrder,
    shown: (code) => `藥物　${code}`,
  },
];

describe.each(CASES)('OrderForm ($kind)', (c) => {
  function setup(placeOrder: ReturnType<typeof vi.fn>) {
    const onConfirmed = vi.fn();
    const onSessionEnded = vi.fn();
    let n = 0;
    render(
      <OrderForm
        kind={c.kind}
        api={fakeApi({ placeOrder })}
        encounterId="e1"
        onConfirmed={onConfirmed}
        onSessionEnded={onSessionEnded}
        makeOrderId={() => `ord-${++n}`}
      />,
    );
    return { onConfirmed, onSessionEnded };
  }

  const type = (code: string) => fireEvent.change(screen.getByLabelText(c.label), { target: { value: code } });
  const form = () => screen.getByRole('form', { name: c.heading });
  const placed = (id = 'ord-1') => ok<PlaceOrderSuccess>({ outcome: 'placed', order: c.order(id, c.code) });

  it('is a form with its own name and field, so two kinds can share one screen', () => {
    setup(vi.fn());
    expect(form()).toBeTruthy();
    expect(screen.getByLabelText(c.label)).toBeTruthy();
  });

  it('never shows an order as placed while the request is in flight', async () => {
    const pending = deferred<ReturnType<typeof placed>>();
    const { onConfirmed } = setup(vi.fn(() => pending.promise));

    type(c.code);
    fireEvent.submit(form());

    expect(await screen.findByText('送出中，尚未確認。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '送出中…' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
    expect(onConfirmed).not.toHaveBeenCalled();

    pending.resolve(placed());
    expect((await screen.findByRole('status')).textContent).toContain(`已開立：${c.shown(c.code)}`);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('sends one request even if submitted twice before the first returns', async () => {
    const pending = deferred<ReturnType<typeof placed>>();
    const placeOrder = vi.fn(() => pending.promise);
    setup(placeOrder);

    type(c.code);
    fireEvent.submit(form());
    fireEvent.submit(form());

    expect(placeOrder).toHaveBeenCalledTimes(1);
    pending.resolve(placed());
    await screen.findByRole('status');
  });

  it('sends the trimmed code in the right field, with the order id, to the encounter it was opened for', async () => {
    const placeOrder = vi.fn(async () => placed());
    setup(placeOrder);

    type(`  ${c.code} `);
    fireEvent.submit(form());
    await screen.findByRole('status');

    expect(placeOrder).toHaveBeenCalledWith('e1', { orderId: 'ord-1', detail: c.detail(c.code) });
  });

  it('a server rejection is shown with its reason code and is not shown as placed', async () => {
    const { onConfirmed } = setup(vi.fn(async () => bad({ kind: 'order_rejected', reason: 'EncounterNotCheckedIn' })));

    type(c.code);
    fireEvent.submit(form());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('未開立');
    expect(alert.textContent).toContain('伺服器原因代碼：EncounterNotCheckedIn');
    expect(screen.queryByRole('status')).toBeNull();
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['network', { kind: 'network' } as const],
    ['server_error', { kind: 'server_error', status: 500 } as const],
    ['malformed_response', { kind: 'malformed_response' } as const],
  ])('%s: says "not confirmed", not "placed" and not "not placed"', async (_name, failure) => {
    const { onConfirmed } = setup(vi.fn(async () => bad(failure)));

    type(c.code);
    fireEvent.submit(form());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('尚未確認');
    expect(alert.textContent).not.toContain('未開立：');
    expect(screen.queryByRole('status')).toBeNull();
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('a retry after an unknown outcome reuses the same order id, so it cannot create a second order', async () => {
    const placeOrder = vi
      .fn()
      .mockResolvedValueOnce(bad({ kind: 'network' }))
      .mockResolvedValueOnce(ok<PlaceOrderSuccess>({ outcome: 'already-placed', order: c.order('ord-1', c.code) }));
    const { onConfirmed } = setup(placeOrder);

    type(c.code);
    fireEvent.submit(form());
    await screen.findByRole('alert');
    fireEvent.submit(form());

    expect((await screen.findByRole('status')).textContent).toContain('此醫令先前已開立');
    expect(placeOrder.mock.calls[0]![1].orderId).toBe('ord-1');
    expect(placeOrder.mock.calls[1]![1].orderId).toBe('ord-1');
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('after the server confirmed an order, the next order gets a new id and an empty code', async () => {
    const placeOrder = vi.fn(async (_encounterId: string, _request: PlaceOrderRequest) => placed('x'));
    setup(placeOrder);

    type(c.code);
    fireEvent.submit(form());
    await screen.findByRole('status');
    expect((screen.getByLabelText(c.label) as HTMLInputElement).value).toBe('');

    type('NEXT');
    fireEvent.submit(form());
    await waitFor(() => expect(placeOrder).toHaveBeenCalledTimes(2));
    expect(placeOrder.mock.calls.map((call) => call[1].orderId)).toEqual(['ord-1', 'ord-2']);
  });

  it('does not call the server for an empty code', () => {
    const placeOrder = vi.fn();
    setup(placeOrder);

    fireEvent.submit(form());

    expect(screen.getByRole('alert').textContent).toBe(c.emptyMessage);
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('an invalid session is reported to the caller', async () => {
    const { onSessionEnded } = setup(vi.fn(async () => bad({ kind: 'unauthenticated' })));

    type(c.code);
    fireEvent.submit(form());

    await waitFor(() => expect(onSessionEnded).toHaveBeenCalledTimes(1));
  });
});

describe('what each form says it does not do', () => {
  function renderKind(kind: OrderKind) {
    render(
      <OrderForm kind={kind} api={fakeApi()} encounterId="e1" onConfirmed={vi.fn()} onSessionEnded={vi.fn()} makeOrderId={() => 'ord-1'} />,
    );
  }

  it('the pharmacy form states that it records only a code, checks nothing, and that no one at the pharmacy is known to have seen it', () => {
    renderKind('pharmacy');
    const notice = screen.getByText(/這張醫令只記錄藥品代碼/);
    const text = notice.textContent ?? '';
    expect(text).toContain('沒有數量、劑量、途徑、頻率與療程');
    expect(text).toContain('不會檢查過敏或藥物交互作用');
    expect(text).toContain('下單後會記入藥局的系統');
    expect(text).toContain('藥局沒有作業畫面');
    expect(text).toContain('不代表藥師已看到或處理');
    expect(text).not.toContain('不會傳送給藥局');
  });

  it('the notice is tied to the field, so a screen reader reads it with the field', () => {
    renderKind('pharmacy');
    const input = screen.getByLabelText('藥品代碼');
    const id = input.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toContain('這張醫令只記錄藥品代碼');
  });

  it('the imaging form states that it records only a modality, and that no one in radiology is known to have seen it', () => {
    renderKind('imaging');
    const text = screen.getByText(/這張醫令只記錄檢查種類/).textContent ?? '';
    expect(text).toContain('沒有檢查部位、側別、臨床適應症與緊急程度');
    expect(text).toContain('下單後會記入放射科的系統');
    expect(text).toContain('放射科沒有作業畫面');
    expect(text).toContain('不代表已有人安排檢查');
    expect(text).not.toContain('不會傳送給放射科');
    const id = screen.getByLabelText('檢查種類（modality）').getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toContain('這張醫令只記錄檢查種類');
  });

  it('the lab form carries no such notice: its order is delivered and followed', () => {
    renderKind('lab');
    expect(screen.queryByText(/這張醫令只記錄/)).toBeNull();
    expect(screen.getByLabelText('檢驗代碼').getAttribute('aria-describedby')).toBeNull();
  });
});
