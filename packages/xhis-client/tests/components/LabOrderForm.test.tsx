import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LabOrderForm } from '../../src/components/LabOrderForm.js';
import { bad, deferred, fakeApi, labOrder, ok } from '../support.js';
import type { PlaceOrderRequest, PlaceOrderSuccess } from '../../src/api/types.js';

function setup(placeOrder: ReturnType<typeof vi.fn>) {
  const onConfirmed = vi.fn();
  const onSessionEnded = vi.fn();
  let n = 0;
  render(
    <LabOrderForm
      api={fakeApi({ placeOrder })}
      encounterId="e1"
      onConfirmed={onConfirmed}
      onSessionEnded={onSessionEnded}
      makeOrderId={() => `ord-${++n}`}
    />,
  );
  return { onConfirmed, onSessionEnded };
}

function type(code: string) {
  fireEvent.change(screen.getByLabelText('檢驗代碼'), { target: { value: code } });
}
const form = () => screen.getByRole('form');

describe('LabOrderForm', () => {
  it('never shows an order as placed while the request is in flight', async () => {
    const pending = deferred<ReturnType<typeof ok<PlaceOrderSuccess>>>();
    const { onConfirmed } = setup(vi.fn(() => pending.promise));

    type('CBC');
    fireEvent.submit(form());

    expect(await screen.findByText('送出中，尚未確認。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '送出中…' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
    expect(onConfirmed).not.toHaveBeenCalled();

    pending.resolve(ok({ outcome: 'placed', order: labOrder('ord-1') }));
    expect((await screen.findByRole('status')).textContent).toContain('已開立：檢驗　CBC');
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('sends one request even if submitted twice before the first returns', async () => {
    const pending = deferred<ReturnType<typeof ok<PlaceOrderSuccess>>>();
    const placeOrder = vi.fn(() => pending.promise);
    setup(placeOrder);

    type('CBC');
    fireEvent.submit(form());
    fireEvent.submit(form());

    expect(placeOrder).toHaveBeenCalledTimes(1);
    pending.resolve(ok({ outcome: 'placed', order: labOrder('ord-1') }));
    await screen.findByRole('status');
  });

  it('sends the trimmed code with the order id, to the encounter it was opened for', async () => {
    const placeOrder = vi.fn(async () => ok<PlaceOrderSuccess>({ outcome: 'placed', order: labOrder('ord-1') }));
    setup(placeOrder);

    type('  CBC ');
    fireEvent.submit(form());
    await screen.findByRole('status');

    expect(placeOrder).toHaveBeenCalledWith('e1', { orderId: 'ord-1', detail: { orderType: 'lab', testCode: 'CBC' } });
  });

  it('a server rejection is shown with its reason code and is not shown as placed', async () => {
    const { onConfirmed } = setup(vi.fn(async () => bad({ kind: 'order_rejected', reason: 'EncounterNotCheckedIn' })));

    type('CBC');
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

    type('CBC');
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
      .mockResolvedValueOnce(ok<PlaceOrderSuccess>({ outcome: 'already-placed', order: labOrder('ord-1') }));
    const { onConfirmed } = setup(placeOrder);

    type('CBC');
    fireEvent.submit(form());
    await screen.findByRole('alert');
    fireEvent.submit(form());

    expect((await screen.findByRole('status')).textContent).toContain('此醫令先前已開立');
    expect(placeOrder.mock.calls[0]![1].orderId).toBe('ord-1');
    expect(placeOrder.mock.calls[1]![1].orderId).toBe('ord-1');
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('after the server confirmed an order, the next order gets a new id and an empty code', async () => {
    const placeOrder = vi.fn(async (_encounterId: string, _request: PlaceOrderRequest) =>
      ok<PlaceOrderSuccess>({ outcome: 'placed', order: labOrder('x') }),
    );
    setup(placeOrder);

    type('CBC');
    fireEvent.submit(form());
    await screen.findByRole('status');
    expect((screen.getByLabelText('檢驗代碼') as HTMLInputElement).value).toBe('');

    type('K');
    fireEvent.submit(form());
    await waitFor(() => expect(placeOrder).toHaveBeenCalledTimes(2));
    expect(placeOrder.mock.calls.map((c) => c[1].orderId)).toEqual(['ord-1', 'ord-2']);
  });

  it('does not call the server for an empty code', () => {
    const placeOrder = vi.fn();
    setup(placeOrder);

    fireEvent.submit(form());

    expect(screen.getByRole('alert').textContent).toBe('請輸入檢驗代碼。');
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('an invalid session is reported to the caller', async () => {
    const { onSessionEnded } = setup(vi.fn(async () => bad({ kind: 'unauthenticated' })));

    type('CBC');
    fireEvent.submit(form());

    await waitFor(() => expect(onSessionEnded).toHaveBeenCalledTimes(1));
  });
});
