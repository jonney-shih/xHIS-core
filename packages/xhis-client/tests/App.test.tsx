import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { ENCOUNTER, imagingOrder, labOrder, pharmacyOrder, routeFetch } from './support.js';

const WHO = { actorId: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] };
const PAGE = { total: 1, limit: 50, offset: 0, items: [ENCOUNTER] };

function connect(token = 'good-token') {
  fireEvent.change(screen.getByLabelText('憑證'), { target: { value: token } });
  fireEvent.click(screen.getByRole('button', { name: '連線' }));
}

describe('App', () => {
  it('shows only the sign-in form, and makes no request, until a token is given', () => {
    const { fetchImpl, calls } = routeFetch({});
    render(<App fetchImpl={fetchImpl} />);

    expect(screen.getByLabelText('憑證')).toBeTruthy();
    expect(screen.queryByText('已報到的就診')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('an invalid token stays on the sign-in form with a message, and nothing else is requested', async () => {
    const { fetchImpl, calls } = routeFetch({ 'GET /api/whoami': () => ({ status: 401, body: { error: { code: 'unauthenticated' } } }) });
    render(<App fetchImpl={fetchImpl} />);

    connect('bad-token');

    expect((await screen.findByRole('alert')).textContent).toContain('登入已失效或憑證無效');
    expect(screen.getByLabelText('憑證')).toBeTruthy();
    expect(calls.map((c) => c.url)).toEqual(['/api/whoami']);
  });

  it('signs in, lists encounters, and places a lab order end to end', async () => {
    let placed = false;
    const { fetchImpl, calls } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: WHO }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 200, body: PAGE }),
      'GET /api/encounters/e1': () => ({
        status: 200,
        body: { encounter: ENCOUNTER, soapNotes: [], orders: placed ? [labOrder('server-order', 'CBC')] : [] },
      }),
      'POST /api/encounters/e1/orders': () => {
        placed = true;
        return { status: 201, body: { outcome: 'placed', order: labOrder('server-order', 'CBC') } };
      },
    });
    render(<App fetchImpl={fetchImpl} />);

    connect();
    expect(await screen.findByText('Dr. Lin（physician）')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: /病人 p1/ }));
    await screen.findByText('尚無醫令。');
    fireEvent.change(screen.getByLabelText('檢驗代碼'), { target: { value: 'CBC' } });
    fireEvent.submit(screen.getByRole('form', { name: '開立檢驗醫令' }));

    expect((await screen.findByRole('status')).textContent).toContain('已開立：檢驗　CBC');
    // Query inside the retry: the element after the heading is replaced (<p> -> <ul>) once the re-read lands.
    await waitFor(() => {
      const existing = screen.getByRole('heading', { name: '既有醫令' }).nextElementSibling as HTMLElement;
      expect(within(existing).getByText(/檢驗\s+CBC/)).toBeTruthy();
    });
    expect(screen.getByRole('status').textContent).toContain('已開立：檢驗'); // and the confirmation is still there after the re-read

    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/encounters/e1/orders');
    expect(post.headers['authorization']).toBe('Bearer good-token');
    expect(Object.keys(post.body as object).sort()).toEqual(['detail', 'orderId']);
    expect((post.body as { detail: unknown }).detail).toEqual({ orderType: 'lab', testCode: 'CBC' });
  });

  it('places an imaging order end to end, sending the modality and nothing about who is ordering', async () => {
    let placed = false;
    const { fetchImpl, calls } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: WHO }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 200, body: PAGE }),
      'GET /api/encounters/e1': () => ({
        status: 200,
        body: { encounter: ENCOUNTER, soapNotes: [], orders: placed ? [imagingOrder('server-img', 'CT')] : [] },
      }),
      'POST /api/encounters/e1/orders': () => {
        placed = true;
        return { status: 201, body: { outcome: 'placed', order: imagingOrder('server-img', 'CT') } };
      },
    });
    render(<App fetchImpl={fetchImpl} />);

    connect();
    fireEvent.click(await screen.findByRole('button', { name: /病人 p1/ }));
    await screen.findByText('尚無醫令。');
    fireEvent.change(screen.getByLabelText('檢查種類（modality）'), { target: { value: 'CT' } });
    fireEvent.submit(screen.getByRole('form', { name: '開立影像醫令' }));

    expect((await screen.findByRole('status')).textContent).toContain('已開立：影像');
    await waitFor(() => {
      const existing = screen.getByRole('heading', { name: '既有醫令' }).nextElementSibling as HTMLElement;
      expect(within(existing).getByText(/影像\s+CT/)).toBeTruthy();
    });

    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ orderId: (post.body as { orderId: string }).orderId, detail: { orderType: 'imaging', modality: 'CT' } });
    expect(Object.keys(post.body as object).sort()).toEqual(['detail', 'orderId']);
  });

  it('places a pharmacy order end to end, sending only the medication code and nothing about who is ordering', async () => {
    let placed = false;
    const { fetchImpl, calls } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: WHO }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 200, body: PAGE }),
      'GET /api/encounters/e1': () => ({
        status: 200,
        body: {
          encounter: ENCOUNTER,
          soapNotes: [],
          orders: placed ? [{ ...pharmacyOrder('server-rx', 'AMOX500'), fulfilment: { tracked: true, department: 'pharmacy', stage: 'awaiting' } }] : [],
        },
      }),
      'POST /api/encounters/e1/orders': () => {
        placed = true;
        return { status: 201, body: { outcome: 'placed', order: pharmacyOrder('server-rx', 'AMOX500') } };
      },
    });
    render(<App fetchImpl={fetchImpl} />);

    connect();
    fireEvent.click(await screen.findByRole('button', { name: /病人 p1/ }));
    await screen.findByText('尚無醫令。');
    // Before anything is sent, the form already says what it does not do.
    expect(screen.getByText(/不會檢查過敏或藥物交互作用/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('藥品代碼'), { target: { value: 'AMOX500' } });
    fireEvent.submit(screen.getByRole('form', { name: '開立藥物醫令' }));

    expect((await screen.findByRole('status')).textContent).toContain('已開立：藥物');
    await waitFor(() => {
      const existing = screen.getByRole('heading', { name: '既有醫令' }).nextElementSibling as HTMLElement;
      expect(within(existing).getByText(/藥物\s+AMOX500/)).toBeTruthy();
      expect(within(existing).getByText('已開立，藥局尚未收到')).toBeTruthy();
    });

    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      orderId: (post.body as { orderId: string }).orderId,
      detail: { orderType: 'pharmacy', medicationCode: 'AMOX500' },
    });
    expect(Object.keys(post.body as object).sort()).toEqual(['detail', 'orderId']);
  });

  it('a 401 after sign-in returns to the sign-in form', async () => {
    const { fetchImpl } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: WHO }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 401, body: { error: { code: 'unauthenticated' } } }),
    });
    render(<App fetchImpl={fetchImpl} />);

    connect();

    // The gate is on screen while connecting too, so wait for the message that only the ended session leaves.
    expect(await screen.findByText('登入已失效，請重新登入。')).toBeTruthy();
    expect(screen.getByLabelText('憑證')).toBeTruthy();
    expect(screen.queryByText('已報到的就診')).toBeNull();
  });

  it('signing out forgets the token: the sign-in form is back and the old token is not reused', async () => {
    const { fetchImpl, calls } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: WHO }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 200, body: PAGE }),
    });
    render(<App fetchImpl={fetchImpl} />);
    connect();
    await screen.findByText('已報到的就診');

    fireEvent.click(screen.getByRole('button', { name: '登出' }));

    expect(screen.getByLabelText('憑證')).toBeTruthy();
    expect((screen.getByLabelText('憑證') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('已報到的就診')).toBeNull();

    // Signing in again with a different token sends that token, not the old one.
    const before = calls.length;
    connect('second-token');
    await screen.findByText('已報到的就診');
    expect(calls.slice(before).every((c) => c.headers['authorization'] === 'Bearer second-token')).toBe(true);
  });

  it('warns when the account has no roles', async () => {
    const { fetchImpl } = routeFetch({
      'GET /api/whoami': () => ({ status: 200, body: { ...WHO, roles: [] } }),
      'GET /api/encounters?status=checked-in&limit=50': () => ({ status: 403, body: { error: { code: 'forbidden' } } }),
    });
    render(<App fetchImpl={fetchImpl} />);
    connect();

    await screen.findByText('這個帳號沒有任何角色，伺服器會拒絕讀取與開單。');
    await waitFor(() => expect(screen.getAllByRole('alert').some((a) => a.textContent === '您的角色沒有權限執行這個操作。')).toBe(true));
  });
});
