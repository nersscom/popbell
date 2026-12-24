export interface Chunk {
  /** "Parent › Child", or null above the first heading. */
  heading: string | null;
  /** Text as it stands on the page, without heading markers. */
  text: string;
}

/** Sizes count one per CJK character and 1.6 per other word: 400 is 400 Chinese characters or 250 English words. */
const TARGET = 400;
const MAX = 500;
const OVERLAP = 60;
/** A code block or row up to this size stays whole. */
const WHOLE = 1200;
const MAX_CHUNKS = 2000;
/** A longer first line is not repeated: one word can be as long as the whole document. */
const MAX_HEAD = 1000;

interface Block {
  kind: 'text' | 'list' | 'table' | 'code';
  text: string;
}
interface Section {
  path: string[];
  blocks: Block[];
}

/** Every section is cut on its own: a short question and answer stays one passage and one source. */
export function chunkMarkdown(markdown: string, title = ''): Chunk[] {
  const chunks: Chunk[] = [];
  for (const { path, blocks } of parseSections(markdown)) {
    const below = path[0] === title ? path.slice(1) : path;
    const heading = below.join(' › ').slice(0, 300) || null;
    for (const text of pack(blocks)) if (chunks.length < MAX_CHUNKS) chunks.push({ heading, text });
  }
  return chunks;
}

/** A heading line of Markdown. Longer lines are text that happens to start with "#". */
export function parseHeading(line: string): { level: number; text: string } | null {
  const marks = line.length > 500 ? null : /^(#{1,6})\s+(?=\S)/.exec(line);
  if (!marks) return null;
  const text = line.slice(marks[0].length).trimEnd();
  let end = text.length;
  while (text[end - 1] === '#') end--;
  return { level: marks[1]!.length, text: text.slice(0, end).trimEnd() || text };
}

export function sizeOf(text: string): number {
  const cjk =
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0;
  const words = text.match(
    /[^\s\p{P}\p{S}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
  );
  return cjk + (words?.length ?? 0) * 1.6;
}

// ------------------------------------------------------------- reading Markdown

function parseSections(markdown: string): Section[] {
  const sections: Section[] = [];
  const path: { level: number; text: string }[] = [];
  let blocks: Block[] = [];
  let paragraph: string[] = [];

  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push(classify(paragraph));
    paragraph = [];
  };
  const endSection = () => {
    endParagraph();
    if (blocks.length > 0) sections.push({ path: path.map((p) => p.text), blocks });
    blocks = [];
  };

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (fence) {
      endParagraph();
      let end = i + 1;
      while (end < lines.length && !lines[end]!.trim().startsWith(fence)) end++;
      blocks.push({ kind: 'code', text: lines.slice(i, end + 1).join('\n') });
      i = end;
      continue;
    }
    const heading = parseHeading(line);
    if (heading) {
      endSection();
      while (path.length > 0 && path.at(-1)!.level >= heading.level) path.pop();
      path.push(heading);
    } else if (line.trim() === '') endParagraph();
    // Rules and the |---|---| line of a Markdown table carry no text.
    else if (!/^[\s|:*_-]*$/.test(line)) {
      paragraph.push(line.replace(/!\[([^[\]]{0,200})\]\([^()\s]{0,2000}\)/g, '$1').trimEnd());
    }
  }
  endSection();
  return sections;
}

function classify(lines: string[]): Block {
  const text = lines.join('\n');
  const isRow = (line: string) => line.includes(' | ') || /^\s*\|.*\|\s*$/.test(line);
  if (lines.every(isRow)) return { kind: 'table', text };
  if (/^\s*([-*+•]|\d+[.)])\s/.test(lines[0]!)) return { kind: 'list', text };
  return { kind: 'text', text };
}

// ------------------------------------------------------------- packing

/** Joins blocks up to the target size and splits the ones that are too long. */
function pack(blocks: Block[]): string[] {
  const out: string[] = [];
  let current = '';
  let last = '';
  let size = 0;
  let fresh = false;

  const flush = (overlap: boolean) => {
    // An overlap alone repeats what the previous chunk already said.
    if (fresh) out.push(current.trim());
    current = overlap ? lastSentence(last) : '';
    size = sizeOf(current);
    fresh = false;
  };

  for (const block of blocks) {
    const isText = block.kind === 'text';
    const parts = sizeOf(block.text) > (block.kind === 'code' ? WHOLE : MAX) ? split(block) : [block.text];
    parts.forEach((part, i) => {
      const partSize = sizeOf(part);
      const isFull = size + partSize > (isText ? TARGET : MAX);
      // Parts of a table or list that had to be split do not go into one chunk again.
      if (fresh && (isFull || (!isText && i > 0))) flush(isText);
      // Parts of one paragraph continue without a break: the text stays as it is on the page.
      current += (current && !(isText && i > 0) ? '\n\n' : '') + part;
      last = part;
      size += partSize;
      fresh = true;
    });
  }
  flush(false);
  return out.filter(Boolean);
}

function split(block: Block): string[] {
  if (block.kind === 'text') return group(sentences(block.text), '', '');
  const lines = block.text.split('\n').flatMap((line) => (sizeOf(line) > WHOLE ? hardSplit(line) : [line]));
  if (block.kind === 'list') return group(lines, '\n', '');
  const first = lines[0]!;
  if (block.kind === 'table') {
    return first.length > MAX_HEAD ? group(lines, '\n', '') : group(lines.slice(1), '\n', first);
  }
  const fence = /^\s*(`{3,20}|~{3,20})/.exec(first)![1]!;
  const body = lines.slice(1, lines.at(-1)!.trim() === fence ? -1 : undefined);
  return group(body, '\n', '').map((part) => `${first.slice(0, MAX_HEAD)}\n${part}\n${fence}`);
}

/** Packs pieces up to the target size. `head`, a table's first row, is repeated because rows mean little without it. */
function group(pieces: string[], glue: string, head: string): string[] {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const piece of pieces) {
    const pieceSize = sizeOf(piece);
    if (current && size + pieceSize > TARGET) {
      out.push(current);
      current = '';
      size = 0;
    }
    if (!current && head) {
      current = head;
      size = sizeOf(head);
    }
    current += (current ? glue : '') + piece;
    size += pieceSize;
  }
  if (current) out.push(current);
  return out;
}

/** Sentences including their end marks and the space behind them, so that joining them restores the text. */
function sentences(text: string): string[] {
  const parts = text.match(/[^。！？!?；;\n.]*(?:[。！？!?；;\n]+["”’」』）)]*|\.(?=\s|$)\s*|\.|$)\s*/gu) ?? [
    text,
  ];
  return parts.filter(Boolean).flatMap((part) => (sizeOf(part) > MAX ? hardSplit(part) : [part]));
}

/** For text without any sentence end. Array.from keeps surrogate pairs together. */
function hardSplit(text: string): string[] {
  const chars = Array.from(text);
  const out: string[] = [];
  for (let start = 0; start < chars.length; ) {
    let end = Math.min(start + TARGET, chars.length);
    if (end < chars.length) {
      const space = chars.slice(start, end).findLastIndex((c) => /[\s，,、]/.test(c));
      if (space > TARGET / 2) end = start + space + 1;
    }
    out.push(chars.slice(start, end).join(''));
    start = end;
  }
  return out;
}

function lastSentence(block: string): string {
  if (/\n|```| \| /.test(block)) return '';
  const last = sentences(block).at(-1) ?? '';
  return sizeOf(last) <= OVERLAP ? last.trimStart() : '';
}
