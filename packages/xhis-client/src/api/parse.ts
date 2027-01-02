import type { Encounter, EncounterDetail, EncounterPage, Fulfilment, LabStage, Order, OrderDetail, OrderView, PlaceOrderSuccess, Whoami } from './types.js';

/**
 * Response validation. A JSON body is `unknown` until one of these says
 * otherwise, and every one returns `undefined` rather than guessing: the
 * screens must never render a clinical record built from a body that did not
 * match the contract.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function parseWhoami(value: unknown): Whoami | undefined {
  if (!isRecord(value)) return undefined;
  const actorId = nonEmptyStr(value['actorId']);
  const roles = value['roles'];
  const displayName = value['displayName'];
  if (actorId === undefined || !Array.isArray(roles) || !roles.every((r) => typeof r === 'string')) return undefined;
  if (displayName !== null && typeof displayName !== 'string') return undefined;
  return { actorId, displayName, roles: roles as string[] };
}

export function parseEncounter(value: unknown): Encounter | undefined {
  if (!isRecord(value)) return undefined;
  const encounterId = nonEmptyStr(value['encounterId']);
  const patientId = nonEmptyStr(value['patientId']);
  const checkedInAt = nonEmptyStr(value['checkedInAt']);
  const status = value['status'];
  if (encounterId === undefined || patientId === undefined || checkedInAt === undefined) return undefined;
  if (status !== 'checked-in' && status !== 'completed') return undefined;
  const completedAt = str(value['completedAt']);
  return { encounterId, patientId, status, checkedInAt, ...(completedAt !== undefined && { completedAt }) };
}

export function parseOrderDetail(value: unknown): OrderDetail | undefined {
  if (!isRecord(value)) return undefined;
  switch (value['orderType']) {
    case 'lab': {
      const testCode = nonEmptyStr(value['testCode']);
      return testCode === undefined ? undefined : { orderType: 'lab', testCode };
    }
    case 'imaging': {
      const modality = nonEmptyStr(value['modality']);
      return modality === undefined ? undefined : { orderType: 'imaging', modality };
    }
    case 'pharmacy': {
      const medicationCode = nonEmptyStr(value['medicationCode']);
      return medicationCode === undefined ? undefined : { orderType: 'pharmacy', medicationCode };
    }
    default:
      return undefined;
  }
}

export function parseOrder(value: unknown): Order | undefined {
  if (!isRecord(value)) return undefined;
  const orderId = nonEmptyStr(value['orderId']);
  const encounterId = nonEmptyStr(value['encounterId']);
  const placedAt = nonEmptyStr(value['placedAt']);
  const detail = parseOrderDetail(value['detail']);
  if (orderId === undefined || encounterId === undefined || placedAt === undefined || detail === undefined) return undefined;
  return { orderId, encounterId, detail, placedAt };
}

const LAB_STAGES: readonly LabStage[] = ['awaiting-lab', 'received', 'resulted', 'cancelled', 'unknown'];

/**
 * Never fails and never guesses upward. A missing, malformed or unfamiliar
 * status (an older server, a newer stage this client does not know) becomes
 * "unknown", the one answer that cannot send a physician the wrong way:
 * not "awaiting" (which invites reordering a test that was delivered) and
 * not "received" (which invites waiting for one that was not).
 */
export function parseFulfilment(value: unknown): Fulfilment {
  const unknown: Fulfilment = { tracked: true, stage: 'unknown' };
  if (!isRecord(value)) return unknown;
  if (value['tracked'] === false) return { tracked: false };
  if (value['tracked'] !== true) return unknown;
  const stage = LAB_STAGES.find((candidate) => candidate === value['stage']);
  if (stage === undefined) return unknown;
  const resultedAt = nonEmptyStr(value['resultedAt']);
  return {
    tracked: true,
    stage,
    ...(resultedAt !== undefined && { resultedAt }),
    ...(value['amended'] === true && { amended: true }),
  };
}

export function parseOrderView(value: unknown): OrderView | undefined {
  const order = parseOrder(value);
  if (order === undefined || !isRecord(value)) return undefined;
  return { ...order, fulfilment: parseFulfilment(value['fulfilment']) };
}

function parseAll<T>(values: unknown, parseOne: (v: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const out: T[] = [];
  for (const v of values) {
    const parsed = parseOne(v);
    if (parsed === undefined) return undefined; // one bad record spoils the page: do not show a partial list as if it were whole
    out.push(parsed);
  }
  return out;
}

export function parseEncounterPage(value: unknown): EncounterPage | undefined {
  if (!isRecord(value)) return undefined;
  const total = count(value['total']);
  const limit = count(value['limit']);
  const offset = count(value['offset']);
  const items = parseAll(value['items'], parseEncounter);
  if (total === undefined || limit === undefined || offset === undefined || items === undefined) return undefined;
  return { total, limit, offset, items };
}

export function parseEncounterDetail(value: unknown): EncounterDetail | undefined {
  if (!isRecord(value)) return undefined;
  const encounter = parseEncounter(value['encounter']);
  const orders = parseAll(value['orders'], parseOrderView);
  if (encounter === undefined || orders === undefined) return undefined;
  return { encounter, orders };
}

export function parsePlaceOrderSuccess(value: unknown): PlaceOrderSuccess | undefined {
  if (!isRecord(value)) return undefined;
  const outcome = value['outcome'];
  const order = parseOrder(value['order']);
  if ((outcome !== 'placed' && outcome !== 'already-placed') || order === undefined) return undefined;
  return { outcome, order };
}

/** The server's error envelope: `{ error: { code, reason?, issues? } }`. */
export function parseErrorEnvelope(value: unknown): {
  code?: string;
  reason?: string;
  issues: { path: string; message: string }[];
} {
  const error = isRecord(value) && isRecord(value['error']) ? value['error'] : {};
  const issues: { path: string; message: string }[] = [];
  if (Array.isArray(error['issues'])) {
    for (const issue of error['issues']) {
      if (isRecord(issue)) issues.push({ path: str(issue['path']) ?? '', message: str(issue['message']) ?? '' });
    }
  }
  const code = nonEmptyStr(error['code']);
  const reason = nonEmptyStr(error['reason']);
  return { ...(code !== undefined && { code }), ...(reason !== undefined && { reason }), issues };
}
