import { Worker } from 'node:worker_threads';
import type { Logger } from '../contracts.ts';
import type { Db } from './index.ts';

const EVERY_MS = 2000;
/** Pages of 4 KB in the write-ahead log at which the server copies them itself after all. Normally it never gets there. */
const AT_LATEST = 25_000;
/** What SQLite does by itself. */
const DEFAULT = 1000;

/** Text instead of a file, so that it needs no place in the build. */
const THREAD = `
  const { DatabaseSync } = require('node:sqlite');
  const { parentPort, workerData } = require('node:worker_threads');
  const db = new DatabaseSync(workerData.file);
  const checkpoint = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
  const timer = setInterval(() => checkpoint.all(), workerData.everyMs);
  parentPort.once('message', () => {
    clearInterval(timer);
    db.close();
    parentPort.close();
  });
  parentPort.postMessage('ready');
`;

/**
 * SQLite writes to a log first and copies that into the database now and then. The copying waits for the disk, on a busy
 * one for more than a second, and nobody gets an answer meanwhile. So a thread does it. Returns a function that ends it.
 */
export function startCheckpoints(db: Db, file: string, log: Logger, everyMs = EVERY_MS): () => Promise<void> {
  const setLimit = (pages: number) => db.exec(`PRAGMA wal_autocheckpoint = ${pages}`);
  const thread = new Worker(THREAD, { eval: true, env: {}, workerData: { file, everyMs } });
  thread.unref();
  let isStopping = false;
  const ended = new Promise<void>((resolve) => thread.once('exit', () => resolve()));
  thread.once('message', () => {
    if (!isStopping) setLimit(AT_LATEST);
  });
  thread.once('error', (err) => {
    log.warn('The database is checkpointed by the server itself from now on', { error: String(err) });
    if (db.isOpen) setLimit(DEFAULT);
  });
  return () => {
    isStopping = true;
    thread.postMessage('stop');
    return ended;
  };
}
