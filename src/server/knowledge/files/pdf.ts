import { extractImages, getDocumentProxy, inspectPages } from 'unpdf';
import type { FileParts } from './parts.ts';
import { blank, draw, type Raster, turn } from './raster.ts';
import { Unreadable } from './unreadable.ts';

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

const MAX_PAGES = 300;
export const MAX_SCANS = 50;
/** A page number or a stamp is not the text of a page. */
const FEW_CHARS = 30;
/** Many programs write 日 as the radical ⽇, which looks the same but is never found. */
const RADICALS = /[\u2e80-\u2fdf]/g;
/** Looking at pictures takes time. After this, every page without any text counts as a scan. */
const MAX_INSPECTION_MS = 12_000;
/** Enough for small print on a sheet of paper, and what models take without shrinking it again. */
export const LONGEST_SIDE = 1600;

export async function openPdf(data: Uint8Array): Promise<Pdf> {
  try {
    return await getDocumentProxy(data, {
      isEvalSupported: false,
      verbosity: 0,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
    } as object);
  } catch (err) {
    throw new Unreadable((err as Error).name === 'PasswordException' ? 'encrypted' : 'damaged');
  }
}

export async function readPdf(data: Uint8Array, maxChars: number): Promise<FileParts> {
  const pdf = await openPdf(data);
  const parts: (string | number)[] = [];
  const started = performance.now();
  const count = Math.min(pdf.numPages, MAX_PAGES);
  let length = 0;
  let scans = 0;
  let n = 1;
  for (; n <= count && length < maxChars; n++) {
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    const text = joinLines(items as Item[]).replace(RADICALS, (sign) => sign.normalize('NFKC'));
    page.cleanup();
    const letters = text.replace(/\s/g, '').length;
    if (letters < FEW_CHARS && (await isScan(pdf, n, letters, performance.now() - started))) {
      if (scans < MAX_SCANS) parts.push(n);
      scans++;
    } else if (text) parts.push(text);
    length += text.length;
  }
  const isCut = n <= pdf.numPages;
  const info = (await pdf.getMetadata().catch(() => null))?.info as { Title?: unknown } | undefined;
  return {
    title: typeof info?.Title === 'string' ? info.Title.trim() : '',
    parts,
    problem: isCut ? 'cut' : scans > MAX_SCANS ? 'scans_cut' : null,
  };
}

async function isScan(pdf: Pdf, n: number, letters: number, elapsed: number): Promise<boolean> {
  if (elapsed > MAX_INSPECTION_MS) return letters === 0;
  const [page] = (await inspectPages(pdf, { pages: [n] })).pages;
  return page !== undefined && page.imageCoverage > (letters === 0 ? 0.05 : 0.3);
}

/** What a page without text looks like. Scanners often cut a page into strips, or lay the writing over a background. */
export async function pageImage(data: Uint8Array, n: number): Promise<Raster> {
  const pdf = await openPdf(data);
  const page = await pdf.getPage(n);
  const [left, bottom, right, top] = page.view as [number, number, number, number];
  const images = await extractImages(pdf, n);
  if (images.length === 0) throw new Unreadable('empty');
  const [width, height] = [right - left, top - bottom];
  const sharpest = Math.max(...images.map((image) => image.width / Math.max(image.bounds.width, 1)));
  const scale = Math.min(LONGEST_SIDE / Math.max(width, height), Math.max(sharpest, 1));
  const picture = blank(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  for (const { bounds, ...image } of images) {
    draw(picture, image, {
      x: (bounds.x - left) * scale,
      y: (top - bounds.y - bounds.height) * scale,
      width: Math.max(bounds.width * scale, 1),
      height: Math.max(bounds.height * scale, 1),
    });
  }
  return turn(picture, page.rotate);
}

interface Item {
  str?: string;
  hasEOL?: boolean;
  height?: number;
  transform?: number[];
}

/** Joins wrapped lines. A larger vertical gap or a sentence end followed by a short line starts a paragraph. */
function joinLines(items: Item[]): string {
  const lines: { text: string; y: number; height: number }[] = [];
  let text = '';
  for (const item of items) {
    text += item.str ?? '';
    if (!item.hasEOL) continue;
    if (text.trim())
      lines.push({ text: text.trim(), y: item.transform?.[5] ?? 0, height: item.height || 10 });
    text = '';
  }
  if (text.trim()) lines.push({ text: text.trim(), y: 0, height: 10 });

  let out = '';
  lines.forEach((line, i) => {
    const previous = lines[i - 1];
    if (!previous) out = line.text;
    else if (Math.abs(previous.y - line.y) > Math.max(previous.height, 8) * 1.9) out += `\n\n${line.text}`;
    else if (/[。！？.!?:：;；]$/.test(previous.text) || /^([-•·*]|\d+[.、)])\s?/.test(line.text))
      out += `\n${line.text}`;
    else
      out +=
        (/[\p{Script=Han}，、）]$/u.test(previous.text) && /^[\p{Script=Han}（]/u.test(line.text)
          ? ''
          : ' ') + line.text;
  });
  return out;
}
