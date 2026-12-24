import { describe, expect, it } from 'vitest';
import { readFile } from '../../../../src/server/knowledge/decode.ts';
import { decodePng, encodePng, type Raster } from '../../../../src/server/knowledge/files/raster.ts';
import { readParts, readPicture } from '../../../../src/server/knowledge/files/reader.ts';
import { greyPng, hugePng, jpeg, png } from '../fixtures/images.ts';
import { pagesPdf, pdfWithSign } from '../fixtures/pdf.ts';

/** Of a decoded picture, which has four bytes for each pixel. */
const pixel = ({ width, data }: Raster, x: number, y: number) => {
  const at = (y * width + x) * 4;
  return [...data.subarray(at, at + 3)];
};
/** What the model would see. */
const seen = async (kind: 'image' | 'pdf', data: Uint8Array, n: number) => {
  const picture = await readPicture(kind, data, n);
  expect(picture.mime).toBe('image/png');
  return decodePng(Buffer.from(picture.data))!;
};

describe('PNG', () => {
  it.each([
    ['one bit', { depth: 1, colour: 0 }, [0b01000000], [0, 0, 0], [255, 255, 255]],
    ['grey with 16 bits', { depth: 16, colour: 0 }, [10, 99, 200, 99], [10, 10, 10], [200, 200, 200]],
    ['colours', { depth: 8, colour: 2 }, [1, 2, 3, 250, 251, 252], [1, 2, 3], [250, 251, 252]],
    ['a palette', { depth: 4, colour: 3 }, [0x12], [40, 50, 60], [70, 80, 90]],
    ['opacity', { depth: 8, colour: 6 }, [9, 8, 7, 255, 6, 5, 4, 0], [9, 8, 7], [6, 5, 4]],
    ['grey with opacity', { depth: 8, colour: 4 }, [77, 255, 88, 255], [77, 77, 77], [88, 88, 88]],
  ])('decodes %s', (_, format, row, first, second) => {
    const palette: [string, number[]][] = [['PLTE', [0, 0, 0, 40, 50, 60, 70, 80, 90]]];
    const picture = decodePng(Buffer.from(png(2, 6, format, () => row, palette)))!;
    for (const y of [0, 1, 2, 3, 4, 5]) {
      expect([pixel(picture, 0, y), pixel(picture, 1, y)]).toEqual([first, second]);
    }
  });

  it('writes what it can read again, and greys as greys', () => {
    const data = Uint8Array.from({ length: 30 * 20 * 3 }, (_, i) => (i * 37) % 256);
    const coloured = decodePng(Buffer.from(encodePng({ width: 30, height: 20, data })))!;
    expect([...coloured.data].filter((_, i) => i % 4 !== 3)).toEqual([...data]);
    const grey = encodePng({ width: 30, height: 20, data: data.map((_, i) => Math.floor(i / 3) % 256) });
    // The colour type.
    expect(grey[25]).toBe(0);
    expect(pixel(decodePng(Buffer.from(grey))!, 7, 1)).toEqual([37, 37, 37]);
  });
});

