import type { IdentityProvider } from '@xhis/core';
import { createLdapIdentityProvider, type DirectoryClient } from '@xhis/ldap-identity';
import type { GroupRoleMap } from './groupRoleMap.js';

export interface ManagedLdapIdentityOptions {
  readonly client: DirectoryClient;
  readonly groupToRole: GroupRoleMap;
  /** Pause between the END of one refresh and the START of the next. */
  readonly refreshIntervalMs: number;
  /** A snapshot older than this is no longer served: every lookup fails
   * closed. Measured from when the refresh began, i.e. conservatively. */
  readonly maxCacheAgeMs: number;
  /** The one clock this module reads, so staleness is testable. */
  readonly clock: () => Date;
  /** Called with every failed background refresh. The service keeps
   * running on the previous snapshot until it goes stale. */
  readonly onRefreshError: (error: unknown) => void;
}

export interface ManagedLdapIdentity {
  readonly provider: IdentityProvider;
  /**
   * One refresh that must succeed, then background refreshes. A directory
   * that cannot be reached at startup rejects here, so a deployment with a
   * wrong URL, password or base DN fails loudly instead of starting up and
   * answering 403 to everyone.
   */
  start(): Promise<void>;
  /** Cancels the background refresh. A refresh already in flight is allowed
   * to finish but schedules nothing further. */
  stop(): void;
  /**
   * Whether a snapshot fresh enough to authorize against is held right now.
   * False means every request would be refused: `/readyz` reports it so an
   * orchestrator takes the instance out of rotation instead of leaving a
   * healthy-looking process that rejects its callers.
   *
   * Measured against a real directory: this flips up to ~1 s BEFORE requests
   * start being refused, because the request path reads the clock in whole
   * seconds (`app.ts`) while this reads it exactly. The skew is bounded by
   * that second and only ever makes a snapshot count as stale slightly
   * early in the readiness signal; it is not worth a second clock.
   */
  ready(): boolean;
}

/**
 * Wraps `@xhis/ldap-identity`'s refreshable provider with the lifecycle a
 * running service needs: refresh at startup, keep refreshing, never let two
 * refreshes overlap, and be able to say whether the snapshot is still good.
 *
 * Revocation is as fast as the refresh interval, not instant: a person
 * removed from a directory group keeps their role until the next successful
 * refresh. That latency is the interval chosen by the deployment, and is
 * why the interval is configuration rather than a hidden constant.
 */
export function createManagedLdapIdentity(options: ManagedLdapIdentityOptions): ManagedLdapIdentity {
  const inner = createLdapIdentityProvider({
    client: options.client,
    groupToRole: options.groupToRole,
    maxCacheAgeMs: options.maxCacheAgeMs,
  });

  let lastRefreshStartedMs: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let stopped = false;

  async function refreshOnce(): Promise<void> {
    const startedAt = options.clock();
    await inner.refresh(startedAt.toISOString());
    lastRefreshStartedMs = startedAt.getTime();
  }

  function scheduleNext(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void refreshOnce()
        .catch((error: unknown) => options.onRefreshError(error))
        // Chained after completion, success or failure, so a slow
        // directory can never have two refreshes running at once.
        .finally(scheduleNext);
    }, options.refreshIntervalMs);
    // The refresh loop must never be what keeps the process alive.
    timer.unref();
  }

  return {
    provider: inner,

    async start() {
      if (started) throw new Error('the LDAP identity has already been started');
      started = true;
      await refreshOnce();
      scheduleNext();
    },

    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },

    ready() {
      if (lastRefreshStartedMs === undefined) return false;
      return options.clock().getTime() - lastRefreshStartedMs <= options.maxCacheAgeMs;
    },
  };
}

/**
 * A one-line description of a directory failure that is safe to log: the
 * error's name and message with every given secret blanked out. The
 * directory client's own errors are not known to omit the bind password
 * (for example when a server echoes a rejected request), so scrub rather
 * than trust.
 */
export function describeDirectoryError(error: unknown, secrets: readonly string[]): string {
  const name = error instanceof Error ? error.name : 'Error';
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret.length > 0) message = message.split(secret).join('***');
  }
  return `${name}: ${message}`;
}
