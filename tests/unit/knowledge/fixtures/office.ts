/** Writes small Office files by hand, so that a test shows exactly what is in them. */
import { crc32, deflateRawSync } from 'node:zlib';

interface Options {
  /** General purpose flags of every entry. 1 says "encrypted". */
  flags?: number;
  isStored?: boolean;
}

export function zip(
  parts: Record<string, string | Uint8Array>,
  { flags = 0, isStored }: Options = {},
): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content as string);
    const packed = isStored ? data : deflateRawSync(data);
    const path = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(flags, 2);
    common.writeUInt16LE(isStored ? 0 : 8, 4);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, path, packed]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\0'), common, place, path]));
    files.push(local);
    offset += local.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, listed, end]);
}

const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** `links`: id → [type, target], where an address is external. */
export function rels(links: Record<string, [type: string, target: string]>): string {
  const items = Object.entries(links).map(([id, [type, target]]) => {
    const mode = /^\w+:/.test(target) ? ' TargetMode="External"' : '';
    return `<Relationship Id="${id}" Type="${TYPES}/${type}" Target="${target}"${mode}/>`;
  });
  return `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
}

export const xmlText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

// ------------------------------------------------------------- Word

interface Docx {
  styles?: string;
  numbering?: string;
  footnotes?: string;
  links?: Record<string, [string, string]>;
  title?: string;
}

export function docx(body: string, { styles, numbering, footnotes, links, title }: Docx = {}): Buffer {
  const parts: Record<string, string> = {
    '_rels/.rels': rels({
      rId1: ['officeDocument', 'word/document.xml'],
      ...(title ? { rId2: ['metadata/core-properties', 'docProps/core.xml'] } : {}),
    }),
    'word/document.xml': `${HEAD}<w:document><w:body>${body}<w:sectPr/></w:body></w:document>`,
    'word/_rels/document.xml.rels': rels({
      rId1: ['styles', 'styles.xml'],
      rId2: ['numbering', 'numbering.xml'],
      rId3: ['footnotes', 'footnotes.xml'],
      ...links,
    }),
  };
  if (styles) parts['word/styles.xml'] = `<w:styles>${styles}</w:styles>`;
  if (numbering) parts['word/numbering.xml'] = `<w:numbering>${numbering}</w:numbering>`;
  if (footnotes) parts['word/footnotes.xml'] = `<w:footnotes>${footnotes}</w:footnotes>`;
  if (title)
    parts['docProps/core.xml'] = `<cp:coreProperties><dc:title>${title}</dc:title></cp:coreProperties>`;
  return zip(parts);
}

export const run = (text: string, look = '') =>
  `<w:r>${look && `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;

/** A paragraph. `content` is a text or finished runs. */
export function p(content: string, properties = ''): string {
  return `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${content.startsWith('<') ? content : run(content)}</w:p>`;
}
export const styled = (style: string) => `<w:pStyle w:val="${style}"/>`;
export const listed = (list: number, level = 0) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`;

/** A cell of a Word table. */
export const tc = (content: string, properties = '') =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${content.startsWith('<') ? content : p(content)}</w:tc>`;
export const tbl = (...rows: string[][]) =>
  `<w:tbl><w:tblPr/>${rows.map((cells) => `<w:tr>${cells.join('')}</w:tr>`).join('')}</w:tbl>`;

// ------------------------------------------------------------- Excel

export interface Sheet {
  name: string;
  /** Texts, numbers, [number, index into `formats`], or a finished <c> element. */
  rows: (string | number | [value: number, format: number] | null)[][];
  merges?: string[];
  columns?: string;
  state?: string;
  hiddenRows?: number[];
}

export function xlsx(sheets: Sheet[], { formats = [] as string[], from1904 = false } = {}): Buffer {
  const strings: string[] = [];
  const parts: Record<string, string> = {
    '_rels/.rels': rels({ rId1: ['officeDocument', 'xl/workbook.xml'] }),
  };
  const links: Record<string, [string, string]> = {
    rIdS: ['styles', 'styles.xml'],
    rIdT: ['sharedStrings', 'sharedStrings.xml'],
  };
  const letter = (i: number): string =>
    (i < 26 ? '' : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
  sheets.forEach(({ rows, merges = [], columns = '', hiddenRows = [] }, n) => {
    const lines = rows.map((row, y) => {
      const cells = row.map((value, x) => {
        const ref = `${letter(x)}${y + 1}`;
        if (value === null) return '';
        if (Array.isArray(value)) return `<c r="${ref}" s="${value[1] + 1}"><v>${value[0]}</v></c>`;
        if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
        if (value.startsWith('<c')) return value.replace('<c', `<c r="${ref}"`);
        strings.push(value);
        return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
      });
      const hidden = hiddenRows.includes(y + 1) ? ' hidden="1"' : '';
      return cells.join('') && `<row r="${y + 1}"${hidden}>${cells.join('')}</row>`;
    });
    const merged =
      merges.length > 0
        ? `<mergeCells>${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
        : '';
    parts[`xl/worksheets/sheet${n + 1}.xml`] =
      `${HEAD}<worksheet>${columns && `<cols>${columns}</cols>`}<sheetData>${lines.join('')}</sheetData>${merged}</worksheet>`;
    links[`rId${n + 1}`] = ['worksheet', `worksheets/sheet${n + 1}.xml`];
  });
  const entries = sheets.map(
    ({ name, state }, n) =>
      `<sheet name="${xmlText(name)}" sheetId="${n + 1}"${state ? ` state="${state}"` : ''} r:id="rId${n + 1}"/>`,
  );
  parts['xl/workbook.xml'] =
    `${HEAD}<workbook><workbookPr${from1904 ? ' date1904="1"' : ''}/><sheets>${entries.join('')}</sheets></workbook>`;
  parts['xl/_rels/workbook.xml.rels'] = rels(links);
  parts['xl/sharedStrings.xml'] =
    `${HEAD}<sst>${strings.map((text) => `<si><t xml:space="preserve">${xmlText(text)}</t></si>`).join('')}</sst>`;
  parts['xl/styles.xml'] =
    `${HEAD}<styleSheet><numFmts>${formats.map((code, i) => `<numFmt numFmtId="${200 + i}" formatCode="${xmlText(code)}"/>`).join('')}</numFmts>` +
    `<cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0"/>${formats.map((_, i) => `<xf numFmtId="${200 + i}"/>`).join('')}</cellXfs></styleSheet>`;
  return zip(parts);
}

