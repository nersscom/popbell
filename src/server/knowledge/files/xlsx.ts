import { builtInFormat, formatNumber } from './number-format.ts';
import { type Package, related } from './office.ts';
import type { FileParts } from './parts.ts';
import { type Row, sheet } from './tables.ts';
import { Unreadable } from './unreadable.ts';
import { at, attr, childrenOf, elements, flag, parseXml, prefixed, textOf, type Xml } from './xml.ts';

const MAX_COLUMNS = 256;
const MAX_ROWS = 1_048_576;
/** Of a number format, as in Excel. It is read again for every cell. */
const MAX_FORMAT = 255;
/** Names that nobody chose. */
const DEFAULT_NAME = /^(sheet|table|工作表|表)[\s_-]*\d*$/i;

interface Workbook {
  strings: string[];
  /** The number format of each cell style. */
  formats: string[];
  from1904: boolean;
}

export function readXlsx(file: Package, maxChars: number): FileParts {
  const book = parseXml(file.mainXml);
  const relations = file.relations(file.main);
  const workbook: Workbook = {
    strings: readStrings(file.xml(related(relations, 'sharedStrings') ?? '')),
    formats: readFormats(file.xml(related(relations, 'styles') ?? '')),
    from1904: flag(at(book, 'workbookPr'), 'date1904'),
  };
  const names = childrenOf(at(book, 'sheets'), 'sheet');
  const out: string[] = [];
  let left = maxChars;
  let cut = false;
  let isCalculated = true;
  for (const entry of names) {
    if (/hidden/i.test(attr(entry, 'state') ?? '')) continue;
    const target = relations.get(prefixed(entry, 'id') ?? '');
    // Chart sheets have no cells.
    const xml = target?.type === 'worksheet' ? file.xml(target.target) : null;
    if (!xml) continue;
    if (left <= 0) {
      cut = true;
      break;
    }
    const result = readSheet(xml, workbook, left);
    cut ||= result.cut;
    isCalculated &&= result.isCalculated;
    const text = sheet(result.rows);
    if (!text) continue;
    const name = (attr(entry, 'name') ?? '').trim();
    const block = DEFAULT_NAME.test(name) ? text : `## ${name}\n\n${text}`;
    out.push(block);
    left -= block.length;
  }
  return {
    title: file.title,
    parts: [out.join('\n\n')],
    problem: cut ? 'cut' : isCalculated ? null : 'formulas',
  };
}

function readStrings(xml: string | null): string[] {
  const out: string[] = [];
  if (xml) for (const item of elements(xml, new Set(['si']))) out.push(richText(item));
  return out;
}

/** Text in pieces with their own look. Reading aids above Chinese or Japanese characters are left out. */
function richText(item: Xml): string {
  const pieces = item.children.flatMap((child) => {
    if (typeof child === 'string') return [];
    if (child.name === 't') return [textOf(child)];
    return child.name === 'r' ? childrenOf(child, 't').map(textOf) : [];
  });
  // Excel writes characters that XML does not allow as _x000D_.
  return pieces
    .join('')
    .replace(/_x([0-9a-f]{4})_/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/\r\n?/g, '\n');
}

function readFormats(xml: string | null): string[] {
  if (!xml) return [];
  const styles = parseXml(xml);
  const own = new Map(
    childrenOf(at(styles, 'numFmts'), 'numFmt').map((format) => [
      attr(format, 'numFmtId'),
      (attr(format, 'formatCode') ?? '').slice(0, MAX_FORMAT),
    ]),
  );
  return childrenOf(at(styles, 'cellXfs'), 'xf').map((style) => {
    const id = attr(style, 'numFmtId') ?? '0';
    return own.get(id) || builtInFormat(Number(id));
  });
}

interface Merge {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function readSheet(xml: string, workbook: Workbook, maxChars: number) {
  const { hidden, merges } = readLayout(xml);
  const rows: (Row | null)[] = [];
  /** Merges that cover the current row, with the text of their first cell. */
  let active: { merge: Merge; text: string }[] = [];
  let nextMerge = 0;
  let number = 0;
  let chars = 0;
  let isCalculated = true;
  let cut = false;

