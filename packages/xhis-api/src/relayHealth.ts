import type { RelayOutcome } from './relayLoop.js';

/**
 * How each department's relay is doing, for `/readyz` and for an operator.
 *
 * Why this exists: a relay that cannot make progress (its cursor cannot be
 * saved, its stream cannot be read, the database is unreachable for it only)
 * leaves every new order showing "awaiting" on the physician's screen,
 * which is indistinguishable from "just slow" and invites re-ordering
 * something that may in fact be delivered. So the time since the relay last
 * got through a pass is the lag metric, and past a threshold the instance
 * stops claiming to be ready.
 *
 * What counts as healthy: a pass that finished (even one with nothing to do,
 * or with a refused order -- that is a data problem the log names), and a
 * pass that lost a race to another instance (somebody else is advancing the
 * cursor; this instance is not stuck). Only a failure is unhealthy.
 *
 * What this does not measure: how old the oldest undelivered order is. That
 * needs the commit timestamps; the time since the last good pass plus
 * `caughtUp` is what a pass can honestly say.
 */
export type RelayState = 'starting' | 'ok' | 'stale';

export interface RelayStatus {
  /** `starting`: no good pass yet and still within the allowance; `stale`: past it. */
  readonly state: RelayState;
  /** Seconds since the last good pass (since start while `starting`). */
  readonly secondsSinceOk: number;
  /** Failed passes in a row, ending now; a lost race or a good pass resets it. */
  readonly consecutiveErrors: number;
  /** False when the last good pass stopped at its batch limit with more left to do; null before any. */
  readonly caughtUp: boolean | null;
  /** Orders a department refused since this process started (skipped, never retried). */
  readonly refusedOrders: number;
}

export interface RelayHealth {
  record(name: string, outcome: RelayOutcome): void;
  status(): Readonly<Record<string, RelayStatus>>;
  /** Names judged stale. Always empty when no threshold was given. */
  stale(): readonly string[];
}

export interface RelayHealthOptions {
  readonly names: readonly string[];
  readonly clock: () => Date;
  /** Past this without a good pass a relay is `stale`. Omitted: lag is reported, never judged. */
  readonly staleAfterMs?: number;
}

interface Tracked {
  lastOkAt: number | undefined;
  consecutiveErrors: number;
  caughtUp: boolean | null;
  refusedOrders: number;
}

export function createRelayHealth(options: RelayHealthOptions): RelayHealth {
  const startedAt = options.clock().getTime();
  const tracked = new Map<string, Tracked>(
    options.names.map((name) => [name, { lastOkAt: undefined, consecutiveErrors: 0, caughtUp: null, refusedOrders: 0 }]),
  );

  const statusOf = (entry: Tracked, now: number): RelayStatus => {
    const sinceMs = now - (entry.lastOkAt ?? startedAt);
    const state: RelayState =
      options.staleAfterMs !== undefined && sinceMs > options.staleAfterMs
        ? 'stale'
        : entry.lastOkAt === undefined
          ? 'starting'
          : 'ok';
    return {
      state,
      secondsSinceOk: Math.max(0, Math.floor(sinceMs / 1000)),
      consecutiveErrors: entry.consecutiveErrors,
      caughtUp: entry.caughtUp,
      refusedOrders: entry.refusedOrders,
    };
  };

  return {
    record(name, outcome) {
      const entry = tracked.get(name);
      if (entry === undefined) throw new Error(`relay '${name}' was not registered`);
      if (outcome.kind === 'error') {
        entry.consecutiveErrors += 1;
        return;
      }
      entry.lastOkAt = options.clock().getTime();
      entry.consecutiveErrors = 0;
      if (outcome.kind === 'ok') {
        entry.caughtUp = outcome.pass.caughtUp;
        entry.refusedOrders += outcome.pass.failures.length;
      }
    },
    status() {
      const now = options.clock().getTime();
      return Object.fromEntries([...tracked].map(([name, entry]) => [name, statusOf(entry, now)]));
    },
    stale() {
      const now = options.clock().getTime();
      return [...tracked].filter(([, entry]) => statusOf(entry, now).state === 'stale').map(([name]) => name);
    },
  };
}
