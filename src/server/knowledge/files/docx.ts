import { type Block, headingLine, joinBlocks, link, struck } from './markdown.ts';
import { type Numbering, readNumbering } from './numbering.ts';
import { type Package, type Relation, related } from './office.ts';
import type { FileParts } from './parts.ts';
import { type Row, sheet } from './tables.ts';
import {
  at,
  attr,
  childElements,
  childrenOf,
  elements,
  findAll,
  isOn,
  parseXml,
  prefixed,
  textOf,
  type Xml,
} from './xml.ts';

const MAX_HEADING = 120;
const MAX_SPAN = 64;
/** "Heading 1" in the languages in which Word writes style names. */
const HEADING =
  /^(?:heading|标题|標題|見出し|제목|überschrift|titre|título|titolo|kop|rubrik|заголовок)\s*([1-9])$/i;
const TITLE = /^(title|标题|標題|文档标题|表題|제목)$/i;
const CONTENTS = /^(toc|目录|目錄|目次)\s*(\d|heading|标题)?/i;
/** Deleted text, properties, and reading aids above characters. */
const SKIPPED = new Set(['del', 'moveFrom', 'pPr', 'rPr', 'sdtPr', 'sdtEndPr', 'rt', 'delText']);

interface Style {
  heading: number;
  isContents: boolean;
  numbering: Xml | undefined;
}

interface Paragraph extends Block {
  /** All of its text is bold. */
  isBold?: boolean;
}

export function readDocx(file: Package, maxChars: number): FileParts {
  const relations = file.relations(file.main);
  const part = (type: string) => file.xml(related(relations, type) ?? '');
  const reader = createReader({
    relations,
    styles: readStyles(part('styles')),
    numbering: readNumbering(part('numbering')),
    notes: new Map([...readNotes(part('footnotes'), 'footnote'), ...readNotes(part('endnotes'), 'endnote')]),
  });

  const blocks: Paragraph[] = [];
  let chars = 0;
  let cut = false;
  // Each paragraph and table of the body on its own: a long document is never in memory as a whole.
  for (const element of elements(file.mainXml, new Set(['p', 'tbl', 'sdt']))) {
    for (const block of reader.blocks([element])) {
      chars += block.text.length + 2;
      blocks.push(block);
    }
    cut = chars > maxChars;
    if (cut) break;
  }
  return { title: file.title, parts: [joinBlocks(withHeadings(blocks))], problem: cut ? 'cut' : null };
}

/** Many people make headings by hand, as short bold lines. They count when the document has no real ones. */
function withHeadings(blocks: Paragraph[]): Block[] {
  if (blocks.some(({ kind }) => kind === 'heading')) return blocks;
  const isHeading = ({ kind, text, isBold }: Paragraph, i: number) =>
    kind === 'text' &&
    isBold &&
    text.length <= 40 &&
    !/\n|[。；;，,：:！!]$/.test(text) &&
    blocks[i + 1] !== undefined;
  // A text that is bold as a whole has none.
  if (blocks.filter(isHeading).length * 2 > blocks.length) return blocks;
  return blocks.map((block, i) =>
    isHeading(block, i) ? { kind: 'heading', text: headingLine(2, block.text) } : block,
  );
}

function readStyles(xml: string | null): Map<string, Style> {
  const elements = new Map(
    childrenOf(xml ? parseXml(xml) : undefined, 'style').map((style) => [
      attr(style, 'styleId') ?? '',
      style,
    ]),
  );
  const out = new Map<string, Style>();
  for (const [id, element] of elements) {
    let level: number | null = null;
    let isContents = false;
    let numbering: Xml | undefined;
    let current: Xml | undefined = element;
    // A style inherits what it does not say itself.
    for (let depth = 0; current && depth < 10; depth++) {
      const name = attr(at(current, 'name'), 'val') ?? '';
      const outline = attr(at(current, 'pPr', 'outlineLvl'), 'val');
      const named = HEADING.exec(name)?.[1] ?? (TITLE.test(name) ? '1' : undefined);
      level ??= outline !== undefined ? Number(outline) + 1 : named ? Number(named) : null;
      isContents ||= CONTENTS.test(name);
      numbering ??= at(current, 'pPr', 'numPr');
      current = elements.get(attr(at(current, 'basedOn'), 'val') ?? '');
    }
    out.set(id, { heading: level !== null && level <= 9 ? level : 0, isContents, numbering });
  }
  return out;
}

