import { describe, expect, it } from 'vitest';
import { contrast, mix, palette, type Rgb } from '../../../src/widget/color.ts';

const parse = (css: string) => css.match(/\d+/g)!.slice(0, 3).map(Number) as Rgb;

describe('palette', () => {
  it('meets AA for every accent colour in both themes', () => {
    const steps = [0, 51, 102, 153, 204, 255];
    for (const [dark, surface] of [
      [false, [255, 255, 255]],
      [true, [27, 27, 28]],
    ] as [boolean, Rgb][]) {
      for (const r of steps)
        for (const g of steps)
          for (const b of steps) {
            const accent: Rgb = [r, g, b];
            const p = palette(accent, dark, surface);
            expect(contrast(parse(p.onAccent), parse(p.accent)), `on ${accent}`).toBeGreaterThanOrEqual(4.5);
            const chip = mix(surface, accent, Number(p.accentSoft.match(/[\d.]+(?=\)$)/)![0]));
            expect(contrast(parse(p.accentInk), chip), `ink ${accent} ${dark}`).toBeGreaterThanOrEqual(4.5);
          }
    }
  });

  it('keeps a brand colour that already works', () => {
    expect(palette([12, 110, 87], false, [255, 255, 255]).accent).toBe('rgb(12,110,87)');
  });
});
