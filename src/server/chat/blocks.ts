export interface Block {
  kind: 'text' | 'list' | 'table' | 'code';
  /** Verbatim Markdown. */
  text: string;
  /** Nearest heading above the block, inside the same text. */
  heading: string | null;
}

/** Longer lines are text, whatever they start with. */
const MAX_HEADING = 500;
const ITEM = /^\s*([-*+•]|\d{1,3}[.)、])\s+/;
const FENCE = /^\s*(```|~~~)/;

/** The crawler stores tables as "a | b | c" lines, uploaded Markdown has leading pipes. */
const isRow = (line: string | undefined) => line !== undefined && /^\s*\|| \| /.test(line);

/** The closing "#" are cut by hand: a pattern would try every way to split a long run of them. */
function headingOf(line: string): { level: number; title: string } | null {
  const mark = line.length <= MAX_HEADING && /^(#{1,6})\s+/.exec(line);
  if (!mark) return null;
  let end = line.length;
  while (line[end - 1] === '#') end--;
  const title = line.slice(mark[0].length, end).trim();
  return title ? { level: mark[1]!.length, title } : null;
}

export const headingsOf = (markdown: string) =>
  markdown.split('\n').flatMap((line) => headingOf(line.trimEnd()) ?? []);

/** Splits Markdown into the units an answer may quote. A list or table keeps the sentence that introduces it. */
export function splitBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let heading: string | null = null;
  let current: Block | null = null;
  let gap = false;

  const flush = () => {
    if (current?.text.trim()) blocks.push(current);
    current = null;
  };
  const add = (kind: Block['kind'], line: string) => {
    if (current?.kind === kind && !(gap && kind === 'text')) {
      current.text += `\n${line}`;
      return;
    }
    const intro: Block | null = current;
    if (
      kind !== 'text' &&
      intro?.kind === 'text' &&
      intro.text.length < 160 &&
      /[:：]\s*$/.test(intro.text)
    ) {
      current = { kind, text: `${intro.text}\n${kind === 'list' ? '' : '\n'}${line}`, heading };
      return;
    }
    flush();
    current = { kind, text: line, heading };
  };

  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    const found = headingOf(line);
    if (found) {
      flush();
      heading = found.title;
    } else if (FENCE.test(line)) {
      const fence = [line];
      while (++i < lines.length) {
        fence.push(lines[i]!);
        if (FENCE.test(lines[i]!)) break;
      }
      add('code', fence.join('\n'));
      flush();
    } else if (line.trim() === '') {
      gap = true;
      continue;
    } else if (isRow(line) && ((current as Block | null)?.kind === 'table' || isRow(lines[i + 1]))) {
      add('table', line);
    } else if (ITEM.test(line)) add('list', line);
    // An indented line or one directly below an item continues that item.
    else if ((current as Block | null)?.kind === 'list' && (/^\s{2,}/.test(line) || !gap)) add('list', line);
    else add('text', line);
    gap = false;
  }
  flush();
  return blocks;
}

/** The items of a list, each with the lines that belong to it, after the sentence that introduces them. */
export function listItems(list: string): { intro: string; items: string[] } {
  const lines = list.split('\n');
  const start = Math.max(
    0,
    lines.findIndex((line) => ITEM.test(line)),
  );
  // Items of an inner list stay with the item above them.
  const indent = /^\s*/.exec(lines[start]!)![0].length;
  const items: string[] = [];
  for (const line of lines.slice(start)) {
    if (items.length === 0 || (ITEM.test(line) && /^\s*/.exec(line)![0].length <= indent)) items.push(line);
    else items.push(`${items.pop()}\n${line}`);
  }
  return { intro: lines.slice(0, start).join('\n'), items };
}

const SENTENCE_MARK = /[。！？!?.;；，,:：\d]/;

/** A short line without punctuation, such as "参数" or "PRICES / 价格", is a caption. */
export const isLabel = (text: string, max = 12) => text.length <= max && !SENTENCE_MARK.test(text);

/** Neither the head of a table nor the line below it. */
export const isBodyRow = (line: string, i: number, lines: string[]) =>
  /[\p{L}\p{N}]/u.test(line) && line.includes('|') && i > lines.findIndex((row) => row.includes('|'));

/** Rows of cells. The first row is the head. */
export function tableRows(table: string): string[][] {
  const rows = table
    .split('\n')
    .filter((line) => isRow(line) && !/^[\s|:-]+$/.test(line))
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
  const width = Math.max(...rows.map((row) => row.length));
  // An empty first head cell is lost when the text is trimmed.
  return rows.map((row, i) => {
    const gap = Array<string>(width - row.length).fill('');
    return i === 0 ? [...gap, ...row] : [...row, ...gap];
  });
}

/** The first real paragraph. Short lines above it are labels and slogans. */
export function introOf(markdown: string): string | null {
  return splitBlocks(markdown).find((block) => block.kind === 'text' && block.text.length > 15)?.text ?? null;
}

/** Keeps the end mark with its sentence. A dot counts only before a space, so "1.5" and "a.b" stay whole. */
export function splitSentences(text: string): string[] {
  return (text.match(/[^。！？!?\n]+?(?:[。！？!?]+[”"』」）)]*|\.(?=\s|$)|\n|$)/g) ?? []).filter((s) =>
    s.trim(),
  );
}
