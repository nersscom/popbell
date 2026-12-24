/** Animated WebP: a RIFF container around still pictures, which a browser can encode. See https://developers.google.com/speed/webp/docs/riff_container */

const ALPHA = 0x10;
const ANIMATION = 0x02;
const REPLACE = 0x02;
/** Browsers show a frame of 10 ms or less for 100 ms. */
const SHORTEST_MS = 11;

const u24 = (value) => Buffer.from([value & 255, (value >> 8) & 255, (value >> 16) & 255]);
const u32 = (value) => Buffer.from([...u24(value), value >>> 24]);
const chunk = (name, data) =>
  Buffer.concat([Buffer.from(name), u32(data.length), data, Buffer.alloc(data.length % 2)]);

/** The chunks of a WebP file, or those that begin at `from` inside a chunk, as [name, content]. */
export function* chunksOf(data, from = 12) {
  for (let at = from; at + 8 <= data.length; ) {
    const size = data.readUInt32LE(at + 4);
    if (at + 8 + size > data.length) throw new Error('WebP: a chunk is longer than the file');
    yield [data.toString('latin1', at, at + 4), data.subarray(at + 8, at + 8 + size)];
    at += 8 + size + (size % 2);
  }
}

/** Of a still picture: its size, whether it has transparent parts, and the chunks that hold the picture itself. */
function still(data) {
  const chunks = [...chunksOf(data)].filter(([name]) => /^(ALPH|VP8 |VP8L)$/.test(name));
  const [name, bits] = chunks.at(-1) ?? [];
  const picture = Buffer.concat(chunks.map(([name, content]) => chunk(name, content)));
  if (name === 'VP8L') {
    const head = bits.readUInt32LE(1);
    return {
      width: (head & 0x3fff) + 1,
      height: ((head >> 14) & 0x3fff) + 1,
      alpha: ((head >> 28) & 1) === 1,
      picture,
    };
  }
  if (name !== 'VP8 ') throw new Error('WebP: no picture inside');
  return {
    width: bits.readUInt16LE(6) & 0x3fff,
    height: bits.readUInt16LE(8) & 0x3fff,
    alpha: chunks.length > 1,
    picture,
  };
}

/** The size of a still picture in pixels. */
export function sizeOf(data) {
  const { width, height } = still(data);
  return { width, height };
}

/**
 * Puts still pictures into one animation. A frame is { image, x, y, duration }: a WebP file, its place on the
 * canvas in even numbers, and its time in milliseconds. Its transparent parts leave what the frames before it
 * have drawn, except with `replace`. `loop`: how often the animation runs, 0 for without end.
 */
export function animate(frames, { width, height, loop = 0 }) {
  let alpha = false;
  const parts = frames.map(({ image, x = 0, y = 0, duration, replace = false }, i) => {
    const one = still(image);
    if (x % 2 || y % 2) throw new Error(`WebP: frame ${i} begins at an odd place`);
    if (x + one.width > width || y + one.height > height) {
      throw new Error(`WebP: frame ${i} is larger than the canvas`);
    }
    if (!(duration >= SHORTEST_MS)) throw new Error(`WebP: frame ${i} is too short`);
    alpha ||= one.alpha;
    const place = [x / 2, y / 2, one.width - 1, one.height - 1, Math.round(duration)].map(u24);
    return chunk('ANMF', Buffer.concat([...place, Buffer.from([replace ? REPLACE : 0]), one.picture]));
  });
  const head = Buffer.concat([u32(ANIMATION | (alpha ? ALPHA : 0)), u24(width - 1), u24(height - 1)]);
  // The background, which no browser shows, and then the number of rounds.
  const rounds = Buffer.from([255, 255, 255, 255, loop & 255, loop >> 8]);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', head), chunk('ANIM', rounds), ...parts]);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length), body]);
}

/** Reads an animation back: its size, how often it runs, and for each frame its place, size, time and whether it replaces. */
export function readAnimation(data) {
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WEBP') {
    throw new Error('WebP: not such a file');
  }
  if (data.readUInt32LE(4) !== data.length - 8)
    throw new Error('WebP: the file has another length than it says');
  const chunks = [...chunksOf(data)];
  const [[first, head] = [], [second, rounds] = []] = chunks;
  if (first !== 'VP8X' || !(head[0] & ANIMATION) || second !== 'ANIM') throw new Error('WebP: no animation');
  const frames = chunks
    .filter(([name]) => name === 'ANMF')
    .map(([, frame]) => ({
      x: frame.readUIntLE(0, 3) * 2,
      y: frame.readUIntLE(3, 3) * 2,
      width: frame.readUIntLE(6, 3) + 1,
      height: frame.readUIntLE(9, 3) + 1,
      duration: frame.readUIntLE(12, 3),
      replace: (frame[15] & REPLACE) !== 0,
      parts: [...chunksOf(frame, 16)].map(([name]) => name),
      bytes: frame.length,
    }));
  return {
    width: head.readUIntLE(4, 3) + 1,
    height: head.readUIntLE(7, 3) + 1,
    alpha: (head[0] & ALPHA) !== 0,
    loop: rounds.readUInt16LE(4),
    frames,
  };
}
