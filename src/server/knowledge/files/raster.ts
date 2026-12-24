import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { Unreadable } from './unreadable.ts';

export interface Raster {
  width: number;
  height: number;
  /** Red, green and blue for each pixel, and its opacity if there are four bytes. */
  data: Uint8Array;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A white sheet of paper. */
export function blank(width: number, height: number): Raster {
  return { width, height, data: new Uint8Array(width * height * 3).fill(255) };
}

/** Draws one picture into a box of another, which has no opacity. Each target pixel is the average of all that fall on it. */
export function draw(target: Raster, source: Raster, box: Box): void {
  const left = Math.max(0, Math.round(box.x));
  const right = Math.min(target.width, Math.round(box.x + box.width));
  const top = Math.max(0, Math.round(box.y));
  const bottom = Math.min(target.height, Math.round(box.y + box.height));
  const stepX = source.width / box.width;
  const stepY = source.height / box.height;
  const { data } = source;
  const size = data.length / (source.width * source.height);
  for (let y = top; y < bottom; y++) {
    const [fromY, toY] = span((y - box.y) * stepY, stepY, source.height);
    for (let x = left; x < right; x++) {
      const [fromX, toX] = span((x - box.x) * stepX, stepX, source.width);
      let red = 0;
      let green = 0;
      let blue = 0;
      let opacity = 0;
      for (let row = fromY; row < toY; row++) {
        let at = (row * source.width + fromX) * size;
        for (let i = fromX; i < toX; i++, at += size) {
          const alpha = size === 4 ? data[at + 3]! : 255;
          red += data[at]! * alpha;
          green += data[at + 1]! * alpha;
          blue += data[at + 2]! * alpha;
          opacity += alpha;
        }
      }
      const whole = (toY - fromY) * (toX - fromX) * 255;
      const rest = 1 - opacity / whole;
      const at = (y * target.width + x) * 3;
      target.data[at] = red / whole + target.data[at]! * rest;
      target.data[at + 1] = green / whole + target.data[at + 1]! * rest;
      target.data[at + 2] = blue / whole + target.data[at + 2]! * rest;
    }
  }
}

function span(start: number, length: number, limit: number): [from: number, to: number] {
  const from = Math.min(Math.max(Math.floor(start), 0), limit - 1);
  return [from, Math.min(Math.max(Math.round(start + length), from + 1), limit)];
}

/** Turns a picture without opacity clockwise by a multiple of 90 degrees. */
export function turn(source: Raster, degrees: number): Raster {
  const quarters = (((degrees / 90) % 4) + 4) % 4;
  if (quarters === 0) return source;
  const { width, height } = source;
  const target = blank(quarters === 2 ? width : height, quarters === 2 ? height : width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [toX, toY] =
        quarters === 1
          ? [height - 1 - y, x]
          : quarters === 2
            ? [width - 1 - x, height - 1 - y]
            : [y, width - 1 - x];
      const from = (y * width + x) * 3;
      const to = (toY * target.width + toX) * 3;
      target.data[to] = source.data[from]!;
      target.data[to + 1] = source.data[from + 1]!;
      target.data[to + 2] = source.data[from + 2]!;
    }
  }
  return target;
}

// ------------------------------------------------------------- PNG

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** A picture without opacity as PNG, in shades of grey when it has no colours: most scans are half as large then. */
export function encodePng({ width, height, data }: Raster): Uint8Array {
  const isGrey = !hasColour(data);
  const size = isGrey ? 1 : 3;
  const line = width * size;
  const pixels = isGrey ? data.filter((_, i) => i % 3 === 0) : data;
  const out = Buffer.alloc((line + 1) * height);
  const none = new Uint8Array(line);
  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * line, (y + 1) * line);
    const above = y > 0 ? pixels.subarray((y - 1) * line, y * line) : none;
    filterRow(out.subarray(y * (line + 1), (y + 1) * (line + 1)), row, above, size);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, isGrey ? 0 : 2, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(out, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function hasColour(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i += 3) {
    if (Math.abs(data[i]! - data[i + 1]!) > 12 || Math.abs(data[i + 1]! - data[i + 2]!) > 12) return true;
  }
  return false;
}

