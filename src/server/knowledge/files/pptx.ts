import { type Block, headingLine, joinBlocks, link, struck } from './markdown.ts';
import { type Package, type Relation, related } from './office.ts';
import type { FileParts } from './parts.ts';
import { type Row, sheet } from './tables.ts';
import {
  at,
  attr,
  childElements,
  childrenOf,
  findAll,
  flag,
  parseXml,
  prefixed,
  textOf,
  type Xml,
} from './xml.ts';

const HAN = /\p{Script=Han}/u;
const MAX_SPAN = 64;
/** Repeated on every slide. */
const DECORATION = new Set(['dt', 'ftr', 'sldNum', 'hdr']);

/** Slides in the order in which they are shown, without the hidden ones. */
export function readPptx(file: Package, maxChars: number): FileParts {
  const relations = file.relations(file.main);
  const order = findAll(parseXml(file.mainXml), 'sldId');
  const slides: string[][] = [];
  let chars = 0;
  let cut = false;
  for (const entry of order) {
    const path = relations.get(prefixed(entry, 'id') ?? '')?.target ?? '';
    const xml = file.xml(path);
    const slide = xml && parseXml(xml);
    if (!slide || /^(0|false)$/.test(attr(slide, 'show') ?? '')) continue;
    const [title, body] = readSlide(file, path, slide);
    chars += title.length + body.length;
    cut = chars > maxChars;
    if (cut) break;
    slides.push([title, body]);
  }
  const isChinese = HAN.test(slides.flat().join(''));
  const content = slides.flatMap(([title, body], i) => {
    if (!title && !body) return [];
    // Without a heading its text would seem to belong to the slide before.
    const heading = headingLine(2, title || (isChinese ? `第 ${i + 1} 页` : `Slide ${i + 1}`));
    return [body ? `${heading}\n\n${body}` : heading];
  });
  return { title: file.title, parts: [content.join('\n\n')], problem: cut ? 'cut' : null };
}

