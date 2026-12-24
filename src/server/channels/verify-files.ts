import type { VerifyFile } from '../../shared/api.ts';
import { HttpError } from '../contracts.ts';
import type { Db } from '../db/index.ts';

const KEY = 'verify-files';
const MAX_FILES = 5;
const MAX_CHARS = 500;
const NAME = /^[A-Za-z0-9_-]{1,64}\.txt$/;

/** Text files at the root of this server, with which WeChat and others check who owns a domain. */
export function readVerifyFiles(db: Db): VerifyFile[] {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as VerifyFile[]) : [];
}

/** Throws HttpError(bad_request) and changes nothing unless every file is fine. */
export function saveVerifyFiles(db: Db, value: unknown): VerifyFile[] {
  const invalid = (reason: string) => new HttpError(400, 'bad_request', reason);
  if (!Array.isArray(value) || value.length > MAX_FILES) {
    throw invalid(`files must be a list of at most ${MAX_FILES} files`);
  }
  const files = value.map((entry: Partial<VerifyFile> | null): VerifyFile => {
    const { name, content } = entry ?? {};
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw invalid('A file name has letters, digits, - and _ and ends in .txt');
    }
    if (typeof content !== 'string' || !content.trim()) throw invalid(`${name} is empty`);
    if (content.length > MAX_CHARS || /(?![\r\n\t])[\p{Cc}\p{Cs}]/u.test(content)) {
      throw invalid(`${name} must be plain text of at most ${MAX_CHARS} characters`);
    }
    return { name, content };
  });
  if (new Set(files.map(({ name }) => name)).size < files.length) {
    throw invalid('Two files have the same name');
  }
  db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run(KEY, JSON.stringify(files));
  return files;
}