// ------------------------------------------------------------- PowerPoint

export const line = (text: string, properties = '') =>
  `<a:p>${properties}<a:r><a:rPr lang="zh-CN"/><a:t>${xmlText(text)}</a:t></a:r></a:p>`;
/** A shape, with the role that the layout gives it. */
export function shape(paragraphs: string, role?: string): string {
  const place = role === undefined ? '' : `<p:ph${role && ` type="${role}"`}/>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x"/><p:cNvSpPr/><p:nvPr>${place}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paragraphs}</p:txBody></p:sp>`;
}

export interface Slide {
  shapes: string;
  notes?: string;
  isHidden?: boolean;
  links?: Record<string, [string, string]>;
}

/** The slides are stored in reverse order, because only the presentation says which comes first. */
export function pptx(slides: Slide[], extra: Record<string, string> = {}): Buffer {
  const parts: Record<string, string> = {
    '_rels/.rels': rels({ rId1: ['officeDocument', 'ppt/presentation.xml'] }),
  };
  const links: Record<string, [string, string]> = {};
  const order: string[] = [];
  slides.forEach(({ shapes, notes, isHidden, links: own }, i) => {
    const n = slides.length - i;
    links[`rId${n}`] = ['slide', `slides/slide${n}.xml`];
    order.push(`<p:sldId id="${255 + n}" r:id="rId${n}"/>`);
    parts[`ppt/slides/slide${n}.xml`] =
      `${HEAD}<p:sld${isHidden ? ' show="0"' : ''}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
    const slideLinks: Record<string, [string, string]> = { ...own };
    if (notes) {
      slideLinks.rIdN = ['notesSlide', `../notesSlides/notesSlide${n}.xml`];
      parts[`ppt/notesSlides/notesSlide${n}.xml`] =
        `<p:notes><p:cSld><p:spTree>${shape(line('7'), 'sldNum')}${shape(line(notes), 'body')}</p:spTree></p:cSld></p:notes>`;
    }
    parts[`ppt/slides/_rels/slide${n}.xml.rels`] = rels(slideLinks);
  });
  parts['ppt/presentation.xml'] =
    `${HEAD}<p:presentation><p:sldIdLst>${order.join('')}</p:sldIdLst></p:presentation>`;
  parts['ppt/_rels/presentation.xml.rels'] = rels(links);
  return zip({ ...parts, ...extra });
}
