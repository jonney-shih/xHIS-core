import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiFailure, ApiResult } from './api/types.js';

export type LoadState<T> =
  | { readonly status: 'loading' }
  /** `refreshFailure` is set when a re-read failed: `value` is then the last good read and may be out of date. */
  | { readonly status: 'loaded'; readonly value: T; readonly refreshFailure?: ApiFailure }
  | { readonly status: 'failed'; readonly failure: ApiFailure };

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

/**
 * Load server state and show only what the server returned. There is
 * deliberately no setter: nothing on a screen can write into this state
 * locally, so a record cannot appear before the server has it. After a write,
 * call `reload()` and display the server's answer.
 *
 * Two different re-reads, treated differently on purpose:
 * - the inputs changed (another encounter): the old data is about someone
 *   else, so it is dropped at once and the state is `loading`;
 * - `reload()` of the same thing: the screen keeps what it has while the
 *   re-read is in flight, so a form next to it is not torn down mid-use (and
 *   a "placed" confirmation does not vanish). If the re-read fails the old
 *   value stays, flagged with `refreshFailure` instead of silently passing
 *   for current.
 *
 * A response that arrives after the inputs changed (or after unmount) is
 * dropped, so a slow earlier request can never overwrite a newer one.
 */
export function useLoad<T>(load: () => Promise<ApiResult<T>>, deps: readonly unknown[]): readonly [LoadState<T>, () => void] {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const previousDeps = useRef(deps);

  useEffect(() => {
    let current = true;
    const inputsChanged = !sameDeps(previousDeps.current, deps);
    previousDeps.current = deps;

    // Same inputs and something already on screen: keep it. Anything else starts from loading.
    setState((previous) => (inputsChanged || previous.status !== 'loaded' ? { status: 'loading' } : previous));

    void loadRef.current().then((result) => {
      if (!current) return;
      if (result.ok) {
        setState({ status: 'loaded', value: result.value });
      } else {
        setState((previous) =>
          previous.status === 'loaded' && !inputsChanged
            ? { status: 'loaded', value: previous.value, refreshFailure: result.failure }
            : { status: 'failed', failure: result.failure },
        );
      }
    });
    return () => {
      current = false;
    };
  }, [tick, ...deps]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return [state, reload] as const;
}
