import { findDelimiter, splitName } from '../knowledge/files/csv.ts';

/** RFC 4180: quoted fields may hold commas, line breaks and doubled quotes. Accepts a BOM and any line ending. */
export function parseCsv(input: string, delimiter = ','): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && field.trim() === '') {
      quoted = true;
      field = '';
    } else if (char === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (char === '\n' || char === '\r') endRow();
    else field += char;
  }
  endRow();
  return rows;
}

/** A spreadsheet may take a cell that starts like this for a formula, also after spaces or in full-width characters. */
const FORMULA_LIKE = /^(?:'*[\t\r]|['\s\p{Cf}]*[=+\-@＝＋－＠])/u;
/**
 * In many countries spreadsheets split a file at ";", and some split it at tabs. Our quotes are then in the middle of
 * a cell and mean nothing, so a text falls apart there and at its line breaks, and any part can start a formula. Only
 * a line of a list, "- item", stays as it is: without one of | ! ( = it can neither call nor link to anything.
 */
const PART_LIKE_FORMULA = /(?<=[;\t\r\n])(?=['"]*[=+\-@])(?!(?<=[\r\n])- [^|!(=\r\n]*(?:[\r\n]|$))/g;
const PROTECTED_PART = /(?<=[;\t\r\n])'(?=['"]*[=+\-@])(?!(?<=[\r\n]')- [^|!(=\r\n]*(?:[\r\n]|$))/g;

export type CsvValue = string | number | null;

/** One RFC 4180 line. Texts that would run as a formula get a leading apostrophe; numbers stay numbers. */
export function csvLine(cells: CsvValue[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}

function csvCell(value: CsvValue): string {
  if (typeof value !== 'string') return value === null ? '' : String(value);
  const parts = value.replace(PART_LIKE_FORMULA, "'");
  const safe = FORMULA_LIKE.test(parts) ? `'${parts}` : parts;
  return /[",;\t\r\n]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Undoes what csvLine added. */
function unprotect(cell: string): string {
  const text = cell.startsWith("'") && FORMULA_LIKE.test(cell) ? cell.slice(1) : cell;
  return text.replace(PROTECTED_PART, '');
}

export interface FaqRow {
  question: string;
  answer: string;
  variants: string[];
  /** Only when the file says so. */
  enabled?: boolean;
}

export const FAQ_CSV_HEADER = csvLine(['question', 'answer', 'variants', 'enabled']);

/** A line that parseFaqCsv reads back as it was. */
export function faqCsvLine({ question, answer, variants, enabled }: Required<FaqRow>): string {
  // "|" separates phrasings, so one inside a phrasing is written "\|". The space keeps a final "\" apart from it.
  const phrasings = variants.map((v) => v.replaceAll('|', '\\|') + (v.endsWith('\\') ? ' ' : ''));
  return csvLine([question, answer, phrasings.join('|'), enabled ? 'yes' : 'no']);
}

const AFTER_HEADER = /^("?)(?:question|q|问题)\1 *([,;\t])/i;

/**
 * Columns: question, answer, other phrasings separated by "|", and optionally "no" for a disabled entry. A header
 * line is recognised and skipped. Many spreadsheets write ";" between the columns, and copied cells have tabs; a
 * comma that could be either is then part of the text.
 */
export function parseFaqCsv(csv: string): { rows: FaqRow[]; skipped: number } {
  const { text, delimiter } = splitName(csv);
  const lines = parseCsv(
    text,
    delimiter ?? AFTER_HEADER.exec(text)?.[2] ?? findDelimiter(text, ['\t', ',', ';']),
  );
  if (/^(question|q|问题)$/i.test(lines[0]?.[0] ?? '')) lines.shift();
  const rows = lines
    .filter(([question, answer]) => question && answer)
    .map((line) => {
      const [question = '', answer = '', variants = '', enabled = ''] = line.map(unprotect);
      return {
        question: question.slice(0, 500),
        answer: answer.slice(0, 10_000),
        variants: variants
          .split(/(?<!\\)\|/)
          .map((variant) => variant.replaceAll('\\|', '|').trim().slice(0, 500))
          .filter(Boolean)
          .slice(0, 50),
        ...(enabled && { enabled: !/^(no|false|0|否)$/i.test(enabled) }),
      };
    });
  return { rows, skipped: lines.length - rows.length };
}
