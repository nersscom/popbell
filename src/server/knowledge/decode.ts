import { FILE_PROBLEMS, type FileProblem } from '../../shared/files.ts';
import { HttpError } from '../contracts.ts';
import { extractHtml, headingsOf } from './extract.ts';
import type { FileParts } from './files/parts.ts';
import { readParts } from './files/reader.ts';
import { ascii, bom, decodeText } from './files/text.ts';
import { Unreadable } from './files/unreadable.ts';
import type { FileKind } from './files/worker.ts';

export { decodeText };

export interface FileText {
  title: string;
  content: string;
  headings: string[];
}

const KINDS: Record<string, FileKind> = {
  docx: 'office',
  xlsx: 'office',
  pptx: 'office',
  csv: 'csv',
  tsv: 'csv',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
};
const OLD_OFFICE = /^(doc|xls|ppt|wps|et|dps)$/;

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

export function isPdf(data: Uint8Array): boolean {
  return ascii(data.subarray(0, 1024)).includes('%PDF-');
}

export function refusal(problem: FileProblem): HttpError {
  return new HttpError(400, 'bad_request', FILE_PROBLEMS[problem], { problem });
}

/** What a file is that needs a reader of its own. Null for text and web pages. */
export function kindOf(name: string): FileKind | null {
  return KINDS[extensionOf(name)] ?? null;
}

/** The same for an answer of a website, where a login page can stand behind the address of a file. */
export function linkedKind(path: string, type: string, data: Uint8Array): FileKind | null {
  if (/application\/pdf/i.test(type)) return 'pdf';
  if (/html/i.test(type)) return null;
  if (isPdf(data)) return 'pdf';
  const isOffice = kindOf(path) === 'office' || /openxmlformats-officedocument/i.test(type);
  if (isOffice && ascii(data.subarray(0, 2)) === 'PK') return 'office';
  return kindOf(path) === 'csv' || /text\/(csv|tab-separated-values)/i.test(type) ? 'csv' : null;
}

/** The file name is the title: uploading "prices.pdf" again replaces it, whatever its first line says. */
export function nameOf(filename: string): { name: string; title: string } {
  const name = filename.split(/[\\/]/).at(-1)!.trim().slice(0, 200) || 'file';
  return { name, title: name.replace(/\.[^.]+$/, '') || name };
}

/** Throws HttpError(bad_request) for a file that is not supported or cannot be read. */
export async function readFile(filename: string, data: Uint8Array): Promise<FileParts> {
  const { name, title } = nameOf(filename);
  const extension = extensionOf(name);
  if (OLD_OFFICE.test(extension)) throw refusal('old_office');
  const kind = kindOf(name);
  if (kind) return { ...(await readBinary(kind, data)), title };
  const parts = [plainText(extension, data)];
  return { title, parts, problem: null };
}

/** The parts in files that are not text. `crawl` ends the wait of a file that nobody has uploaded. */
async function readBinary(kind: FileKind, data: Uint8Array, crawl?: AbortSignal): Promise<FileParts> {
  if (kind === 'pdf' && !isPdf(data)) throw refusal('mismatch');
  if (kind === 'csv' && isBinary(data)) throw refusal('mismatch');
  try {
    const file = await readParts(kind, data, { crawl });
    if (!file.parts.some((part) => typeof part === 'number' || part.trim())) throw refusal('empty');
    return file;
  } catch (err) {
    throw err instanceof Unreadable ? refusal(err.problem) : err;
  }
}

function plainText(extension: string, data: Uint8Array): string {
  switch (extension) {
    case 'html':
    case 'htm':
      return extractHtml(decodeText(data)).content;
    case 'md':
    case 'markdown':
    case 'txt':
      if (isBinary(data)) throw refusal('mismatch');
      return decodeText(data)
        .replace(/\r\n?/g, '\n')
        .replace(/^\ufeff/, '')
        .replace(/^---\n[\s\S]{0,5000}?\n---(\n|$)/, '')
        .trim();
    default:
      throw refusal('unsupported');
  }
}

const isBinary = (data: Uint8Array) => data.subarray(0, 4096).includes(0) && !bom(data)?.startsWith('utf-16');

/** A linked file as a page of the website. Pictures are not read: visitors would decide what that costs. */
export async function readLinkedFile(
  kind: FileKind,
  data: Uint8Array,
  path: string,
  signal: AbortSignal,
): Promise<FileText> {
  const { title, parts } = await readBinary(kind, data, signal);
  const content = parts.filter((part) => typeof part === 'string').join('\n\n');
  if (!content)
    throw new HttpError(400, 'bad_request', 'This is a scan. Upload it in the console to have it read');
  return {
    title: isMeaningful(title) ? title.slice(0, 200) : nameOf(path).title,
    content,
    headings: headingsOf(content),
  };
}

/** Office programs store the file name or a standard text as title. */
const isMeaningful = (title: string) =>
  title !== '' &&
  !/\.(docx?|pptx?|xlsx?|pdf|indd)$/i.test(title) &&
  !/^(PowerPoint (Presentation|演示文稿)|Slide 1|幻灯片 1|(Document|文档) ?\d*|Untitled|无标题)$/i.test(
    title,
  );
