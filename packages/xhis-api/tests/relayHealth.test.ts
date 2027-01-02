import { describe, expect, it } from 'vitest';
import type { RelayPass } from '../src/departmentRelay.js';
import { createRelayHealth } from '../src/relayHealth.js';

const PASS: RelayPass = { entries: 2, ordered: 1, failures: [], caughtUp: true };
const ok = (pass: RelayPass = PASS) => ({ kind: 'ok' as const, pass });
const failed = { kind: 'error' as const, error: new Error('boom') };
const lostRace = { kind: 'conflict' as const };

// `undefined` cannot mean "no threshold" here: a default parameter would turn it into 60 s.
function setup(staleAfterMs: number | 'none' = 60_000) {
  let now = Date.parse('2027-01-01T00:00:00Z');
  const health = createRelayHealth({
    names: ['lab', 'imaging'],
    clock: () => new Date(now),
    ...(staleAfterMs !== 'none' && { staleAfterMs }),
  });
  return { health, advance: (ms: number) => void (now += ms) };
}

describe('relay health', () => {
  it('is "starting" before the first good pass, and that is not stale yet', () => {
    const { health, advance } = setup();
    advance(10_000);
    expect(health.status()['lab']).toMatchObject({ state: 'starting', secondsSinceOk: 10, caughtUp: null });
    expect(health.stale()).toEqual([]);
  });

  it('is stale when it never got through a pass and the allowance ran out', () => {
    const { health, advance } = setup();
    advance(61_000);
    expect(health.stale()).toEqual(['lab', 'imaging']);
    expect(health.status()['lab']).toMatchObject({ state: 'stale', secondsSinceOk: 61 });
  });

  it('a good pass, even an idle one, resets the clock', () => {
    const { health, advance } = setup();
    advance(50_000);
    health.record('lab', ok({ entries: 0, ordered: 0, failures: [], caughtUp: true }));
    advance(50_000);
    expect(health.status()['lab']).toMatchObject({ state: 'ok', secondsSinceOk: 50, caughtUp: true });
    // The other department never got through.
    expect(health.stale()).toEqual(['imaging']);
  });

  it('failures do not reset the clock, and are counted in a row', () => {
    const { health, advance } = setup();
    health.record('lab', ok());
    for (let i = 0; i < 4; i += 1) {
      advance(20_000);
      health.record('lab', failed);
    }
    expect(health.status()['lab']).toMatchObject({ state: 'stale', consecutiveErrors: 4, secondsSinceOk: 80 });
    expect(health.stale()).toContain('lab');
  });

  it('recovers: one good pass clears both the staleness and the failure count', () => {
    const { health, advance } = setup();
    health.record('lab', ok());
    advance(90_000);
    health.record('lab', failed);
    expect(health.stale()).toContain('lab');
    health.record('lab', ok());
    expect(health.status()['lab']).toMatchObject({ state: 'ok', consecutiveErrors: 0, secondsSinceOk: 0 });
  });

  it('a lost race counts as healthy: another instance is advancing the cursor', () => {
    const { health, advance } = setup();
    health.record('lab', ok());
    advance(50_000);
    health.record('lab', lostRace);
    advance(50_000);
    expect(health.status()['lab']).toMatchObject({ state: 'ok', secondsSinceOk: 50 });
    // ...and it breaks a run of failures.
    health.record('lab', failed);
    health.record('lab', lostRace);
    expect(health.status()['lab']!.consecutiveErrors).toBe(0);
  });

  it('a lost race does not change what the last real pass said about the backlog', () => {
    const { health } = setup();
    health.record('lab', ok({ entries: 500, ordered: 3, failures: [], caughtUp: false }));
    health.record('lab', lostRace);
    expect(health.status()['lab']!.caughtUp).toBe(false);
  });

  it('reports a backlog left by a pass that hit its limit, and clears it when caught up', () => {
    const { health } = setup();
    health.record('lab', ok({ entries: 500, ordered: 3, failures: [], caughtUp: false }));
    expect(health.status()['lab']!.caughtUp).toBe(false);
    health.record('lab', ok());
    expect(health.status()['lab']!.caughtUp).toBe(true);
  });

  it('counts refused orders since start, and a refusal is not unhealthy', () => {
    const { health } = setup();
    health.record('lab', ok({ entries: 2, ordered: 0, failures: [{ orderId: 'a', reason: 'X' }, { orderId: 'b', reason: 'X' }], caughtUp: true }));
    health.record('lab', ok({ entries: 1, ordered: 0, failures: [{ orderId: 'c', reason: 'X' }], caughtUp: true }));
    expect(health.status()['lab']).toMatchObject({ state: 'ok', refusedOrders: 3 });
    expect(health.stale()).toEqual([]);
  });

  it('each department is judged on its own', () => {
    const { health, advance } = setup();
    health.record('imaging', ok());
    advance(70_000);
    health.record('imaging', ok());
    expect(health.stale()).toEqual(['lab']);
    expect(health.status()['imaging']!.state).toBe('ok');
  });

  it('without a threshold it reports the lag and never judges', () => {
    const { health, advance } = setup('none');
    advance(10 * 3600 * 1000);
    expect(health.stale()).toEqual([]);
    expect(health.status()['lab']).toMatchObject({ state: 'starting', secondsSinceOk: 36_000 });
    health.record('lab', failed);
    expect(health.stale()).toEqual([]);
  });

  it('is exactly at the limit still ok, one millisecond over is stale', () => {
    const { health, advance } = setup(60_000);
    health.record('lab', ok());
    advance(60_000);
    expect(health.status()['lab']!.state).toBe('ok');
    advance(1);
    expect(health.status()['lab']!.state).toBe('stale');
  });

  it('refuses an outcome for a relay that was never registered', () => {
    const { health } = setup();
    expect(() => health.record('nursing', ok())).toThrow(/not registered/);
  });
});
