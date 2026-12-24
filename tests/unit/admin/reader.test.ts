import { describe, expect, it } from 'vitest';
import { heat } from '../../../src/admin/lib/heat.ts';
import { stackNotes } from '../../../src/admin/lib/passages.ts';
import { partsOf, withTables } from '../../../src/admin/lib/reading.ts';

describe('notes beside a text', () => {
  it('stand next to their passage and never on top of each other', () => {
    expect(stackNotes([0, 200, 210, 600], [50, 50, 50, 50], 8)).toEqual([0, 200, 258, 600]);
  });

  it('move up again as soon as there is room', () => {
    expect(stackNotes([10, 10, 10, 90], [30, 30, 30, 30], 0)).toEqual([10, 40, 70, 100]);
    expect(stackNotes([], [], 8)).toEqual([]);
  });
});

describe('the text of a document', () => {
  it('shows lines of cells as a table', () => {
    const text = '价格\n\n机型 | 价格\nG1 | ¥899\nG2 | ¥2,399\n\n以上含税。';
    expect(withTables(text)).toBe(
      '价格\n\n\n| 机型 | 价格 |\n| --- | --- |\n| G1 | ¥899 |\n| G2 | ¥2,399 |\n\n\n以上含税。',
    );
  });

  it('leaves alone what is not a table', () => {
    for (const text of [
      'a | b',
      'a | b\nc | d | e',
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
      '一段话\n又一段话',
      '',
    ]) {
      expect(withTables(text)).toBe(text);
    }
  });

  it('is cut between lines, and says when a part is missing', () => {
    const line = `${'x'.repeat(99)}\n`;
    const { parts, cut } = partsOf(line.repeat(1000));
    expect(cut).toBe(false);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(line.repeat(1000));
    expect(parts.every((part) => part.endsWith('\n'))).toBe(true);
    expect(partsOf(line.repeat(3000)).cut).toBe(true);
  });

  it('is cut anywhere when it has no lines', () => {
    const text = 'x'.repeat(70_000);
    expect(partsOf(text)).toMatchObject({ cut: false });
    expect(partsOf(text).parts.join('')).toBe(text);
  });
});

describe('the knowledge map', () => {
  it('has a shade of its own only for questions nobody has asked', () => {
    expect(heat(0, 100)).toBe(0);
    expect(heat(1, 100)).toBe(1);
    expect(heat(1, 1)).toBe(3);
    expect(heat(100, 100)).toBe(3);
  });

  it('gets darker with every step', () => {
    const steps = [0, 2, 25, 90].map((hits) => heat(hits, 100));
    expect(steps).toEqual([0, 1, 2, 3]);
  });
});
