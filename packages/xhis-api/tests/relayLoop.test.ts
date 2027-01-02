import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRelayLoop } from '../src/relayLoop.js';
import type { LabRelayPass } from '../src/labRelay.js';

const PASS: LabRelayPass = { entries: 1, ordered: 1, failures: [], caughtUp: true };
const IDLE: LabRelayPass = { entries: 0, ordered: 0, failures: [], caughtUp: true };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('startRelayLoop', () => {
  it('runs a first pass promptly, then one every interval', async () => {
    const run = vi.fn().mockResolvedValue(IDLE);
    const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: () => false, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(4);
    loop.stop();
  });

  it('never runs two passes at once, however slow a pass is', async () => {
    let running = 0;
    let peak = 0;
    const run = vi.fn(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      running -= 1;
      return IDLE;
    });
    const loop = startRelayLoop({ run, intervalMs: 100, isConflict: () => false, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(peak).toBe(1);
    expect(run.mock.calls.length).toBeGreaterThan(1);
    loop.stop();
  });

  it('reports a pass that ordered something, and stays quiet about an idle one', async () => {
    const onPass = vi.fn();
    const run = vi.fn().mockResolvedValueOnce(IDLE).mockResolvedValueOnce(PASS).mockResolvedValue(IDLE);
    const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: () => false, onPass, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(0);
    expect(onPass).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(onPass).toHaveBeenCalledWith(PASS);
    loop.stop();
  });

  describe('onOutcome (what a health check listens to)', () => {
    it('hears every pass, idle ones included, and what each ended as', async () => {
      const onOutcome = vi.fn();
      const run = vi
        .fn()
        .mockResolvedValueOnce(IDLE)
        .mockResolvedValueOnce(PASS)
        .mockRejectedValueOnce(new Error('lost the race'))
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue(IDLE);
      const loop = startRelayLoop({
        run,
        intervalMs: 1000,
        isConflict: (error) => error instanceof Error && error.message === 'lost the race',
        onError: vi.fn(),
        onOutcome,
      });

      await vi.advanceTimersByTimeAsync(4000);
      expect(onOutcome.mock.calls.map(([outcome]) => outcome.kind)).toEqual(['ok', 'ok', 'conflict', 'error', 'ok']);
      expect(onOutcome.mock.calls[3]![0]).toMatchObject({ kind: 'error', error: expect.objectContaining({ message: 'db down' }) });
      loop.stop();
    });

    it('a lost race is not handed to onError, a failure is', async () => {
      const onError = vi.fn();
      const run = vi.fn().mockRejectedValueOnce(new Error('race')).mockRejectedValueOnce(new Error('broken')).mockResolvedValue(IDLE);
      const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: (e) => (e as Error).message === 'race', onError, onOutcome: vi.fn() });

      await vi.advanceTimersByTimeAsync(1000);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }));
      loop.stop();
    });
  });

  it('reports a pass with a refused order even when nothing was ordered', async () => {
    const refused: LabRelayPass = { entries: 1, ordered: 0, failures: [{ orderId: 'a', reason: 'LabOrderNotFound' }], caughtUp: true };
    const onPass = vi.fn();
    const loop = startRelayLoop({ run: vi.fn().mockResolvedValue(refused), intervalMs: 1000, isConflict: () => false, onPass, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(0);
    expect(onPass).toHaveBeenCalledWith(refused);
    loop.stop();
  });

  it('a failing pass is reported and the loop carries on', async () => {
    const boom = new Error('db down');
    const onError = vi.fn();
    const run = vi.fn().mockRejectedValueOnce(boom).mockResolvedValue(IDLE);
    const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: () => false, onError });

    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(boom);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('a lost race with another instance is expected: not reported, and retried', async () => {
    const conflict = new Error('version conflict');
    const onError = vi.fn();
    const run = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValue(IDLE);
    const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: (e) => e === conflict, onError });

    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('stop() ends it, including the timer already waiting', async () => {
    const run = vi.fn().mockResolvedValue(IDLE);
    const loop = startRelayLoop({ run, intervalMs: 1000, isConflict: () => false, onError: vi.fn() });

    await vi.advanceTimersByTimeAsync(0);
    loop.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
