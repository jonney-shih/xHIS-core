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
 */
export function describeFulfilment(fulfilment: Fulfilment): string {
  if (!fulfilment.tracked) return '此類醫令尚未追蹤狀態';
  switch (fulfilment.stage) {
    case 'awaiting-lab':
      return '已下單，檢驗科尚未收到';
    case 'received':
      return '檢驗科已收到，尚無報告';
    case 'resulted': {
      const when = fulfilment.resultedAt !== undefined ? `（${formatTime(fulfilment.resultedAt)}）` : '';
      return `已出報告${when}${fulfilment.amended === true ? '，報告曾更正' : ''}`;
    }
    case 'cancelled':
      return '已取消';
    case 'unknown':
      return '狀態未知';
  }
}
