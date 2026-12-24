import { extractImages } from 'unpdf';
import type { FileParts } from './parts.ts';
import { LONGEST_SIDE, MAX_SCANS, openPdf } from './pdf.ts';
import { blank, decodePng, draw, encodePng, type Raster, turn } from './raster.ts';
import { Unreadable } from './unreadable.ts';

export interface Picture {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: Uint8Array;
}

/** Decoded, these take a hundred megabytes. */
const MAX_PIXELS = 26_000_000;
/** Services refuse images above 5 MB, counted after an encoding that adds a third. */
const MAX_BYTES = 3_500_000;
const MAX_SIDE = 8000;
/** A screenshot of a whole page or a long product picture is read piece by piece, or its text would vanish. */
const LONG = 2.5;
const PIECE_WIDTH = 1100;
/** Each piece is a question to the model. Of a scan no more pages are read either. */
const MAX_PIECES = MAX_SCANS;

interface Info {
  mime: Picture['mime'];
  width: number;
  height: number;
  /** How far to turn it clockwise. Phones store photos as the sensor saw them. */
  turn: number;
}

/** The type is what the content says, not the name. */
export function inspectImage(file: Buffer): Info {
  const latin = (from: number, to: number) => file.toString('latin1', from, to);
  try {
    if (latin(1, 4) === 'PNG' && latin(12, 16) === 'IHDR') {
      return { mime: 'image/png', width: file.readUInt32BE(16), height: file.readUInt32BE(20), turn: 0 };
    }
    if (file[0] === 0xff && file[1] === 0xd8) return { mime: 'image/jpeg', ...inspectJpeg(file) };
    if (/^GIF8[79]a$/.test(latin(0, 6))) {
      return { mime: 'image/gif', width: file.readUInt16LE(6), height: file.readUInt16LE(8), turn: 0 };
    }
    if (latin(0, 4) === 'RIFF' && latin(8, 12) === 'WEBP') {
      return { mime: 'image/webp', ...sizeOfWebp(file, latin(12, 16)), turn: 0 };
    }
  } catch (err) {
    if (err instanceof RangeError) throw new Unreadable('damaged');
    throw err;
  }
  throw new Unreadable('mismatch');
}

export async function readImage(data: Uint8Array): Promise<FileParts> {
  const file = asBuffer(data);
  const info = inspectImage(file);
  if (!(info.width > 0 && info.height > 0)) throw new Unreadable('damaged');
  const cuts = isFine(file, info) ? [0] : cutsOf(await smaller(file, info));
  return { title: '', parts: cuts.map((_, i) => i), problem: null };
}

/** One picture for the model: the image as it is when it is small enough, otherwise a smaller copy or a piece of it. */
export async function imagePart(data: Uint8Array, n: number): Promise<Picture> {
  const file = asBuffer(data);
  const info = inspectImage(file);
  if (isFine(file, info)) return { mime: info.mime, data };
  const picture = await smaller(file, info);
  const cuts = cutsOf(picture);
  const line = picture.width * 3;
  const pixels = picture.data.subarray(cuts[n]! * line, (cuts[n + 1] ?? picture.height) * line);
  return toPicture({ width: picture.width, height: pixels.length / line, data: pixels });
}

/** Shrinks what is still too large: a photo with much detail does not get small as PNG. */
export function toPicture(picture: Raster): Picture {
  for (let current = picture; ; ) {
    const data = encodePng(current);
    if (data.length <= MAX_BYTES) return { mime: 'image/png', data };
    const { width, height } = current;
    const next = blank(Math.round(width * 0.8), Math.round(height * 0.8));
    draw(next, current, { x: 0, y: 0, width: next.width, height: next.height });
    current = next;
  }
}

const asBuffer = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

const isLong = ({ width, height }: { width: number; height: number }) => height / width > LONG;

function isFine(file: Buffer, info: Info): boolean {
  const longest = Math.max(info.width, info.height);
  if (file.length > MAX_BYTES || info.turn !== 0) return false;
  // There is no decoder for these, so a large one has to do as it is.
  if (info.mime === 'image/webp' || info.mime === 'image/gif') return longest <= MAX_SIDE;
  return longest <= LONGEST_SIDE;
}

