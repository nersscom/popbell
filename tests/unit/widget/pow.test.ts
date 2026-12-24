import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { solve } from '../../../src/widget/pow.ts';
import { leadingZeroBits, prefixHasher } from '../../../src/widget/sha256.ts';

const hex = (state: Int32Array) => Array.from(state, (w) => (w >>> 0).toString(16).padStart(8, '0')).join('');
const node = (s: string) => createHash('sha256').update(s).digest('hex');

describe('sha256', () => {
  it('matches Node for every length around the block boundaries', () => {
    for (let length = 0; length < 200; length++) {
      const prefix = 'x'.repeat(length);
      const hash = prefixHasher(new TextEncoder().encode(prefix));
      expect(hex(hash(''))).toBe(node(prefix));
      expect(hex(hash('12345678901234'))).toBe(node(`${prefix}12345678901234`));
      // The state is reused, so a second call must not see leftovers of the first.
      expect(hex(hash('7'))).toBe(node(`${prefix}7`));
    }
  });

  it('counts leading zero bits across words', () => {
    expect(leadingZeroBits(Int32Array.of(-1, 0))).toBe(0);
    expect(leadingZeroBits(Int32Array.of(1, 0))).toBe(31);
    expect(leadingZeroBits(Int32Array.of(0, 0x00ffffff))).toBe(40);
  });
});

describe('solve', () => {
  it('finds a solution the server accepts', async () => {
    const c = `v1.${'a'.repeat(90)}.sig`;
    const { n } = await solve({ c, bits: 12 });
    expect(Number.parseInt(node(`${c}.${n}`).slice(0, 3), 16)).toBe(0);
  });
});
