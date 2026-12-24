import { crc32, deflateSync } from 'node:zlib';

/** 0 is black, 255 is white. */
type Shade = (x: number, y: number) => number;

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A PNG from rows of packed samples. Each row gets the filter that belongs to its number, so all five are used. */
export function png(
  width: number,
  height: number,
  { depth, colour, interlaced = false }: { depth: number; colour: number; interlaced?: boolean },
  row: (y: number) => number[],
  extra: [type: string, data: number[]][] = [],
): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, colour, 0, 0, interlaced ? 1 : 0], 8);
  const size = Math.max(1, (depth * { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colour]!) / 8);
  const lines: Buffer[] = [];
  let above: number[] = [];
  for (let y = 0; y < height; y++) {
    const line = row(y);
    const filter = y % 5;
    const filtered = line.map((value, i) => {
      const left = line[i - size] ?? 0;
      const up = above[i] ?? 0;
      const corner = i >= size ? (above[i - size] ?? 0) : 0;
      const guess = left + up - corner;
      const nearest = [left, up, corner].reduce((best, next) =>
        Math.abs(guess - next) < Math.abs(guess - best) ? next : best,
      );
      return (value - [0, left, up, (left + up) >> 1, nearest][filter]!) & 0xff;
    });
    lines.push(Buffer.from([filter, ...filtered]));
    above = line;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...extra.map(([type, data]) => chunk(type, Buffer.from(data))),
    chunk('IDAT', deflateSync(Buffer.concat(lines))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A grey picture without any compression tricks. */
export const greyPng = (width: number, height: number, shade: Shade) =>
  png(width, height, { depth: 8, colour: 0 }, (y) => Array.from({ length: width }, (_, x) => shade(x, y)));

/** The start of a PNG that claims to be of this size. */
export function hugePng(width: number, height: number): Uint8Array {
  const file = Buffer.from(greyPng(1, 1, () => 0));
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
}

/** A grey JPEG in which every block of 8 x 8 pixels has one shade: `shade` receives the number of the block. */
export function jpeg(width: number, height: number, shade: Shade, orientation?: number): Uint8Array {
  const segment = (marker: number, data: number[]) => [
    0xff,
    marker,
    (data.length + 2) >> 8,
    (data.length + 2) & 0xff,
    ...data,
  ];
  const exif = [...Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0', 'latin1')];
  // Codes of four bits for the lengths 0 to 11, and a code of one bit for "nothing more in this block".
  const lengths = Array.from({ length: 12 }, (_, i) => i);
  const codes = [0, 0, 0, 12, ...Array(12).fill(0)];
  const bits: string[] = [];
  let last = 0;
  for (let y = 0; y < Math.ceil(height / 8); y++) {
    for (let x = 0; x < Math.ceil(width / 8); x++) {
      const value = (shade(x, y) - 128) * 8;
      const step = value - last;
      last = value;
      const length = step === 0 ? 0 : Math.floor(Math.log2(Math.abs(step))) + 1;
      const number = step > 0 ? step : step + 2 ** length - 1;
      bits.push(
        length.toString(2).padStart(4, '0'),
        length ? number.toString(2).padStart(length, '0') : '',
        '0',
      );
    }
  }
  const stream = bits.join('');
  const packed = (stream.match(/.{1,8}/g) ?? []).flatMap((byte) => {
    const value = Number.parseInt(byte.padEnd(8, '1'), 2);
    return value === 0xff ? [0xff, 0] : [value];
  });
  return Buffer.from([
    0xff,
    0xd8,
    ...(orientation ? segment(0xe1, [...exif, orientation, 0, 0, 0, 0, 0, 0]) : []),
    ...segment(0xdb, [0, ...Array(64).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0x00, ...codes, ...lengths]),
    ...segment(0xc4, [0x10, 1, ...Array(15).fill(0), 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    ...packed,
    0xff,
    0xd9,
  ]);
}
