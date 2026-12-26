import { ScraperError } from '../types.ts';

/**
 * Run tasks one at a time: a browser tab cannot be shared. A caller that aborts
 * is released at once, but a running task keeps its turn until it finishes, so
 * the next one never uses the tab while it is still busy.
 */
export function createQueue(): <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let turn: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>, signal?: AbortSignal) => {
    const aborted = () => new ScraperError('ABORTED', 'Solver request aborted by caller');
    if (signal?.aborted) return Promise.reject(aborted());
    const run = turn.then(() => {
      if (signal?.aborted) throw aborted();
      return task();
    });
    turn = run.catch(() => {
      // The caller receives the failure; it must not block the next task.
    });
    if (!signal) return run;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(aborted());
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  };
}