  for (const element of elements(xml, new Set(['row']))) {
    const previous = number;
    number = Number(attr(element, 'r') ?? previous + 1);
    if (!(number > previous && number <= MAX_ROWS)) throw new Unreadable('damaged');
    // Empty rows are usually not in the file at all.
    if (number > previous + 1) rows.push(null);

    const cells: string[] = [];
    let column = 0;
    for (const cell of childrenOf(element, 'c')) {
      column = columnOf(attr(cell, 'r') ?? '') || column + 1;
      const text = readCell(cell, workbook);
      if (column > MAX_COLUMNS) {
        if (!text) continue;
        cut = true;
        break;
      }
      if (text === null) isCalculated = false;
      cells[column - 1] = (text ?? '').trim();
    }

    const hasOwnText = cells.some(Boolean);
    active = active.filter(({ merge }) => merge.bottom >= number);
    for (; nextMerge < merges.length && merges[nextMerge]!.top <= number; nextMerge++) {
      const merge = merges[nextMerge]!;
      // Excel never writes merges that overlap. Only a file made to do harm has thousands for one row.
      const isFree = active.every(({ merge: { left, right } }) => right < merge.left || merge.right < left);
      if (merge.bottom >= number && isFree) active.push({ merge, text: cells[merge.left - 1] ?? '' });
    }
    const merged: boolean[] = [];
    for (const { merge, text } of active) {
      for (let i = merge.left; i <= merge.right; i++) {
        cells[i - 1] = text;
        merged[i - 1] = i > merge.left;
      }
    }
    // A row inside merged cells only draws them higher.
    if (flag(element, 'hidden') || (!hasOwnText && active.length > 0)) continue;

    const isShown = (_: unknown, i: number) => !hidden[i];
    const row: Row = {
      cells: Array.from(cells, (cell) => cell ?? '').filter(isShown),
      merged: Array.from(cells, (_, i) => merged[i] ?? false).filter(isShown),
    };
    if (!row.cells.some(Boolean)) {
      rows.push(null);
      continue;
    }
    chars += row.cells.join('   ').length;
    if (chars > maxChars) return { rows, isCalculated, cut: true };
    rows.push(row);
  }
  return { rows, isCalculated, cut };
}

/** Hidden columns and merged cells, sorted by row. Merged cells stand behind the rows in the file. */
function readLayout(xml: string): { hidden: boolean[]; merges: Merge[] } {
  const hidden: boolean[] = [];
  const merges: Merge[] = [];
  for (const element of elements(xml, new Set(['col', 'mergeCell']))) {
    if (element.name === 'col') {
      if (flag(element, 'hidden')) {
        const last = Math.min(Number(attr(element, 'max')), MAX_COLUMNS);
        for (let i = Number(attr(element, 'min')); i <= last; i++) hidden[i - 1] = true;
      }
      continue;
    }
    const range = /^([A-Z]{1,3})(\d{1,7}):([A-Z]{1,3})(\d{1,7})$/.exec(attr(element, 'ref') ?? '');
    if (!range) continue;
    const left = columnOf(range[1]!);
    const right = Math.min(columnOf(range[3]!), MAX_COLUMNS);
    if (left <= right) merges.push({ left, right, top: Number(range[2]), bottom: Number(range[4]) });
  }
  return { hidden, merges: merges.sort((a, b) => a.top - b.top) };
}

/** 1 for "A7", 28 for "AB3". 0 without a letter. */
function columnOf(reference: string): number {
  let column = 0;
  for (const letter of /^[A-Z]*/.exec(reference)![0]) column = column * 26 + letter.charCodeAt(0) - 64;
  return column;
}

/** As the cell looks in Excel. Null for a formula that no program has calculated yet. */
function readCell(cell: Xml, { strings, formats, from1904 }: Workbook): string | null {
  const type = attr(cell, 't');
  if (type === 'inlineStr') return richText(at(cell, 'is') ?? cell);
  const value = textOf(at(cell, 'v'));
  switch (type) {
    case 's':
      return strings[Number(value)] ?? '';
    case 'str':
      return value;
    case 'b':
      return value === '1' ? 'TRUE' : 'FALSE';
    // "#DIV/0!" tells a reader nothing.
    case 'e':
      return '';
    // An ISO date.
    case 'd':
      return value.replace('T', ' ').replace(/ 00:00:00(\.0+)?Z?$/, '');
  }
  if (value === '') return at(cell, 'f') ? null : '';
  const number = Number(value);
  if (Number.isNaN(number)) return value;
  return formatNumber(number, formats[Number(attr(cell, 's') ?? 0)] ?? 'General', from1904);
}
