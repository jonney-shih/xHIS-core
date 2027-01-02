import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlaceOrderSuccess } from '../../src/api/types.js';
import { EncounterDetail } from '../../src/components/EncounterDetail.js';
import { bad, COMPLETED, deferred, detailOf, ENCOUNTER, fakeApi, imagingOrder, labOrder, ok, pharmacyOrder, viewOf } from '../support.js';

describe('EncounterDetail', () => {
  it('lists the orders the server holds', async () => {
    const api = fakeApi({ getEncounter: vi.fn(async () => ok(detailOf(ENCOUNTER, [labOrder('o1', 'CBC'), labOrder('o2', 'K')]))) });
    render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={vi.fn()} />);

    expect(await screen.findByText(/檢驗\s+CBC/)).toBeTruthy();
    expect(screen.getByText(/檢驗\s+K/)).toBeTruthy();
  });

  it('a new order appears only because the encounter was re-read after the server confirmed it', async () => {
    const getEncounter = vi
      .fn()
      .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [])))
      .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [labOrder('server-id', 'FROM-SERVER')])));
    // The placeOrder answer deliberately differs from what the re-read returns: the list shows the re-read.
    const placeOrder = vi.fn(async () => ok<PlaceOrderSuccess>({ outcome: 'placed', order: labOrder('server-id', 'FROM-SERVER') }));
    render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder })} encounterId="e1" onSessionEnded={vi.fn()} />);

    await screen.findByText('尚無醫令。');
    fireEvent.change(screen.getByLabelText('檢驗代碼'), { target: { value: 'FROM-SERVER' } });
    fireEvent.submit(screen.getByRole('form', { name: '開立檢驗醫令' }));

    await waitFor(() => expect(getEncounter).toHaveBeenCalledTimes(2));
    expect((await screen.findAllByText(/檢驗\s+FROM-SERVER/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('尚無醫令。')).toBeNull();
  });

  it('a rejected order does not trigger a re-read and does not appear in the list', async () => {
    const getEncounter = vi.fn(async () => ok(detailOf(ENCOUNTER, [])));
    const placeOrder = vi.fn(async () => bad({ kind: 'order_rejected', reason: 'EncounterNotCheckedIn' }));
    render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder })} encounterId="e1" onSessionEnded={vi.fn()} />);

    await screen.findByText('尚無醫令。');
    fireEvent.change(screen.getByLabelText('檢驗代碼'), { target: { value: 'CBC' } });
    fireEvent.submit(screen.getByRole('form', { name: '開立檢驗醫令' }));

    await screen.findByRole('alert');
    expect(getEncounter).toHaveBeenCalledTimes(1);
    expect(screen.getByText('尚無醫令。')).toBeTruthy();
  });

  describe('lab, imaging and pharmacy forms share the screen', () => {
    it('offers all three for a checked-in encounter', async () => {
      const api = fakeApi({ getEncounter: vi.fn(async () => ok(detailOf(ENCOUNTER))) });
      render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={vi.fn()} />);

      expect(await screen.findByRole('form', { name: '開立檢驗醫令' })).toBeTruthy();
      expect(screen.getByRole('form', { name: '開立影像醫令' })).toBeTruthy();
      expect(screen.getByRole('form', { name: '開立藥物醫令' })).toBeTruthy();
    });

    it('placing a pharmacy order leaves half-typed lab and imaging drafts untouched, and says it is not followed', async () => {
      const getEncounter = vi
        .fn()
        .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [])))
        .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [viewOf(pharmacyOrder('rx-1', 'AMOX500'), { tracked: true, department: 'pharmacy', stage: 'awaiting' })])));
      const placeOrder = vi.fn(async () => ok<PlaceOrderSuccess>({ outcome: 'placed', order: pharmacyOrder('rx-1', 'AMOX500') }));
      render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder })} encounterId="e1" onSessionEnded={vi.fn()} />);

      await screen.findByText('尚無醫令。');
      const lab = screen.getByLabelText('檢驗代碼') as HTMLInputElement;
      const imaging = screen.getByLabelText('檢查種類（modality）') as HTMLInputElement;
      fireEvent.change(lab, { target: { value: 'HALF-LAB' } });
      fireEvent.change(imaging, { target: { value: 'HALF-CT' } });

      fireEvent.change(screen.getByLabelText('藥品代碼'), { target: { value: 'AMOX500' } });
      fireEvent.submit(screen.getByRole('form', { name: '開立藥物醫令' }));
      await waitFor(() => expect(getEncounter).toHaveBeenCalledTimes(2));

      expect(await screen.findByTestId('fulfilment-rx-1')).toBeTruthy();
      expect(screen.getByTestId('fulfilment-rx-1').textContent).toContain('已開立，藥局尚未收到');
      expect(screen.getByLabelText('檢驗代碼')).toBe(lab);
      expect(lab.value).toBe('HALF-LAB');
      expect(screen.getByLabelText('檢查種類（modality）')).toBe(imaging);
      expect(imaging.value).toBe('HALF-CT');
      // The confirmation is in the pharmacy form only.
      expect(screen.getAllByRole('status')).toHaveLength(1);
    });

    it('placing an imaging order lists it from the server and leaves a half-typed lab order untouched', async () => {
      const reread = deferred<ReturnType<typeof ok<ReturnType<typeof detailOf>>>>();
      const getEncounter = vi.fn().mockResolvedValueOnce(ok(detailOf(ENCOUNTER, []))).mockReturnValueOnce(reread.promise);
      const placeOrder = vi.fn(async () => ok<PlaceOrderSuccess>({ outcome: 'placed', order: imagingOrder('img-1', 'CT') }));
      render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder })} encounterId="e1" onSessionEnded={vi.fn()} />);

      await screen.findByText('尚無醫令。');
      const labInput = screen.getByLabelText('檢驗代碼');
      fireEvent.change(labInput, { target: { value: 'HALF-TYPED' } });

      fireEvent.change(screen.getByLabelText('檢查種類（modality）'), { target: { value: 'CT' } });
      fireEvent.submit(screen.getByRole('form', { name: '開立影像醫令' }));
      await waitFor(() => expect(getEncounter).toHaveBeenCalledTimes(2));

      // While the re-read is in flight, and after it lands, the lab draft is the same input with the same text.
      expect(screen.getByLabelText('檢驗代碼')).toBe(labInput);
      expect((labInput as HTMLInputElement).value).toBe('HALF-TYPED');
      await act(async () => {
        reread.resolve(ok(detailOf(ENCOUNTER, [imagingOrder('img-1', 'CT')])));
      });

      expect(screen.getAllByText(/影像\s+CT/).length).toBeGreaterThan(0);
      expect(screen.getByLabelText('檢驗代碼')).toBe(labInput);
      expect((labInput as HTMLInputElement).value).toBe('HALF-TYPED');
      // The imaging confirmation is in the imaging form only.
      expect(screen.getAllByRole('status')).toHaveLength(1);
    });

    it('the lab, imaging and pharmacy forms each keep their own order id', async () => {
      const getEncounter = vi.fn(async () => ok(detailOf(ENCOUNTER, [])));
      const placeOrder = vi.fn(async (_id: string, request: { orderId: string }) =>
        bad<PlaceOrderSuccess>({ kind: 'network' }) as ReturnType<typeof bad>,
      );
      render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder: placeOrder as never })} encounterId="e1" onSessionEnded={vi.fn()} />);

      await screen.findByText('尚無醫令。');
      fireEvent.change(screen.getByLabelText('檢驗代碼'), { target: { value: 'CBC' } });
      fireEvent.change(screen.getByLabelText('檢查種類（modality）'), { target: { value: 'CT' } });
      fireEvent.change(screen.getByLabelText('藥品代碼'), { target: { value: 'AMOX500' } });
      fireEvent.submit(screen.getByRole('form', { name: '開立檢驗醫令' }));
      fireEvent.submit(screen.getByRole('form', { name: '開立影像醫令' }));
      fireEvent.submit(screen.getByRole('form', { name: '開立藥物醫令' }));
      await waitFor(() => expect(placeOrder).toHaveBeenCalledTimes(3));

      const ids = placeOrder.mock.calls.map((call) => call[1].orderId);
      expect(new Set(ids).size).toBe(3);
    });
  });

  it('offers no order form for a completed encounter', async () => {
    const api = fakeApi({ getEncounter: vi.fn(async () => ok(detailOf(COMPLETED))) });
    render(<EncounterDetail api={api} encounterId="e2" onSessionEnded={vi.fn()} />);

    expect(await screen.findByText('這筆就診已完成，無法再開立醫令。')).toBeTruthy();
    expect(screen.queryByRole('form', { name: '開立檢驗醫令' })).toBeNull();
    expect(screen.queryByRole('form', { name: '開立影像醫令' })).toBeNull();
    expect(screen.queryByRole('form', { name: '開立藥物醫令' })).toBeNull();
  });

  it('shows a load failure and offers no form', async () => {
    const api = fakeApi({ getEncounter: vi.fn(async () => bad({ kind: 'not_found' })) });
    render(<EncounterDetail api={api} encounterId="nope" onSessionEnded={vi.fn()} />);

    expect((await screen.findByRole('alert')).textContent).toBe('找不到這筆資料。');
    expect(screen.queryByRole('form', { name: '開立檢驗醫令' })).toBeNull();
  });

  it('reports an invalid session once', async () => {
    const onSessionEnded = vi.fn();
    const api = fakeApi({ getEncounter: vi.fn(async () => bad({ kind: 'unauthenticated' })) });
    render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={onSessionEnded} />);

    await waitFor(() => expect(onSessionEnded).toHaveBeenCalledTimes(1));
  });

  describe('the re-read that follows a confirmed order', () => {
    function setup(reread: ReturnType<typeof getEncounterSecond>) {
      const getEncounter = vi.fn().mockResolvedValueOnce(ok(detailOf(ENCOUNTER, []))).mockReturnValueOnce(reread);
      const placeOrder = vi.fn(async () => ok<PlaceOrderSuccess>({ outcome: 'placed', order: labOrder('o1', 'CBC') }));
      render(<EncounterDetail api={fakeApi({ getEncounter, placeOrder })} encounterId="e1" onSessionEnded={vi.fn()} />);
      return { getEncounter };
    }
    const getEncounterSecond = () => new Promise<ReturnType<typeof ok<ReturnType<typeof detailOf>>> | ReturnType<typeof bad>>(() => undefined);

    async function placeCbc() {
      await screen.findByText('尚無醫令。');
      const input = screen.getByLabelText('檢驗代碼');
      fireEvent.change(input, { target: { value: 'CBC' } });
      fireEvent.submit(screen.getByRole('form', { name: '開立檢驗醫令' }));
      expect((await screen.findByRole('status')).textContent).toContain('已開立：檢驗');
      return input;
    }

    it('keeps the confirmation and the very same form on screen while the encounter is re-read', async () => {
      const reread = deferred<ReturnType<typeof ok<ReturnType<typeof detailOf>>>>();
      const { getEncounter } = setup(reread.promise as never);

      const input = await placeCbc();

      // The re-read is issued by an effect that runs after the confirmation is committed, so wait for it;
      // from then on it is held in flight by the test and nothing below depends on timing.
      await waitFor(() => expect(getEncounter).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('status').textContent).toContain('已開立：檢驗');
      expect(screen.getByLabelText('檢驗代碼')).toBe(input); // same DOM node: the form was not torn down and rebuilt
      expect(screen.getByText('尚無醫令。')).toBeTruthy(); // the list is still the server's last answer, not our guess

      await act(async () => {
        reread.resolve(ok(detailOf(ENCOUNTER, [labOrder('o1', 'CBC')])));
      });

      expect(screen.getByRole('status').textContent).toContain('已開立：檢驗');
      expect(screen.getByLabelText('檢驗代碼')).toBe(input);
      expect(screen.queryByText('尚無醫令。')).toBeNull();
      expect(screen.getAllByText(/檢驗\s+CBC/).length).toBeGreaterThan(0);
    });

    it('if the re-read fails, keeps the form and the last list but says the list may be out of date', async () => {
      const reread = deferred<ReturnType<typeof bad>>();
      setup(reread.promise as never);

      await placeCbc();
      await act(async () => {
        reread.resolve(bad({ kind: 'network' }));
      });

      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('無法重新整理，下列醫令可能不是最新的'));
      expect(screen.getByRole('status').textContent).toContain('已開立：檢驗'); // the order was confirmed by the server; that stands
      expect(screen.getByLabelText('檢驗代碼')).toBeTruthy();
      expect(screen.getByText('尚無醫令。')).toBeTruthy();
    });
  });

  it('switching to another encounter drops the previous encounter at once instead of showing it while the new one loads', async () => {
    const getEncounter = vi.fn((id: string) =>
      id === 'e1'
        ? Promise.resolve(ok(detailOf({ ...ENCOUNTER, patientId: 'PREVIOUS-PATIENT' })))
        : new Promise<never>(() => undefined),
    );
    const api = fakeApi({ getEncounter });
    const { rerender } = render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={vi.fn()} />);
    await screen.findByText(/PREVIOUS-PATIENT/);

    rerender(<EncounterDetail api={api} encounterId="e3" onSessionEnded={vi.fn()} />);

    expect(screen.queryByText(/PREVIOUS-PATIENT/)).toBeNull();
    expect(screen.queryByRole('form', { name: '開立檢驗醫令' })).toBeNull();
    expect(screen.getByText('載入中…')).toBeTruthy();
  });

  it('a slow response for a previous encounter cannot overwrite the current one', async () => {
    let releaseFirst!: () => void;
    const first = new Promise<ReturnType<typeof ok<ReturnType<typeof detailOf>>>>((resolve) => {
      releaseFirst = () => resolve(ok(detailOf({ ...ENCOUNTER, encounterId: 'e1', patientId: 'OLD-PATIENT' })));
    });
    const getEncounter = vi.fn((id: string) =>
      id === 'e1' ? first : Promise.resolve(ok(detailOf({ ...ENCOUNTER, encounterId: 'e3', patientId: 'NEW-PATIENT' }))),
    );
    const api = fakeApi({ getEncounter });
    const { rerender } = render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={vi.fn()} />);
    rerender(<EncounterDetail api={api} encounterId="e3" onSessionEnded={vi.fn()} />);

    await screen.findByText(/NEW-PATIENT/);
    // Let the stale response arrive and React apply whatever it is going to apply.
    await act(async () => {
      releaseFirst();
    });

    expect(screen.queryByText(/OLD-PATIENT/)).toBeNull();
    expect(screen.getByText(/NEW-PATIENT/)).toBeTruthy();
  });

  describe('where an order stands', () => {
    const load = (orders: ReturnType<typeof viewOf>[]) =>
      fakeApi({ getEncounter: vi.fn(async () => ok(detailOf(ENCOUNTER, orders))) });
    const render_ = (api: ReturnType<typeof fakeApi>) => render(<EncounterDetail api={api} encounterId="e1" onSessionEnded={vi.fn()} />);

    it('shows each order with the status the server gave it', async () => {
      render_(
        load([
          viewOf(labOrder('o1', 'CBC'), { tracked: true, department: 'lab', stage: 'awaiting' }),
          viewOf(labOrder('o2', 'K'), { tracked: true, department: 'lab', stage: 'received' }),
          viewOf(labOrder('o3', 'CRP'), { tracked: true, department: 'lab', stage: 'completed', completedAt: '2026-07-20T10:00:00.000Z', amended: true }),
          viewOf(imagingOrder('o4', 'CT'), { tracked: false }),
        ]),
      );

      expect((await screen.findByTestId('fulfilment-o1')).textContent).toContain('已下單，檢驗科尚未收到');
      expect(screen.getByTestId('fulfilment-o2').textContent).toContain('檢驗科已收到，尚無報告');
      expect(screen.getByTestId('fulfilment-o3').textContent).toContain('已出報告');
      expect(screen.getByTestId('fulfilment-o3').textContent).toContain('報告曾更正');
      expect(screen.getByTestId('fulfilment-o4').textContent).toContain('此類醫令尚未追蹤狀態');
    });

    it('follows an imaging order and a pharmacy order as well, each in its own words', async () => {
      render_(
        load([
          viewOf(imagingOrder('i1', 'CT'), { tracked: true, department: 'imaging', stage: 'awaiting' }),
          viewOf(imagingOrder('i2', 'MR'), { tracked: true, department: 'imaging', stage: 'performed' }),
          viewOf(imagingOrder('i3', 'US'), { tracked: true, department: 'imaging', stage: 'completed', amended: true }),
          viewOf(pharmacyOrder('p1', 'AMOX500'), { tracked: true, department: 'pharmacy', stage: 'received' }),
          viewOf(pharmacyOrder('p2', 'PARA500'), { tracked: true, department: 'pharmacy', stage: 'completed' }),
        ]),
      );

      expect((await screen.findByTestId('fulfilment-i1')).textContent).toContain('已下單，放射科尚未收到');
      expect(screen.getByTestId('fulfilment-i2').textContent).toContain('已完成檢查，尚無報告');
      expect(screen.getByTestId('fulfilment-i3').textContent).toContain('報告曾更正');
      expect(screen.getByTestId('fulfilment-p1').textContent).toContain('藥局已收到，尚未調劑');
      expect(screen.getByTestId('fulfilment-p2').textContent).toContain('已調劑');
    });

    it('says, beside the list, that "received" does not mean anyone has seen the order -- only when something reads received', async () => {
      const { unmount } = render_(load([viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'received' })]));
      expect((await screen.findByTestId('received-note')).textContent).toContain('不代表有人已經看到或處理');
      unmount();

      render_(
        load([
          viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'awaiting' }),
          viewOf(pharmacyOrder('p1'), { tracked: true, department: 'pharmacy', stage: 'unknown' }),
        ]),
      );
      await screen.findByTestId('fulfilment-o1');
      expect(screen.queryByTestId('received-note')).toBeNull();
    });

    it('an order whose status the server could not read says unknown, not waiting', async () => {
      render_(load([viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'unknown' })]));
      const text = (await screen.findByTestId('fulfilment-o1')).textContent ?? '';
      expect(text).toContain('狀態未知');
      expect(text).not.toContain('尚未收到');
    });

    it('re-reads on demand and shows the newer status, because a status changes while the screen is open', async () => {
      const getEncounter = vi
        .fn()
        .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'awaiting' })])))
        .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'received' })])));
      render_(fakeApi({ getEncounter }));

      expect((await screen.findByTestId('fulfilment-o1')).textContent).toContain('尚未收到');
      fireEvent.click(screen.getByRole('button', { name: '重新整理狀態' }));

      await waitFor(() => expect(screen.getByTestId('fulfilment-o1').textContent).toContain('檢驗科已收到'));
      expect(getEncounter).toHaveBeenCalledTimes(2);
    });

    it('a failed re-read keeps the last status on screen but says it may be out of date', async () => {
      const getEncounter = vi
        .fn()
        .mockResolvedValueOnce(ok(detailOf(ENCOUNTER, [viewOf(labOrder('o1'), { tracked: true, department: 'lab', stage: 'received' })])))
        .mockResolvedValueOnce(bad({ kind: 'network' }));
      render_(fakeApi({ getEncounter }));

      await screen.findByTestId('fulfilment-o1');
      fireEvent.click(screen.getByRole('button', { name: '重新整理狀態' }));

      expect((await screen.findByRole('alert')).textContent).toContain('可能不是最新的');
      expect(screen.getByTestId('fulfilment-o1').textContent).toContain('檢驗科已收到');
    });
  });
});
