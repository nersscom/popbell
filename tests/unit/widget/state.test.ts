import { describe, expect, it } from 'vitest';
import { pageLabel, samePage } from '../../../src/widget/state.ts';

describe('samePage', () => {
  it('ignores what does not change the page', () => {
    const page = 'https://example.com/docs?id=7';
    for (const other of [
      'http://www.example.com/docs/?id=7#top',
      'https://example.com/docs?id=7&utm_source=x&gclid=y',
      'https://example.com/docs?utm_source=x&id=7',
    ]) {
      expect(samePage(page, other), other).toBe(true);
    }
    expect(samePage('https://example.com/index.html', 'https://example.com/?ref=mail')).toBe(true);
  });

  it('keeps different pages apart', () => {
    expect(samePage('https://example.com/docs?id=7', 'https://example.com/docs?id=8')).toBe(false);
    expect(samePage('https://example.com/docs', 'https://example.com/docs/start')).toBe(false);
    expect(samePage('https://example.com/#/a', 'https://example.com/#/b')).toBe(false);
    expect(samePage(null, 'https://example.com/')).toBe(false);
  });
});

describe('pageLabel', () => {
  it('drops the site name', () => {
    expect(pageLabel('Pricing | Acme', 'Acme')).toBe('Pricing');
    expect(pageLabel('价格与订阅 · 咕噜焙', '咕噜焙（演示）')).toBe('价格与订阅');
    expect(pageLabel('Acme', 'Acme')).toBe('Acme');
    expect(pageLabel('Well-known facts', 'Acme')).toBe('Well-known facts');
  });
});
