import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

const MAX_HEAP_MB = 384;

/** The server, which index.ts also starts as a thread that does one such piece of work. Missing in the sources. */
const THREAD = ['./server.js', '../server.js']
  .map((path) => new URL(path, import.meta.url))
  .find((url) => existsSync(url));

let lastThread: Promise<unknown> = Promise.resolve();
let lastPause: Promise<unknown> = Promise.resolve();

/**
 * Work on a long text takes up to seconds, so it is done in a thread of its own, one after another: neither visitors nor
 * the memory suffer. Where there is no thread to start, `here` does it in place.
 */
export async function workApart<T>(
  task: object,
  here: () => T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!THREAD) return here();
  const work = lastThread.then(async () => {
    signal?.throwIfAborted();
    const thread = new Worker(THREAD, {
      workerData: task,
      // It needs none of the secrets there.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB },
    });
    try {
      const [answer] = await once(thread, 'message', { signal });
      return answer as T;
    } finally {
      await thread.terminate();
    }
  });
  lastThread = work.catch(() => {});
  return work;
}

/**
 * Lets everything else go first, above all answers to visitors. Whoever pauses goes on in a turn of the event loop of
 * their own, so that several pages at once hold it up no longer than one.
 */
export function pause(): Promise<unknown> {
  lastPause = lastPause.then(() => nextTurn());
  return lastPause;
}
