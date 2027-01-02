import type { Fulfilment, OrderDetail } from './api/types.js';

/** Display only: the ISO string stays the value of record (it is also the `<time>` element's `dateTime`). */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-TW', { hour12: false });
}

export function describeOrder(detail: OrderDetail): string {
  switch (detail.orderType) {
    case 'lab':
      return `檢驗　${detail.testCode}`;
    case 'imaging':
      return `影像　${detail.modality}`;
    case 'pharmacy':
      return `藥物　${detail.medicationCode}`;
  }
}

/**
 * One line saying where an order stands. Plain about what is not known:
 * "not received yet" is the normal first few seconds after placing, and
 * "status unknown" means the server could not say, not that nothing happened.
 *
 * "Received" means the order is in that department's record in the system,
 * not that anyone there has seen it: the encounter screen says so beside the
 * list (`RECEIVED_NOTE`), because no department has a screen yet.
 */
export function describeFulfilment(fulfilment: Fulfilment): string {
  if (!fulfilment.tracked) return '此類醫令尚未追蹤狀態';
  const { department, stage } = fulfilment;
  if (stage === 'unknown') return '狀態未知';
  if (stage === 'cancelled') return department === 'pharmacy' ? '狀態未知' : '已取消';
  if (stage === 'performed') return department === 'imaging' ? '已完成檢查，尚無報告' : '狀態未知';

  const when = fulfilment.completedAt !== undefined ? `（${formatTime(fulfilment.completedAt)}）` : '';
  switch (department) {
    case 'lab':
      if (stage === 'awaiting') return '已下單，檢驗科尚未收到';
      if (stage === 'received') return '檢驗科已收到，尚無報告';
      return `已出報告${when}${fulfilment.amended === true ? '，報告曾更正' : ''}`;
    case 'imaging':
      if (stage === 'awaiting') return '已下單，放射科尚未收到';
      if (stage === 'received') return '放射科已收到，尚未檢查';
      return `已出報告${when}${fulfilment.amended === true ? '，報告曾更正' : ''}`;
    case 'pharmacy':
      if (stage === 'awaiting') return '已開立，藥局尚未收到';
      if (stage === 'received') return '藥局已收到，尚未調劑';
      return `已調劑${when}`;
  }
}

/** Shown beside the order list whenever an order reads "received": what that word does and does not mean. */
export const RECEIVED_NOTE = '「已收到」只表示該科的系統裡已有這筆醫令。目前檢驗科、放射科與藥局都還沒有作業畫面，這不代表有人已經看到或處理。';
