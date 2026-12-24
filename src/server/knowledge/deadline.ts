/**
 * Settles with the work, or rejects after `ms` or when the signal fires, whichever comes first. A job must be able to
 * end even if something it waits for never does, so callers do not rely on the work watching its own signal.
 */
export function withDeadline<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      settle();
    };
    const cancel = () => finish(() => reject(new Error('Cancelled')));
    const timer = setTimeout(() => finish(() => reject(new Error(`No answer within ${ms} ms`))), ms);
    signal?.addEventListener('abort', cancel, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
    if (signal?.aborted) cancel();
  });
}
