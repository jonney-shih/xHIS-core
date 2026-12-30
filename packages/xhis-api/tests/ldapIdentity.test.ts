import type { DirectoryClient, DirectoryEntry } from '@xhis/ldap-identity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createManagedLdapIdentity, describeDirectoryError } from '../src/ldapIdentity.js';

const PHYSICIANS = 'cn=physicians,ou=groups,dc=hospital,dc=local';
const VIEWERS = 'cn=viewers,ou=groups,dc=hospital,dc=local';
const GROUP_TO_ROLE = { [PHYSICIANS]: 'physician', [VIEWERS]: 'viewer' };

const LIN: DirectoryEntry = { id: 'dr-lin', displayName: 'Dr. Lin', groupDns: [PHYSICIANS] };
const WU: DirectoryEntry = { id: 'nurse-wu', displayName: 'Wu', groupDns: ['cn=unmapped,dc=x'] };

const REFRESH_MS = 60_000;
const MAX_AGE_MS = 120_000;
const START = Date.parse('2026-12-30T00:00:00.000Z');

/** A directory the test controls: what it holds, whether it answers, how many times it was asked. */
function fakeDirectory(initial: readonly DirectoryEntry[]) {
  let entries = initial;
  let down = false;
  let gate: Promise<void> | undefined;
  const state = { calls: 0 };
  const client: DirectoryClient = {
    async fetchAllEntries() {
      state.calls += 1;
      if (gate) await gate;
      if (down) throw new Error('directory unreachable');
      return entries;
    },
  };
  return {
    client,
    state,
    set: (next: readonly DirectoryEntry[]) => {
      entries = next;
    },
    setDown: (value: boolean) => {
      down = value;
    },
    /** Makes every fetch wait until `release()` is called. */
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}

function build(directory: ReturnType<typeof fakeDirectory>, errors: unknown[] = []) {
  return createManagedLdapIdentity({
    client: directory.client,
    groupToRole: GROUP_TO_ROLE,
    refreshIntervalMs: REFRESH_MS,
    maxCacheAgeMs: MAX_AGE_MS,
    clock: () => new Date(),
    onRefreshError: (error) => errors.push(error),
  });
}

const asOf = (): string => new Date().toISOString();

describe('createManagedLdapIdentity', () => {
  beforeEach(() => {
    // Only the timer and the clock: leaving promises and microtasks real keeps `await` honest.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers nobody and is not ready until started', () => {
    const identity = build(fakeDirectory([LIN]));
    expect(identity.provider.resolve('dr-lin', asOf())).toBeUndefined();
    expect(identity.ready()).toBe(false);
  });

  it('after start() resolves directory people with the roles their groups map to', async () => {
    const identity = build(fakeDirectory([LIN, WU]));
    await identity.start();

    expect(identity.ready()).toBe(true);
    expect(identity.provider.resolve('dr-lin', asOf())).toEqual({ id: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] });
    // In the directory but in no mapped group: known, with no roles.
    expect(identity.provider.resolve('nurse-wu', asOf())).toEqual({ id: 'nurse-wu', displayName: 'Wu', roles: [] });
    // Not in the directory at all.
    expect(identity.provider.resolve('stranger', asOf())).toBeUndefined();
    identity.stop();
  });

  it('rejects start() when the directory cannot be read, stays not ready, and schedules nothing', async () => {
    const directory = fakeDirectory([LIN]);
    directory.setDown(true);
    const identity = build(directory);

    await expect(identity.start()).rejects.toThrow('directory unreachable');
    expect(identity.ready()).toBe(false);
    expect(identity.provider.resolve('dr-lin', asOf())).toBeUndefined();

    await vi.advanceTimersByTimeAsync(REFRESH_MS * 5);
    expect(directory.state.calls).toBe(1);
  });

  it('refuses to be started twice', async () => {
    const identity = build(fakeDirectory([LIN]));
    await identity.start();
    await expect(identity.start()).rejects.toThrow(/already been started/);
    identity.stop();
  });

  it('refreshes on the interval: a person moved out of a group loses the role, a new hire appears', async () => {
    const directory = fakeDirectory([LIN]);
    const identity = build(directory);
    await identity.start();
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['physician']);

    directory.set([{ ...LIN, groupDns: [VIEWERS] }, WU, { id: 'dr-new', displayName: 'New', groupDns: [PHYSICIANS] }]);

    // Not yet: revocation is as slow as the interval, and that is the documented trade-off.
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['physician']);
    expect(identity.provider.resolve('dr-new', asOf())).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['viewer']);
    expect(identity.provider.resolve('dr-new', asOf())?.roles).toEqual(['physician']);
    identity.stop();
  });

  it('a person deleted from the directory is unknown after the next refresh', async () => {
    const directory = fakeDirectory([LIN, WU]);
    const identity = build(directory);
    await identity.start();
    directory.set([WU]);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(identity.provider.resolve('dr-lin', asOf())).toBeUndefined();
    identity.stop();
  });

  it('survives a failed refresh on the previous snapshot, reports it, and goes stale (fails closed) past the max age', async () => {
    const directory = fakeDirectory([LIN]);
    const errors: unknown[] = [];
    const identity = build(directory, errors);
    await identity.start();
    directory.setDown(true);

    await vi.advanceTimersByTimeAsync(REFRESH_MS); // t=60s: refresh fails
    expect(errors).toHaveLength(1);
    expect(identity.ready()).toBe(true);
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['physician']);

    await vi.advanceTimersByTimeAsync(REFRESH_MS); // t=120s: fails again, snapshot exactly at the limit
    expect(errors).toHaveLength(2);
    expect(identity.ready()).toBe(true);
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['physician']);

    await vi.advanceTimersByTimeAsync(1_000); // t=121s: one second past the limit
    expect(identity.ready()).toBe(false);
    expect(identity.provider.resolve('dr-lin', asOf())).toBeUndefined();
    identity.stop();
  });

  it('recovers by itself when the directory comes back', async () => {
    const directory = fakeDirectory([LIN]);
    const identity = build(directory);
    await identity.start();
    directory.setDown(true);
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 3);
    expect(identity.ready()).toBe(false);

    directory.setDown(false);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(identity.ready()).toBe(true);
    expect(identity.provider.resolve('dr-lin', asOf())?.roles).toEqual(['physician']);
    identity.stop();
  });

  it('never runs two refreshes at once: a slow directory delays the next one, it does not stack them', async () => {
    const directory = fakeDirectory([LIN]);
    const identity = build(directory);
    await identity.start();
    expect(directory.state.calls).toBe(1);

    const release = directory.hold();
    await vi.advanceTimersByTimeAsync(REFRESH_MS); // the second fetch starts and hangs
    expect(directory.state.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 10);
    expect(directory.state.calls).toBe(2);

    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(directory.state.calls).toBe(3);
    identity.stop();
  });

  it('stop() ends the background refresh, including one that was in flight', async () => {
    const directory = fakeDirectory([LIN]);
    const identity = build(directory);
    await identity.start();

    identity.stop();
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 5);
    expect(directory.state.calls).toBe(1);

    const slow = fakeDirectory([LIN]);
    const other = build(slow);
    await other.start();
    const release = slow.hold();
    await vi.advanceTimersByTimeAsync(REFRESH_MS); // refresh in flight
    other.stop();
    release();
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 5);
    expect(slow.state.calls).toBe(2);
  });
});

describe('describeDirectoryError', () => {
  it('names the error and blanks out every occurrence of a secret', () => {
    const error = new Error('bind rejected for password hunter2 (retry with hunter2?)');
    error.name = 'InvalidCredentialsError';
    expect(describeDirectoryError(error, ['hunter2'])).toBe('InvalidCredentialsError: bind rejected for password *** (retry with ***?)');
  });

  it('ignores an empty secret (which would otherwise erase everything) and copes with non-Error values', () => {
    expect(describeDirectoryError(new Error('boom'), [''])).toBe('Error: boom');
    expect(describeDirectoryError('plain string', ['x'])).toBe('Error: plain string');
  });
});