function readSlide(file: Package, path: string, slide: Xml): [title: string, body: string] {
  const relations = file.relations(path);
  const shapes = shapesOf(at(slide, 'cSld', 'spTree'));
  const titleShape = shapes.find((shape) => /^(ctrT|t)itle$/.test(roleOf(shape) ?? ''));
  const title = paragraphs(titleShape, relations)
    .map(({ text }) => text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const blocks: Block[] = [];
  for (const shape of shapes) {
    if (shape === titleShape || DECORATION.has(roleOf(shape) ?? '')) continue;
    if (shape.name === 'graphicFrame') blocks.push(...graphic(file, shape, relations));
    else blocks.push(...textBlocks(shape, relations));
  }

  const notesPath = related(relations, 'notesSlide');
  const notesXml = notesPath && file.xml(notesPath);
  if (notesXml) {
    const shape = shapesOf(at(parseXml(notesXml), 'cSld', 'spTree')).find((s) => roleOf(s) === 'body');
    const text = paragraphs(shape, new Map())
      .map((paragraph) => paragraph.text)
      .filter(Boolean)
      .join('\n');
    if (text) blocks.push({ kind: 'text', text: `${HAN.test(text) ? '备注：' : 'Notes: '}${text}` });
  }
  return [title, joinBlocks(blocks)];
}

/** All shapes with content, also those inside groups, from back to front: the order in which they were usually made. */
function shapesOf(tree: Xml | undefined): Xml[] {
  return (tree ? childElements(tree) : []).flatMap((element) => {
    if (element.name === 'grpSp') return shapesOf(element);
    // The same content for new and old programs: only one of them counts.
    if (element.name === 'AlternateContent')
      return shapesOf(at(element, 'Choice') ?? at(element, 'Fallback'));
    return ['sp', 'cxnSp', 'graphicFrame'].includes(element.name) ? [element] : [];
  });
}

/** What the layout uses a shape for, such as "title". A placeholder without a type is part of the content. */
function roleOf(shape: Xml): string | null {
  const place = at(shape, 'nvSpPr', 'nvPr', 'ph');
  return place ? (attr(place, 'type') ?? 'body') : null;
}

function textBlocks(shape: Xml, relations: Map<string, Relation>): Block[] {
  const lines = paragraphs(shape, relations).filter(({ text }) => text);
  const isContent = roleOf(shape) === 'body' && lines.length > 1;
  return lines.map(({ text, level, bullet }) => {
    if (!(bullet ?? isContent)) return { kind: 'text', text };
    const indent = '  '.repeat(level);
    return { kind: 'item', text: `${indent}- ${text.replace(/\n+/g, `\n${indent}  `)}` };
  });
}

interface Paragraph {
  text: string;
  level: number;
  /** Null when the layout decides. */
  bullet: boolean | null;
}

function paragraphs(shape: Xml | undefined, relations: Map<string, Relation>): Paragraph[] {
  return childrenOf(at(shape, 'txBody'), 'p').map((element) => {
    const look = at(element, 'pPr');
    const hasBullet = ['buChar', 'buAutoNum', 'buBlip'].some((name) => at(look, name));
    return {
      text: runs(element, relations),
      level: Math.min(Number(attr(look, 'lvl') ?? 0), 8),
      bullet: hasBullet ? true : at(look, 'buNone') ? false : null,
    };
  });
}

function runs(paragraph: Xml, relations: Map<string, Relation>): string {
  return childElements(paragraph)
    .map((run) => {
      if (run.name === 'br') return '\n';
      if (run.name !== 'r' && run.name !== 'fld') return '';
      const look = at(run, 'rPr');
      const text = textOf(at(run, 't'));
      const strike = attr(look, 'strike');
      const shown = strike && strike !== 'noStrike' ? struck(text) : text;
      const relation = relations.get(prefixed(at(look, 'hlinkClick'), 'id') ?? '');
      return relation?.external ? link(shown, relation.target) : shown;
    })
    .join('')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();
}

function graphic(file: Package, frame: Xml, relations: Map<string, Relation>): Block[] {
  const data = at(frame, 'graphic', 'graphicData');
  const grid = at(data, 'tbl');
  if (grid) {
    const text = sheet(tableRows(grid, relations));
    return text ? [{ kind: 'table', text }] : [];
  }
  // SmartArt keeps its texts in a part of its own.
  const diagram = relations.get(prefixed(at(data, 'relIds'), 'dm') ?? '')?.target;
  const xml = diagram && file.xml(diagram);
  if (!xml) return [];
  return findAll(parseXml(xml), 'pt').flatMap((point): Block[] => {
    const text = childrenOf(at(point, 't'), 'p')
      .map((paragraph) => runs(paragraph, relations))
      .filter(Boolean)
      .join(' ');
    return text ? [{ kind: 'item', text: `- ${text}` }] : [];
  });
}

function tableRows(grid: Xml, relations: Map<string, Relation>): Row[] {
  const above: string[] = [];
  return childrenOf(grid, 'tr').map((line) => {
    const cells: string[] = [];
    const merged: boolean[] = [];
    let left = 0;
    for (const cell of childrenOf(line, 'tc')) {
      const i = cells.length;
      const isCovered = flag(cell, 'hMerge') && left > 0;
      const text = isCovered
        ? cells[i - 1]!
        : flag(cell, 'vMerge')
          ? (above[i] ?? '')
          : childrenOf(at(cell, 'txBody'), 'p')
              .map((paragraph) => runs(paragraph, relations))
              .filter(Boolean)
              .join('\n');
      left = isCovered ? left - 1 : Math.min(Number(attr(cell, 'gridSpan') ?? 1), MAX_SPAN) - 1;
      above[i] = text;
      merged.push(isCovered);
      cells.push(text);
    }
    return { cells, merged };
  });
}