/** Stores differences to the pixel on the left (1) or above (2), whichever are smaller in this row. */
function filterRow(out: Uint8Array, row: Uint8Array, above: Uint8Array, size: number): void {
  let left = 0;
  let up = 0;
  for (let i = 0; i < row.length; i++) {
    left += Math.abs(row[i]! - (i >= size ? row[i - size]! : 0));
    up += Math.abs(row[i]! - above[i]!);
  }
  out[0] = left < up ? 1 : 2;
  for (let i = 0; i < row.length; i++) {
    out[i + 1] = row[i]! - (left < up ? (i >= size ? row[i - size]! : 0) : above[i]!);
  }
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

/** RGBA pixels of a PNG. Null for the interlaced kind, which is rare. The caller has checked the dimensions. */
export function decodePng(file: Buffer): Raster | null {
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const [depth, colour, , , interlaced] = file.subarray(24, 29) as unknown as number[];
  const channels = CHANNELS[colour!];
  if (interlaced) return null;
  if (!channels || ![1, 2, 4, 8, 16].includes(depth!)) throw new Unreadable('damaged');
  const packed: Buffer[] = [];
  let palette: Buffer | undefined;
  let opacity: Buffer | undefined;
  for (let at = 8; at + 12 <= file.length; ) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + length);
    if (type === 'IDAT') packed.push(data);
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') opacity = data;
    else if (type === 'IEND') break;
    at += length + 12;
  }

  const line = Math.ceil((width * channels * depth!) / 8);
  const wanted = (line + 1) * height;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(packed), { maxOutputLength: wanted + 1024 });
  } catch {
    throw new Unreadable('damaged');
  }
  if (raw.length < wanted) throw new Unreadable('damaged');
  const size = Math.max(1, (channels * depth!) / 8);
  const out = new Uint8Array(width * height * 4);
  let above: Uint8Array = new Uint8Array(line);
  for (let y = 0; y < height; y++) {
    const start = y * (line + 1);
    const row = raw.subarray(start + 1, start + 1 + line);
    undoFilter(raw[start]!, row, above, size);
    above = row;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const sample = (channel: number) => sampleAt(row, x * channels + channel, depth!);
      if (colour === 3) {
        const n = sample(0);
        out[at] = palette?.[n * 3] ?? 0;
        out[at + 1] = palette?.[n * 3 + 1] ?? 0;
        out[at + 2] = palette?.[n * 3 + 2] ?? 0;
        out[at + 3] = opacity?.[n] ?? 255;
        continue;
      }
      const scale = depth! < 8 ? 255 / (2 ** depth! - 1) : 1;
      const isGrey = channels < 3;
      out[at] = sample(0) * scale;
      out[at + 1] = isGrey ? out[at]! : sample(1);
      out[at + 2] = isGrey ? out[at]! : sample(2);
      out[at + 3] = channels % 2 === 0 ? sample(channels - 1) : 255;
    }
  }
  return { width, height, data: out };
}

function sampleAt(row: Uint8Array, n: number, depth: number): number {
  if (depth === 8) return row[n]!;
  // The first byte of two is all that a screen shows.
  if (depth === 16) return row[n * 2]!;
  const bit = n * depth;
  return (row[bit >> 3]! >> (8 - depth - (bit & 7))) & (2 ** depth - 1);
}

function undoFilter(filter: number, row: Uint8Array, above: Uint8Array, size: number): void {
  for (let i = 0; i < row.length; i++) {
    const left = i >= size ? row[i - size]! : 0;
    const up = above[i]!;
    const corner = i >= size ? above[i - size]! : 0;
    if (filter === 1) row[i]! += left;
    else if (filter === 2) row[i]! += up;
    else if (filter === 3) row[i]! += (left + up) >> 1;
    else if (filter === 4) row[i]! += closest(left, up, corner);
    else if (filter !== 0) throw new Unreadable('damaged');
  }
}

/** The Paeth predictor. */
function closest(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}