async function smaller(file: Buffer, info: Info): Promise<Raster> {
  const { width, height } = info;
  const source = width * height <= MAX_PIXELS ? await decode(file, info) : null;
  if (!source) throw new Unreadable('image_too_large');
  const isTurned = info.turn % 180 !== 0;
  const shape = isTurned ? { width: height, height: width } : { width, height };
  const scale = Math.min(
    1,
    isLong(shape) ? PIECE_WIDTH / shape.width : LONGEST_SIDE / Math.max(width, height),
  );
  const picture = blank(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  draw(picture, source, { x: 0, y: 0, width: picture.width, height: picture.height });
  return turn(picture, info.turn);
}

function decode(file: Buffer, info: Info): Promise<Raster | null> | Raster | null {
  if (info.mime === 'image/png') return decodePng(file);
  return info.mime === 'image/jpeg' ? decodeJpeg(file, info) : null;
}

/** Rows at which a long picture is cut: 0 and, for each further piece, the emptiest row near its end. */
function cutsOf(picture: Raster): number[] {
  const cuts = [0];
  if (!isLong(picture)) return cuts;
  while (picture.height - cuts.at(-1)! > LONGEST_SIDE) {
    if (cuts.length === MAX_PIECES) throw new Unreadable('image_too_large');
    const start = cuts.at(-1)!;
    let best = start + LONGEST_SIDE;
    let least = Number.POSITIVE_INFINITY;
    for (let y = start + LONGEST_SIDE; y > start + LONGEST_SIDE * 0.7; y--) {
      const busy = busyness(picture, y);
      if (busy < least) {
        least = busy;
        best = y;
      }
    }
    cuts.push(best);
  }
  return cuts;
}

/** How much changes from pixel to pixel along a row. Nothing between two lines of text. */
function busyness({ width, data }: Raster, y: number): number {
  let sum = 0;
  for (let at = y * width * 3 + 3; at < (y + 1) * width * 3; at++) sum += Math.abs(data[at]! - data[at - 3]!);
  return sum;
}

// ------------------------------------------------------------- JPEG and WebP

/** Dimensions, and the orientation that a camera wrote next to the picture. */
function inspectJpeg(file: Buffer): Omit<Info, 'mime'> {
  let turnBy = 0;
  for (let at = 2; ; ) {
    while (file.readUInt8(at) === 0xff && file.readUInt8(at + 1) === 0xff) at++;
    if (file.readUInt8(at) !== 0xff) throw new Unreadable('damaged');
    const marker = file.readUInt8(at + 1);
    const length = file.readUInt16BE(at + 2);
    // Start of frame, in all its kinds. C4, C8 and CC are something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: file.readUInt16BE(at + 7), height: file.readUInt16BE(at + 5), turn: turnBy };
    }
    if (marker === 0xe1 && file.toString('latin1', at + 4, at + 8) === 'Exif') {
      turnBy = orientationOf(file.subarray(at + 10, at + 2 + length));
    }
    at += 2 + length;
  }
}

function orientationOf(exif: Buffer): number {
  try {
    const isLittle = exif.toString('latin1', 0, 2) === 'II';
    const short = (at: number) => (isLittle ? exif.readUInt16LE(at) : exif.readUInt16BE(at));
    const first = isLittle ? exif.readUInt32LE(4) : exif.readUInt32BE(4);
    for (let i = 0; i < short(first); i++) {
      const entry = first + 2 + i * 12;
      if (short(entry) === 0x0112) return { 3: 180, 6: 90, 8: 270 }[short(entry + 8)] ?? 0;
    }
  } catch {
    // Without a readable entry the picture stays as it is.
  }
  return 0;
}

/** The PDF reader brings a decoder for JPEG, so the image becomes a PDF with a single page. */
async function decodeJpeg(file: Buffer, { width, height }: Info): Promise<Raster> {
  const components = file[file.indexOf(Buffer.from([0xff, 0xda])) + 4] ?? 3;
  // Programs from Adobe store the four printing colours the other way round.
  const isInverted = components === 4 && file.includes('Adobe', 0, 'latin1');
  const space =
    components === 1
      ? '/DeviceGray'
      : components === 4
        ? `/DeviceCMYK${isInverted ? ' /Decode [1 0 1 0 1 0 1 0]' : ''}`
        : '/DeviceRGB';
  const paint = '/I Do';
  const image = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace ${space}`;
  const objects = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>',
    ],
    [`<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`],
    [`<< ${image} /Filter /DCTDecode /Length ${file.length} >>\nstream\n`, file, '\nendstream'],
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets: string[] = [];
  let length = parts[0]!.length;
  objects.forEach((object, i) => {
    offsets.push(`${String(length).padStart(10, '0')} 00000 n \n`);
    const part = Buffer.concat(
      [`${i + 1} 0 obj\n`, ...object, '\nendobj\n'].map((piece) => Buffer.from(piece)),
    );
    parts.push(part);
    length += part.length;
  });
  const table = `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}`;
  parts.push(Buffer.from(`${table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${length}\n%%EOF`));
  const [decoded] = await extractImages(await openPdf(Buffer.concat(parts)), 1);
  if (!decoded) throw new Unreadable('damaged');
  return decoded;
}

function sizeOfWebp(file: Buffer, kind: string): { width: number; height: number } {
  if (kind === 'VP8X') return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8L') {
    const bits = file.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
}
