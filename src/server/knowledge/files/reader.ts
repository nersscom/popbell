import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import type { Picture } from './image.ts';
import type { FileParts } from './parts.ts';
import { Unreadable } from './unreadable.ts';
import type { Answer, FileKind, Task } from './worker.ts';

const TIMEOUT = 30_000;

/** In the sources, seen from dist/server.js, or from a chunk in dist/chunks: the bundler decides where this code goes. */
const WORKER = ['./worker.ts', './file-worker.js', '../file-worker.js']
  .map((path) => new URL(path, import.meta.url))
  .find((url) => existsSync(url));

/** Who waits for a turn. Behind an upload sits a person, so what a crawl has found comes after all of them. */
const uploaded: (() => void)[] = [];
const linked: (() => void)[] = [];
let isBusy = false;

/**
 * The text of a file, and which pictures in it only a model can read. Rejects with `Unreadable`. A file that a crawl
 * has found comes with the signal that ends the crawl, or else nobody would take it out of the queue again.
 */
export async function readParts(
  kind: FileKind,
  data: Uint8Array,
  { crawl, timeoutMs = TIMEOUT }: { crawl?: AbortSignal | undefined; timeoutMs?: number } = {},
): Promise<FileParts> {
  const answer = await inTurn({ kind, data }, timeoutMs, crawl);
  if (!('file' in answer)) throw new Unreadable('damaged');
  return answer.file;
}

/** One of those pictures, small enough for a model. */
export async function readPicture(kind: FileKind, data: Uint8Array, picture: number): Promise<Picture> {
  const answer = await inTurn({ kind, data, picture }, TIMEOUT);
  if (!('picture' in answer)) throw new Unreadable('damaged');
  return answer.picture;
}

/**
 * A small file can unpack to gigabytes, so files are read one at a time in a process of their own: it can be ended at any
 * moment, and then all its memory is free again.
 */
async function inTurn(task: Task, timeoutMs: number, crawl?: AbortSignal): Promise<Answer> {
  crawl?.throwIfAborted();
  if (isBusy) await turnIn(crawl ? linked : uploaded, crawl);
  isBusy = true;
  try {
    return await run(task, timeoutMs);
  } finally {
    const next = uploaded.shift() ?? linked.shift();
    // Stays busy when somebody waits, so that nobody gets in between.
    if (next) next();
    else isBusy = false;
  }
}

function turnIn(queue: (() => void)[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener('abort', leave);
      resolve();
    };
    const leave = () => {
      queue.splice(queue.indexOf(start), 1);
      reject(signal!.reason);
    };
    queue.push(start);
    signal?.addEventListener('abort', leave, { once: true });
  });
}

async function run(task: Task, timeoutMs: number): Promise<Answer> {
  // A picture cannot be split into smaller files.
  const tooLarge = task.kind === 'image' ? 'image_too_large' : 'too_large';
  if (!WORKER) throw new Unreadable('reader');
  const child = fork(WORKER, [], {
    // The readers need none of the secrets in the environment. Windows cannot start a process without this one.
    env: { SystemRoot: process.env.SystemRoot },
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const ended = new Promise((resolve) => child.once('exit', resolve).once('error', resolve));
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    // A child that dies early breaks the pipe; its end is noticed below.
    child.send(task, () => {});
    const answer = await Promise.race([
      once(child, 'message', { signal: timeout }).then(([message]) => message as Answer),
      ended.then(() => null),
    ]);
    if (!answer) throw new Unreadable('damaged');
    if ('problem' in answer) throw new Unreadable(answer.problem === 'too_large' ? tooLarge : answer.problem);
    return answer;
  } catch (err) {
    if (err instanceof Unreadable) throw err;
    if (!child.pid) throw new Unreadable('reader');
    throw new Unreadable(timeout.aborted ? tooLarge : 'damaged');
  } finally {
    // Without a process id the signal would go to whatever number the handle holds, even to this process.
    if (child.pid) child.kill('SIGKILL');
    await ended;
  }
}
