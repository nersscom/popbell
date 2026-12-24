import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { animate, chunksOf, readAnimation } from '../../../scripts/webp.mjs';

const riff = (...chunks: [string, Buffer][]) => {
  const parts = chunks.flatMap(([name, data]) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return [Buffer.from(name), size, data, Buffer.alloc(data.length % 2)];
  });
  const body = Buffer.concat([Buffer.from('WEBP'), ...parts]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF'), size, body]);
};

/** The beginning of a picture, as far as the container looks into it. */
const lossless = (width: number, height: number, { alpha = false, rest = 'abc' } = {}) => {
  const head = Buffer.alloc(5, 0x2f);
  head.writeUInt32LE(((width - 1) | ((height - 1) << 14) | (alpha ? 1 << 28 : 0)) >>> 0, 1);
  return riff(['VP8L', Buffer.concat([head, Buffer.from(rest)])]);
};
const lossy = (width: number, height: number) => {
  const head = Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a, 0, 0, 0, 0, 1, 2]);
  head.writeUInt16LE(width, 6);
  head.writeUInt16LE(height, 8);
  return head;
};

describe('the container of an animation', () => {
  const size = { width: 1660, height: 1070 };

  it('holds size, rounds, places and times of the frames', () => {
    const file = animate(
      [
        { image: lossless(1660, 1070), duration: 1500 },
        { image: lossless(21, 33, { alpha: true }), x: 640, y: 1036, duration: 50 },
        { image: riff(['VP8 ', lossy(300, 200)]), x: 2, y: 4, duration: 70_000, replace: true },
      ],
      { ...size, loop: 3 },
    );
    const { frames, ...rest } = readAnimation(file);
    expect(rest).toEqual({ ...size, alpha: true, loop: 3 });
    expect(frames).toMatchObject([
      { x: 0, y: 0, width: 1660, height: 1070, duration: 1500, replace: false, parts: ['VP8L'] },
      { x: 640, y: 1036, width: 21, height: 33, duration: 50, replace: false, parts: ['VP8L'] },
      { x: 2, y: 4, width: 300, height: 200, duration: 70_000, replace: true, parts: ['VP8 '] },
    ]);
  });

  it('runs without end unless told otherwise, and says when nothing is transparent', () => {
    const file = animate([{ image: lossless(1660, 1070), duration: 40 }], size);
    expect(readAnimation(file)).toMatchObject({ loop: 0, alpha: false });
  });

  it('keeps the picture itself and its transparency, and nothing else', () => {
    const image = riff(
      ['VP8X', Buffer.alloc(10)],
      ['ICCP', Buffer.from('profile')],
      ['ALPH', Buffer.from('odd')],
      ['VP8 ', lossy(10, 12)],
      ['EXIF', Buffer.from('camera')],
    );
    const file = animate([{ image, duration: 40 }], size);
    expect(readAnimation(file)).toMatchObject({ alpha: true, frames: [{ width: 10, height: 12 }] });
    const frame = [...chunksOf(file)].find(([name]) => name === 'ANMF')![1] as Buffer;
    expect([...chunksOf(frame, 16)]).toEqual([
      ['ALPH', Buffer.from('odd')],
      ['VP8 ', lossy(10, 12)],
    ]);
  });

  it('refuses what a browser would show wrongly', () => {
    const image = lossless(100, 100);
    const one = (frame: object) => () => animate([{ image, duration: 40, ...frame }], size);
    expect(one({ x: 3 })).toThrow('odd place');
    expect(one({ x: 1600 })).toThrow('larger than the canvas');
    expect(one({ duration: 10 })).toThrow('too short');
    expect(one({ image: riff(['EXIF', Buffer.from('camera')]) })).toThrow('no picture');
    expect(() => readAnimation(image)).toThrow('no animation');
  });
});

it.each(['en', 'zh'])(
  'the clip of the README (%s) is small, runs without end and begins with a whole picture',
  (lang) => {
    const file = readFileSync(`website/images/${lang}/clip.webp`);
    const { width, height, loop, frames } = readAnimation(file);
    expect(file.length).toBeLessThan(1_500_000);
    expect(loop).toBe(3);
    expect(frames[0]).toMatchObject({ x: 0, y: 0, width, height });
  },
);
