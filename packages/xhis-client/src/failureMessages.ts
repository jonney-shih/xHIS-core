import type { ApiFailure } from './api/types.js';

/**
 * How a failure is presented. Two rules this file exists to keep:
 *
 * 1. The server's rejection reason is shown verbatim (`reasonCode`), next to
 *    any friendlier wording -- a clinician and a support engineer must be
 *    able to read the same code. Wording is ours; the code is the server's.
 * 2. `unknownOutcome` is true exactly when the request may have been
 *    committed without the client hearing about it (timeout, dropped
 *    connection, 5xx, an unreadable success). The screen must then say "not
 *    confirmed", never "failed" and never "placed".
 */
export interface FailureView {
  readonly title: string;
  readonly detail?: string;
  /** The server's own reason code, verbatim. */
  readonly reasonCode?: string;
  /** The order may exist even though we did not get a confirmation. A retry with the same order id is safe. */
  readonly unknownOutcome: boolean;
  /** The session is no longer valid: go back to sign-in. */
  readonly sessionEnded: boolean;
}

const KNOWN_REASONS: Readonly<Record<string, string>> = {
  EncounterNotFound: '找不到這筆就診。',
  EncounterNotCheckedIn: '這筆就診已不是「已報到」狀態，無法再開立醫令。',
};

export function describeFailure(failure: ApiFailure): FailureView {
  switch (failure.kind) {
    case 'unauthenticated':
      return { title: '登入已失效或憑證無效，請重新登入。', unknownOutcome: false, sessionEnded: true };
    case 'forbidden':
      return { title: '您的角色沒有權限執行這個操作。', unknownOutcome: false, sessionEnded: false };
    case 'not_found':
      return { title: '找不到這筆資料。', unknownOutcome: false, sessionEnded: false };
    case 'bad_request':
      return {
        title: '伺服器檢查後拒絕了送出的內容。',
        ...(failure.issues.length > 0 && { detail: failure.issues.map((i) => (i.path ? `${i.path}：${i.message}` : i.message)).join('；') }),
        unknownOutcome: false,
        sessionEnded: false,
      };
    case 'order_rejected':
      return {
        title: KNOWN_REASONS[failure.reason] ?? '伺服器拒絕了這張醫令，未開立。',
        reasonCode: failure.reason,
        unknownOutcome: false,
        sessionEnded: false,
      };
    case 'order_id_reused':
      return {
        title: '這個醫令編號已被用在內容不同的醫令上，這次沒有開立。',
        detail: '請先重新整理確認既有醫令，再重新開立。',
        unknownOutcome: false,
        sessionEnded: false,
      };
    case 'conflict':
      return {
        title: '同一時間有其他人更動了資料，這次沒有寫入。',
        detail: '可以再送出一次。',
        unknownOutcome: false,
        sessionEnded: false,
      };
    case 'server_error':
      return {
        title: '伺服器發生錯誤，無法確認醫令是否已開立。',
        detail: '再送出一次是安全的，不會重複開立同一張醫令。',
        unknownOutcome: true,
        sessionEnded: false,
      };
    case 'network':
      return {
        title: '無法連線到伺服器，無法確認醫令是否已開立。',
        detail: '再送出一次是安全的，不會重複開立同一張醫令。',
        unknownOutcome: true,
        sessionEnded: false,
      };
    case 'malformed_response':
      return {
        title: '伺服器的回應無法辨識，無法確認醫令是否已開立。',
        detail: '請重新整理確認既有醫令；再送出一次是安全的。',
        unknownOutcome: true,
        sessionEnded: false,
      };
  }
}
