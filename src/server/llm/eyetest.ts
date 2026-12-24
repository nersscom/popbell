import { crc32, deflateSync } from 'node:zlib';

const COLOURS = [
  { name: 'red', words: /\bred\b|红/, rgb: [220, 30, 30] },
  { name: 'green', words: /\bgreen\b|绿/, rgb: [30, 150, 60] },
  { name: 'blue', words: /\bblue\b|蓝/, rgb: [30, 80, 220] },
  { name: 'yellow', words: /\byellow\b|黄/, rgb: [250, 215, 30] },
];
const WIDTH = 224;
const HEIGHT = 112;

export interface EyeTest {
  question: string;
  picture: Uint8Array;
  passed(answer: string): boolean;
}

/**
 * A picture of two colours, to find out whether a model sees it. Some models accept a picture that they cannot see
 * and guess, and one colour would be guessed too often.
 */
export function eyeTest(random = Math.random): EyeTest {
  const left = Math.floor(random() * COLOURS.length);
  const right = (left + 1 + Math.floor(random() * (COLOURS.length - 1))) % COLOURS.length;
  return {
    question: `The left and the right half of this picture have different colours, out of ${COLOURS.map((c) => c.name).join(', ')}. Name the colour of the left half, then of the right half. Answer with these two words only.`,
    picture: twoHalves(COLOURS[left]!.rgb, COLOURS[right]!.rgb),
    passed(answer) {
      const named = COLOURS.map(({ words }) => answer.toLowerCase().search(words));
      return named.every((at, i) => at >= 0 === (i === left || i === right)) && named[left]! < named[right]!;
    },
  };
}

function twoHalves(left: number[], right: number[]): Uint8Array {
  const half = (rgb: number[]) => Buffer.alloc((WIDTH / 2) * 3, Buffer.from(rgb));
  // Each row starts with its filter type: none.
  const row = Buffer.concat([Buffer.of(0), half(left), half(right)]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header.set([8, 2], 8); // Eight bits per channel, RGB
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array(HEIGHT).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const frame = Buffer.alloc(8);
  frame.writeUInt32BE(data.length, 0);
  frame.writeUInt32BE(crc32(body), 4);
  return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
}
