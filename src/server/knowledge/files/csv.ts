import type { FileParts } from './parts.ts';
import { type Row, sheet } from './tables.ts';
import { decodeText } from './text.ts';

const DELIMITERS = [',', ';', '\t', '|'];
const MAX_COLUMNS = 256;
const SAMPLE_ROWS = 20;
const SAMPLE_CHARS = 100_000;
const QUOTED = /(^|[,;\t|\r\n]) *"[^"]*(?:""[^"]*)*"/g;
/** "Two, at most three", "4,90": a sentence or a number rather than two cells. */
const IN_TEXT = /[,;](?= )|(?<=\d)[,;](?=\d)/g;

export function readCsv(data: Uint8Array, maxChars: number): FileParts {
  const { text, delimiter } = splitName(decodeText(data));
  const rows: (Row | null)[] = [];
  let chars = 0;
  let cut = false;
  for (const cells of parseRows(text, delimiter ?? findDelimiter(text))) {
    if (cells.length > MAX_COLUMNS && cells.pop()) cut = true;
    chars += cells.join('   ').length;
    if (chars > maxChars) {
      cut = true;
      break;
    }
    rows.push(cells.some(Boolean) ? { cells } : null);
  }
  return { title: '', parts: [sheet(rows)], problem: cut ? 'cut' : null };
}

/** Excel understands a first line "sep=;" and never shows it. */
export function splitName(csv: string): { text: string; delimiter?: string } {
  const text = csv.replace(/^\ufeff/, '');
  const named = /^sep=(.)\r?\n/i.exec(text);
  return named ? { text: text.slice(named[0].length), delimiter: named[1] } : { text };
}

/** The one that gives most rows the same number of cells, also without those of a text. Of equals the first. */
export function findDelimiter(text: string, delimiters = DELIMITERS): string {
  const lines = text
    .slice(0, SAMPLE_CHARS)
    .replace(QUOTED, '$1')
    .split(/[\r\n]+/, SAMPLE_ROWS);
  const separating = lines.map((line) => line.replace(IN_TEXT, ''));
  let best = ',';
  let most = 0;
  for (const delimiter of delimiters) {
    const score = alike(lines, delimiter) + alike(separating, delimiter);
    if (score > most) {
      best = delimiter;
      most = score;
    }
  }
  return best;
}

function alike(lines: string[], delimiter: string): number {
  const widths = new Map<number, number>();
  for (const line of lines) {
    const cells = line.split(delimiter).length;
    if (cells > 1) widths.set(cells, (widths.get(cells) ?? 0) + 1);
  }
  return Math.max(0, ...widths.values());
}

/** Quoted cells may hold delimiters, line breaks and doubled quotes. A quote inside other text is only a character. */
function* parseRows(text: string, delimiter: string): Generator<string[]> {
  let cells: string[] = [];
  let pos = 0;
  const add = (cell: string) => {
    // One more shows that there are too many.
    if (cells.length <= MAX_COLUMNS) cells.push(cell.replace(/\r\n?/g, '\n').trim());
  };
  while (pos < text.length) {
    let cell = '';
    if (text[pos] === '"') {
      pos++;
      for (;;) {
        const end = text.indexOf('"', pos);
        cell += text.slice(pos, end < 0 ? undefined : end);
        pos = end < 0 ? text.length : end + 1;
        if (text[pos] !== '"') break;
        cell += '"';
        pos++;
      }
    }
    // Up to the next delimiter, also what stands behind a closing quote.
    const start = pos;
    while (pos < text.length && text[pos] !== delimiter && text[pos] !== '\n' && text[pos] !== '\r') pos++;
    add(cell + text.slice(start, pos));
    if (text[pos] === delimiter) {
      pos++;
      continue;
    }
    pos += text[pos] === '\r' && text[pos + 1] === '\n' ? 2 : 1;
    yield cells;
    cells = [];
  }
  if (cells.length > 0) yield cells;
}