function readNotes(xml: string | null, name: string): [string, string][] {
  return childrenOf(xml ? parseXml(xml) : undefined, name).flatMap((note) => {
    // The lines above the notes are stored as notes too.
    if (attr(note, 'type') !== undefined && attr(note, 'type') !== 'normal') return [];
    const text = findAll(note, 't').map(textOf).join('').trim();
    return text ? [[`${name} ${attr(note, 'id')}`, text] as [string, string]] : [];
  });
}

function createReader(document: {
  relations: Map<string, Relation>;
  styles: Map<string, Style>;
  numbering: Numbering;
  notes: Map<string, string>;
}) {
  const { relations, styles, numbering, notes } = document;

  function blocks(content: Xml[]): Paragraph[] {
    return content.flatMap((element) => {
      switch (element.name) {
        case 'p':
          return paragraph(element);
        case 'tbl':
          return table(element);
        case 'sdt': {
          const gallery = attr(at(element, 'sdtPr', 'docPartObj', 'docPartGallery'), 'val');
          if (gallery === 'Table of Contents') return [];
          return blocks(childElements(at(element, 'sdtContent') ?? element));
        }
        case 'AlternateContent':
          return blocks(alternative(element));
        default:
          return SKIPPED.has(element.name) ? [] : blocks(childElements(element));
      }
    });
  }

  function paragraph(element: Xml): Paragraph[] {
    const properties = at(element, 'pPr');
    const style = styles.get(attr(at(properties, 'pStyle'), 'val') ?? '');
    if (style?.isContents) return [];
    const { text, boxes, isBold } = inline(element);
    const inBoxes = blocks(boxes);
    // An empty item has a number too, so it is counted before it is left out.
    const label = labelOf(at(properties, 'numPr') ?? style?.numbering, style?.numbering);
    if (!text) return inBoxes;
    const outline = attr(at(properties, 'outlineLvl'), 'val');
    const heading = outline === undefined ? (style?.heading ?? 0) : (Number(outline) + 1) % 10;
    if (heading > 0 && text.length <= MAX_HEADING) {
      const numbered = label.text && label.text !== '-' ? `${label.text} ${text}` : text;
      return [{ kind: 'heading', text: headingLine(heading, numbered) }, ...inBoxes];
    }
    // "1、" is a list as well, but not in Markdown.
    const marker = label.text.replace(/^(\d+)[、．]$/, '$1.');
    if (marker === '-' || /^\d+[.)]$/.test(marker)) {
      const indent = '  '.repeat(label.level);
      const lines = text.replace(/\n+/g, `\n${indent}  `);
      return [{ kind: 'item', text: `${indent}${marker} ${lines}` }, ...inBoxes];
    }
    return [{ kind: 'text', text: marker ? `${marker} ${text}` : text, isBold }, ...inBoxes];
  }

  function labelOf(own: Xml | undefined, inherited: Xml | undefined): { text: string; level: number } {
    const setting = (name: string) => attr(at(own, name), 'val') ?? attr(at(inherited, name), 'val');
    const list = setting('numId');
    const level = Number(setting('ilvl') ?? 0);
    return { text: list ? numbering.next(list, level).trim() : '', level };
  }

  /** The text of a paragraph, and the text boxes that hang on it. */
  function inline(paragraphElement: Xml): { text: string; boxes: Xml[]; isBold: boolean } {
    let out: string[] = [];
    const boxes: Xml[] = [];
    let isBold = true;
    /** Fields such as links: a code, and behind the separator the text that it produced. */
    const fields: { code: string; start: number }[] = [];

    const visit = (element: Xml): void => {
      switch (element.name) {
        case 'r': {
          const look = at(element, 'rPr');
          if (isOn(at(look, 'vanish'))) return;
          const start = out.length;
          for (const child of childElements(element)) visit(child);
          const added = out.splice(start).join('');
          if (added.trim() && !isOn(at(look, 'b'))) isBold = false;
          const isStruck = isOn(at(look, 'strike')) || isOn(at(look, 'dstrike'));
          out.push(isStruck ? struck(added) : added);
          return;
        }
        case 't':
          out.push(textOf(element));
          return;
        case 'tab':
        case 'ptab':
          out.push(' ');
          return;
        case 'br':
          if (!attr(element, 'type') || attr(element, 'type') === 'textWrapping') out.push('\n');
          return;
        case 'cr':
          out.push('\n');
          return;
        case 'noBreakHyphen':
          out.push('-');
          return;
        case 'footnoteReference':
        case 'endnoteReference': {
          const note = notes.get(`${element.name.replace('Reference', '')} ${attr(element, 'id')}`);
          if (note) out.push(/\p{Script=Han}/u.test(note) ? `（注：${note}）` : ` (Note: ${note})`);
          return;
        }
        case 'hyperlink': {
          const start = out.length;
          for (const child of childElements(element)) visit(child);
          const relation = relations.get(prefixed(element, 'id') ?? '');
          if (relation?.external)
            out = [...out.slice(0, start), link(out.slice(start).join(''), relation.target)];
          return;
        }
        case 'instrText': {
          const field = fields.at(-1);
          if (field) field.code += textOf(element);
          return;
        }
        case 'fldChar': {
          const type = attr(element, 'fldCharType');
          if (type === 'begin') fields.push({ code: '', start: out.length });
          else if (type === 'separate' && fields.length > 0) fields.at(-1)!.start = out.length;
          else if (type === 'end') {
            const field = fields.pop();
            const address = /^\s*HYPERLINK\s+"([^"]+)"/i.exec(field?.code ?? '')?.[1];
            if (field && address) out.push(link(out.splice(field.start).join(''), address));
          }
          return;
        }
        case 'txbxContent':
          boxes.push(...childElements(element));
          return;
        case 'AlternateContent':
          for (const child of alternative(element)) visit(child);
          return;
        default:
          if (!SKIPPED.has(element.name)) for (const child of childElements(element)) visit(child);
      }
    };
    for (const child of childElements(paragraphElement)) visit(child);
    const text = out
      .join('')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .trim();
    return { text, boxes, isBold };
  }

  function table(element: Xml): Paragraph[] {
    /** Text of the row above in each column, for cells that are merged with it. */
    const above: string[] = [];
    const rows: Row[] = [];
    const cellBlocks: Paragraph[] = [];
    for (const line of findAll(element, 'tr')) {
      if (at(line, 'trPr', 'del')) continue;
      const cells: string[] = [];
      const merged: boolean[] = [];
      const skipped = Number(attr(at(line, 'trPr', 'gridBefore'), 'val') ?? 0);
      for (let i = 0; i < Math.min(skipped, MAX_SPAN); i++) cells.push('');
      for (const cell of findAll(line, 'tc')) {
        const properties = at(cell, 'tcPr');
        const vertical = at(properties, 'vMerge');
        const isContinued = vertical !== undefined && attr(vertical, 'val') !== 'restart';
        const inCell = isContinued ? [] : blocks(childElements(cell));
        cellBlocks.push(...inCell);
        const text = isContinued
          ? (above[cells.length] ?? '')
          : inCell.map((block) => block.text.replace(/^#+ /, '')).join('\n');
        const span = Math.min(Math.max(Number(attr(at(properties, 'gridSpan'), 'val') ?? 1), 1), MAX_SPAN);
        for (let i = 0; i < span; i++) {
          above[cells.length] = text;
          merged[cells.length] = i > 0;
          cells.push(text);
        }
      }
      rows.push({ cells, merged });
    }
    // A single column only draws a frame around ordinary text.
    if (rows.every(({ cells }) => cells.length < 2)) return cellBlocks;
    const text = sheet(rows);
    return text ? [{ kind: 'table', text }] : [];
  }

  return { blocks };
}

/** The same content for new and old programs: only one of them counts. */
function alternative(element: Xml): Xml[] {
  return childElements(at(element, 'Choice') ?? at(element, 'Fallback') ?? { ...element, children: [] });
}
