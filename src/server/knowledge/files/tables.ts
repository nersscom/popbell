import { sizeOf } from '../chunk.ts';
import { MAX_TEXT } from './parts.ts';

/** One row of a sheet. A merged cell stands in every place that it covers. */
export interface Row {
  cells: string[];
  /** Places that a cell further left reaches into. */
  merged?: boolean[];
}

/** Wider tables are hard to follow without lines, for models too. Then every value carries the name of its column. */
const MAX_COLUMNS = 8;
const MAX_ROW = 200;
const MAX_LABEL = 60;
/** The size of a passage, see chunk.ts. A longer row becomes several entries that each start with its first column. */
const MAX_ENTRY = 350;
const HAN = /\p{Script=Han}/u;

/**
 * A sheet can hold several tables, with titles above, notes below and labels between the rows. They are separated by
 * empty rows (null) here. A table that goes on after an empty row keeps its column names.
 */
export function sheet(rows: (Row | null)[]): string {
  const blocks: string[] = [];
  let head: Head | null = null;
  let length = 0;
  for (const group of splitAtNull(rows)) {
    if (length > MAX_TEXT) break;
    const result = readTable(group, head);
    head = result.head;
    blocks.push(...result.blocks);
    for (const block of result.blocks) length += block.length;
  }
  return blocks.join('\n\n');
}

interface Head {
  /** Places in the sheet, and the names by place. */
  columns: number[];
  names: string[];
}

function readTable(group: Row[], previous: Head | null): { head: Head | null; blocks: string[] } {
  const blocks: string[] = [];
  let start = 0;
  while (start < group.length && valuesOf(group[start]!).length === 1) {
    blocks.push(valuesOf(group[start++]!)[0]!);
  }
  if (start === group.length) return { head: previous, blocks: [blocks.join('\n')] };

  const columns = usedColumns(group.slice(start));
  const rows = group.slice(start).map(({ cells, merged }) => ({
    cells: columns.map((i) => cells[i] ?? ''),
    merged: columns.map((i) => merged?.[i] ?? false),
  }));
  const isContinued =
    previous !== null && columns[0]! >= previous.columns[0]! && columns.at(-1)! <= previous.columns.at(-1)!;
  const height = isHead(rows, isContinued) ? headHeight(rows) : 0;
  let head = isContinued ? previous : null;
  if (height > 0) {
    const names: string[] = [];
    joinRows(rows.slice(0, height)).forEach((name, i) => {
      names[columns[i]!] = name;
    });
    head = { columns, names };
  }
  const names = head && columns.map((i) => head.names[i] ?? '');

  let pending: string[][] = [];
  const flush = () => {
    if (pending.length > 0)
      blocks.push(names ? formatTable(names, pending) : pending.map(plainEntry).join('\n'));
    pending = [];
  };
  const body = rows.slice(height);
  const labels = body.map(labelOf);
  for (const [i, { cells }] of body.entries()) {
    const label = labels[i]!;
    if (label === null) {
      pending.push(cells);
      continue;
    }
    flush();
    // "Coffee machines" across the whole table names the rows below. Without any, or in many words, it is a note.
    const isHeading = labels[i + 1] === null && label.length <= MAX_LABEL;
    blocks.push(isHeading ? `### ${label.replace(/\n/g, ' ')}` : label);
  }
  flush();
  return { head, blocks };
}

/** Leaves out empty columns, and those that only widen the cell on their left in every row. */
function usedColumns(rows: Row[]): number[] {
  const width = Math.max(...rows.map(({ cells }) => cells.length));
  return Array.from({ length: width }, (_, i) => i).filter((i) =>
    rows.some(({ cells, merged }) => cells[i] && !merged?.[i]),
  );
}

/** Words side by side, above rows. */
function isHead(rows: Row[], isContinued: boolean): boolean {
  const [row, ...below] = rows as [Row, ...Row[]];
  if (below.length === 0 || valuesOf(row).length < 2 || row.cells.some(isAmount)) return false;
  // After an empty row, words alone could be the next entry of the same table.
  return !isContinued || below.some(({ cells }) => cells.some((cell, i) => isAmount(cell) && row.cells[i]));
}

