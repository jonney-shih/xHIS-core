import type { RelayPass } from './departmentRelay.js';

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
    try {
      const pass = await options.run();
      if (pass.ordered > 0 || pass.failures.length > 0) options.onPass?.(pass);
    } catch (error) {
      if (!options.isConflict(error)) options.onError(error);
    }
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
