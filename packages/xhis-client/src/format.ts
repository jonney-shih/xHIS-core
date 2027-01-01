import type { OrderDetail } from './api/types.js';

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