/** "¥1,299.00", "15%" or "20 kg". Years, months and ranges such as "10-49" can be names of columns. */
function isAmount(text: string): boolean {
  return (
    /^[^\p{L}\d]*\d[\d,]*(\.\d+)?\s*(%|\p{L}{0,3})$/u.test(text) && !/^(19|20)\d\d$|[年月日周季]$/.test(text)
  );
}

/** Two rows when names such as "Price" reach over "Retail" and "Wholesale". */
function headHeight(rows: Row[]): number {
  const isSplit = rows[0]!.merged?.some(Boolean) ?? false;
  const second = rows[1]!;
  return isSplit && rows.length > 2 && !second.cells.some(isAmount) ? 2 : 1;
}

const joinRows = (rows: Row[]): string[] =>
  rows[0]!.cells.map((_, i) => [...new Set(rows.map(({ cells }) => cells[i]!).filter(Boolean))].join(' '));

/** The text of a cell that begins on the left, reaches over at least half of the table, and is alone in its row. */
function labelOf(row: Row): string | null {
  const width = 1 + (row.merged?.filter(Boolean).length ?? 0);
  const isWide = width > 1 && width * 2 >= row.cells.length;
  return isWide && row.cells[0] && valuesOf(row).length === 1 ? row.cells[0] : null;
}

/** The texts of a row, where a merged cell counts once. */
const valuesOf = ({ cells, merged }: Row) => cells.filter((cell, i) => cell !== '' && !merged?.[i]);

function splitAtNull(rows: (Row | null)[]): Row[][] {
  const groups: Row[][] = [[]];
  for (const row of rows) {
    if (row) groups.at(-1)!.push(row);
    else if (groups.at(-1)!.length > 0) groups.push([]);
  }
  return groups.filter((group) => group.length > 0);
}

// ------------------------------------------------------------- writing

/**
 * chunk.ts repeats the first row of a Markdown table in every passage, so no passage has values without names. Tables
 * that are too wide for that become a list with the names in every entry.
 */
function formatTable(head: string[], rows: string[][]): string {
  const total = rows.reduce((sum, row) => sum + sizeOf(row.join(' ')), 0);
  const isWide = head.length > MAX_COLUMNS || total / rows.length > MAX_ROW;
  if (isWide) {
    const entries: string[] = [];
    let length = 0;
    for (const row of rows) {
      const entry = namedEntry(head, row);
      entries.push(entry);
      length += entry.length;
      if (length > MAX_TEXT) break;
    }
    return entries.join('\n');
  }
  const line = (cells: string[]) => `| ${cells.map(cellText).join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

/** A bar would start a new column, and nothing that reads the table later knows an escaped one. */
const cellText = (cell: string) => cell.replace(/\s*\n\s*/g, ' ').replaceAll('|', '｜');

function namedEntry(head: string[], row: string[]): string {
  const separator = HAN.test(head.join('')) ? '；' : '; ';
  const pairs = row.flatMap((cell, i) => {
    const text = cellText(cell);
    return text ? [head[i] ? `${cellText(head[i])}: ${text}` : text] : [];
  });
  // A cell that covers several columns of the same name says the same again.
  const [key, ...others] = pairs.filter((pair, i) => pair !== pairs[i - 1]);
  if (key === undefined) return '';
  const entries: string[][] = [[key]];
  let size = sizeOf(key);
  for (const pair of others) {
    size += sizeOf(pair);
    if (size > MAX_ENTRY && entries.at(-1)!.length > 1) {
      entries.push([key]);
      size = sizeOf(key) + sizeOf(pair);
    }
    entries.at(-1)!.push(pair);
  }
  return entries.map((entry) => `- ${entry.join(separator)}`).join('\n');
}

/** A row of a table without column names. */
function plainEntry(cells: string[]): string {
  const values = cells.filter(Boolean).map(cellText);
  const separator = HAN.test(values.join('')) ? '；' : '; ';
  return `- ${values.join(values.length === 2 ? ': ' : separator)}`;
}
