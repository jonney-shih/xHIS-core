import type { RelayPass } from './departmentRelay.js';

/** What one tick ended as. A lost race is not a failure: another instance is advancing. */
export type RelayOutcome =
  | { readonly kind: 'ok'; readonly pass: RelayPass }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'error'; readonly error: unknown };

export interface RelayLoopOptions {
  /** One pass of a department's delivery (`ApiServices.relayToLab` and its siblings). */
  readonly run: () => Promise<RelayPass>;
  /** Pause between the end of one pass and the start of the next. */
  readonly intervalMs: number;
  /** A lost race with another instance: expected, retried next pass. */
  readonly isConflict: (error: unknown) => boolean;
  /** Called after each pass that did something or failed something. */
  readonly onPass?: (pass: RelayPass) => void;
  /** A pass failed for a reason other than a lost race. */
  readonly onError: (error: unknown) => void;
  /** Called after EVERY pass, idle ones included, with how it ended: this is
   * what a health check needs (`onPass` stays quiet about idle passes). Must not throw. */
  readonly onOutcome?: (outcome: RelayOutcome) => void;
}

export interface RelayLoop {
  /** Stops scheduling. A pass already running finishes. */
  stop(): void;
}

/**
 * Runs `options.run` repeatedly, never two passes at once: the next is
 * scheduled only after the previous one ends (so a slow database cannot
 * stack passes up), and a failure never stops the loop. The timer does not
 * keep the process alive; the server's own listener does.
 */
export function startRelayLoop(options: RelayLoopOptions): RelayLoop {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => void tick(), options.intervalMs);
    timer.unref();
  };

  const tick = async (): Promise<void> => {
    let outcome: RelayOutcome;
    try {
      const pass = await options.run();
      outcome = { kind: 'ok', pass };
      if (pass.ordered > 0 || pass.failures.length > 0) options.onPass?.(pass);
    } catch (error) {
      if (options.isConflict(error)) {
        outcome = { kind: 'conflict' };
      } else {
        outcome = { kind: 'error', error };
        options.onError(error);
      }
    }
    options.onOutcome?.(outcome);
    schedule();
  };

  // First pass promptly, so orders committed before a restart are not left
  // waiting a whole interval.
  timer = setTimeout(() => void tick(), 0);
  timer.unref();

  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
