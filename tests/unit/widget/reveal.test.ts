import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { nextLength } from '../../../src/widget/reveal.ts';

const miniProgram = createRequire(import.meta.url)(
  '../../../integrations/wechat-miniprogram/popbell/lib/reveal.js',
);
const FRAME = 1000 / 60;

/** Milliseconds until the whole text can be seen. */
function typed(text: string, next = nextLength, isWriting = false): number {
  let shown = 0;
  let ms = 0;
  while (shown < text.length) {
    shown = next(text, shown, FRAME, isWriting);
    ms += FRAME;
  }
  return ms;
}

describe.each([
  ['widget', nextLength],
  ['mini program', miniProgram.nextLength as typeof nextLength],
])('typing in the %s', (_, next) => {
  it('takes about a second for 300 tokens', () => {
    expect(typed('烘'.repeat(300), next)).toBeGreaterThan(800);
    expect(typed('烘'.repeat(300), next)).toBeLessThan(1050);
    // A thousand letters are about 300 tokens.
    expect(typed('roast '.repeat(167), next)).toBeGreaterThan(800);
    expect(typed('roast '.repeat(167), next)).toBeLessThan(1050);
  });

  it('keeps a steady speed, so that it looks like typing', () => {
    const text = '烘'.repeat(400);
    const early = next(text, 100, FRAME, false) - 100;
    const late = next(text, 300, FRAME, false) - 300;
    expect(early).toBe(late);
  });

  it('does not make anybody wait for a very long answer', () => {
    expect(typed('烘'.repeat(4000), next)).toBeLessThan(7500);
  });

  it('spreads a burst from the model over several frames', () => {
    const burst = '一二三四五六七八九十';
    expect(next(burst, 0, FRAME, true)).toBeLessThan(5);
    expect(typed(burst, next, true)).toBeLessThan(400);
  });

  it('never shows half a character', () => {
    const text = '😀'.repeat(50);
    let shown = 0;
    while (shown < text.length) {
      shown = next(text, shown, 1, false);
      expect(shown % 2).toBe(0);
    }
  });
});