describe('uploaded images', () => {
  it('passes a small image on as it is', async () => {
    const file = greyPng(80, 40, () => 90);
    expect(await readFile('价目表.png', file)).toEqual({ title: '价目表', parts: [0], problem: null });
    expect(await readPicture('image', file, 0)).toEqual({ mime: 'image/png', data: new Uint8Array(file) });
  });

  it('goes by the content, not by the name', async () => {
    const file = await readFile(
      'photo.png',
      jpeg(16, 16, () => 100),
    );
    expect(file.parts).toEqual([0]);
    expect(
      (
        await readPicture(
          'image',
          jpeg(16, 16, () => 100),
          0,
        )
      ).mime,
    ).toBe('image/jpeg');
  });

  it('makes a large image smaller', async () => {
    const picture = await seen(
      'image',
      greyPng(3200, 1000, (x) => (x < 1600 ? 40 : 220)),
      0,
    );
    expect([picture.width, picture.height]).toEqual([1600, 500]);
    expect([pixel(picture, 10, 250), pixel(picture, 1590, 250)]).toEqual([
      [40, 40, 40],
      [220, 220, 220],
    ]);
  });

  it('turns a photo the way the phone was held', async () => {
    // Dark on the left; 6 means that it has to be turned clockwise.
    const picture = await seen(
      'image',
      jpeg(64, 32, (x) => (x < 4 ? 40 : 220), 6),
      0,
    );
    expect([picture.width, picture.height]).toEqual([32, 64]);
    expect([pixel(picture, 16, 5)[0], pixel(picture, 16, 60)[0]]).toEqual([40, 220]);
  });

  it('reads a long picture piece by piece, and cuts where nothing is written', async () => {
    // Lines of text, 10 pixels high, with 30 empty ones between them.
    const file = greyPng(400, 3600, (x, y) => (y % 40 < 10 && x % 7 < 3 ? 0 : 255));
    const { parts } = await readParts('image', file);
    expect(parts).toEqual([0, 1, 2]);
    const pieces = await Promise.all(parts.map((n) => seen('image', file, n as number)));
    expect(pieces.reduce((sum, { height }) => sum + height, 0)).toBe(3600);
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.height).toBeLessThanOrEqual(1600);
      expect(pixel(piece, 0, piece.height - 1)).toEqual([255, 255, 255]);
      expect(pixel(piece, 1, piece.height - 1)).toEqual([255, 255, 255]);
    }
  });

  it('reads at most 50 pieces of an endless picture', async () => {
    const strip = (height: number) =>
      readParts(
        'image',
        greyPng(1, height, () => 255),
      );
    expect((await strip(80_000)).parts).toHaveLength(50);
    await expect(strip(80_001)).rejects.toMatchObject({ problem: 'image_too_large' });
  });

  it.each([
    ['something else', new TextEncoder().encode('<svg onload="alert(1)"/>'), 'mismatch'],
    ['a cut-off PNG', greyPng(3000, 20, (x) => x % 251).subarray(0, 60), 'damaged'],
    ['a cut-off JPEG', jpeg(64, 64, () => 9).subarray(0, 12), 'damaged'],
    ['no pixels', hugePng(0, 10), 'damaged'],
    ['more pixels than fit into memory', hugePng(60_000, 60_000), 'image_too_large'],
    [
      'a large interlaced PNG',
      png(1700, 1, { depth: 8, colour: 0, interlaced: true }, () => Array(1700).fill(0)),
      'image_too_large',
    ],
  ])('refuses %s', async (_, data, problem) => {
    await expect(readFile('a.png', data)).rejects.toMatchObject({ status: 400, extra: { problem } });
  });
});

describe('scanned PDFs', () => {
  it('finds the scans between pages of text, in the order of the pages', async () => {
    const file = pagesPdf([
      'Returns are accepted within 14 days of delivery.',
      [{ shade: 60 }],
      'Shipping is free for every order above 50 euros.',
      [{ shade: 0, box: [0.1, 0.1, 0.02, 0.02] }],
    ]);
    // The last page holds only a small mark.
    expect(await readParts('pdf', file)).toMatchObject({
      parts: [
        'Returns are accepted within 14 days of delivery.',
        2,
        'Shipping is free for every order above 50 euros.',
      ],
      problem: null,
    });
  });

  it('puts the strips of a page together and turns it as a viewer would', async () => {
    const strips = pagesPdf(
      [
        [
          { shade: 30, box: [0, 0.5, 1, 0.5] },
          { shade: 200, box: [0, 0, 1, 0.5] },
        ],
      ],
      { rotate: 90 },
    );
    const picture = await seen('pdf', strips, 1);
    expect(picture.width).toBeGreaterThan(picture.height);
    // The upper half of the page is on the right now.
    const middle = Math.floor(picture.height / 2);
    expect(pixel(picture, picture.width - 5, middle)[0]).toBe(30);
    expect(pixel(picture, 5, middle)[0]).toBe(200);
  });

  it('reads at most 50 scans and says so', async () => {
    const { parts, problem } = await readParts('pdf', pagesPdf(Array(53).fill([{ shade: 10 }])));
    expect(parts).toHaveLength(50);
    expect(problem).toBe('scans_cut');
  });

  it('writes Chinese characters as themselves, not as radicals', async () => {
    expect((await readParts('pdf', pdfWithSign('⽇'))).parts).toEqual(['日']);
  });
});
