/**
 * Started by reader.ts as a process of its own. Its main thread watches the memory while a second thread reads, because
 * the readers do not pause. Tests start this file directly, so the syntax here and in what it imports has to stay
 * erasable.
 */
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { FileProblem } from '../../../shared/files.ts';
import { readCsv } from './csv.ts';
import { readDocx } from './docx.ts';
import type { Picture } from './image.ts';
import { openPackage } from './office.ts';
import { type FileParts, MAX_TEXT } from './parts.ts';
import { readPptx } from './pptx.ts';
import { Unreadable } from './unreadable.ts';
import { readXlsx } from './xlsx.ts';

export type FileKind = 'office' | 'csv' | 'pdf' | 'image';
export interface Task {
  kind: FileKind;
  data: Uint8Array;
  /** The number of a picture from `FileParts`, to get that instead of the text. */
  picture?: number;
}
export type Answer = { file: FileParts } | { picture: Picture } | { problem: FileProblem };

/** Of what is read. Names of columns that every row repeats can make a longer text of it. */
const MAX_CHARS = 400_000;
const MAX_TITLE = 1000;
const MAX_HEAP_MB = 256;
/** Unpacked data lies outside the heap limit, so the whole process is watched as well. */
const MAX_MEMORY = 400 * 1024 * 1024;
const WATCH_MS = 50;
/** As bytes: Node searches for a UTF-16 string without end when the data begins at an odd address. */
const ENCRYPTED = Buffer.from('EncryptedPackage', 'utf16le');

if (isMainThread) {
  process.once('message', (task: Task) => supervise(task));
  // The server is gone.
  process.once('disconnect', () => process.exit(1));
} else {
  parentPort!.postMessage(await run(workerData as Task));
}

function supervise(task: Task): void {
  const finish = (answer: Answer) => process.send!(answer, () => process.exit());
  const worker = new Worker(new URL(import.meta.url), {
    workerData: task,
    resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, maxYoungGenerationSizeMb: 32 },
  });
  worker.once('message', finish);
  worker.once('error', (err: NodeJS.ErrnoException) =>
    finish({ problem: err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'too_large' : 'damaged' }),
  );
  setInterval(() => {
    if (process.memoryUsage.rss() < MAX_MEMORY) return;
    void worker.terminate();
    finish({ problem: 'too_large' });
  }, WATCH_MS);
}

async function run({ kind, data, picture }: Task): Promise<Answer> {
  try {
    if (picture === undefined) return { file: limited(await read(kind, data)) };
    const { imagePart, toPicture } = await import('./image.ts');
    if (kind === 'image') return { picture: await imagePart(data, picture) };
    const { pageImage } = await import('./pdf.ts');
    return { picture: toPicture(await pageImage(data, picture)) };
  } catch (err) {
    // Readers do not expect every way in which a file can be broken.
    return { problem: err instanceof Unreadable ? err.problem : 'damaged' };
  }
}

async function read(kind: FileKind, data: Uint8Array): Promise<FileParts> {
  switch (kind) {
    // Loaded only when needed: the PDF reader is large.
    case 'pdf':
      return (await import('./pdf.ts')).readPdf(data, MAX_CHARS);
    case 'image':
      return (await import('./image.ts')).readImage(data);
    case 'csv':
      return readCsv(data, MAX_CHARS);
    case 'office':
      return readOffice(data);
  }
}

function limited({ title, parts, problem }: FileParts): FileParts {
  let left = MAX_TEXT;
  let isCut = false;
  const kept = parts.map((part) => {
    if (typeof part === 'number') return part;
    if (part.length > left) isCut = true;
    const text = part.slice(0, left);
    left -= text.length;
    return text;
  });
  return { title: title.slice(0, MAX_TITLE), parts: kept, problem: isCut ? 'cut' : problem };
}

/** Reads what the file is, whatever its name says. */
function readOffice(data: Uint8Array): FileParts {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  // The container of old Office files, which today also holds the new ones that have a password.
  if (bytes.readUInt32BE(0) === 0xd0cf11e0) {
    throw new Unreadable(bytes.includes(ENCRYPTED) ? 'encrypted' : 'old_office');
  }
  if (bytes.toString('latin1', 0, 2) !== 'PK') throw new Unreadable('mismatch');
  const file = openPackage(data);
  const root = /<(?:\w+:)?(document|workbook|presentation)[\s>]/.exec(file.mainXml.slice(0, 5000));
  switch (root?.[1]) {
    case 'document':
      return readDocx(file, MAX_CHARS);
    case 'workbook':
      return readXlsx(file, MAX_CHARS);
    case 'presentation':
      return readPptx(file, MAX_CHARS);
    default:
      throw new Unreadable('mismatch');
  }
}
