import { describe, expect, it } from 'vitest';
import { findPassage } from '../../../src/widget/passage.ts';

const quote = (page: string, snippet: string) => findPassage(page, snippet).map(([a, b]) => page.slice(a, b));

describe('findPassage', () => {
  it('ignores whitespace, case, punctuation and Markdown', () => {
    const page =
      'Intro.\n   Refunds are   accepted within\n 30 days of\u00a0purchase, no questions asked. More.';
    expect(quote(page, '**Refunds** are [accepted](https://x.com/a) within 30 days of purchase')).toEqual([
      'Refunds are   accepted within\n 30 days of\u00a0purchase',
    ]);
    expect(quote('支持 ７ 天无理由退货。其他', '支持7天无理由退货')).toEqual(['支持 ７ 天无理由退货。']);
  });

  it('matches list items although the page has no markers in its text', () => {
    const page = 'Plans Free plan for individuals Pro plan for teams of five Contact us';
    expect(quote(page, '1. Free plan for individuals\n2. Pro plan for teams of five')).toEqual([
      'Free plan for individuals Pro plan for teams of five',
    ]);
  });

  it('highlights the sentences that still exist when others changed', () => {
    const page =
      'Shipping takes three days. Something new was inserted here by the editor. Returns are free of charge.';
    expect(quote(page, 'Shipping takes three days. Returns are free of charge.')).toEqual([
      'Shipping takes three days.',
      'Returns are free of charge.',
    ]);
  });

  it('survives an edited word', () => {
    const page = 'xx The quick brown fox jumps over the lazy dog near the river bank at dawn yy';
    const [hit] = quote(page, 'The quick brown fox leaps over the lazy dog near the river bank at dawn');
    expect(hit).toContain('over the lazy dog near the river bank');
  });

  it('prefers the occurrence next to the longest match', () => {
    const page = `Free plan ${'menu '.repeat(200)} Our prices. Free plan covers one site with everything you need.`;
    const spans = findPassage(page, 'Free plan\ncovers one site with everything you need');
    expect(spans).toHaveLength(1);
    expect(spans[0]![0]).toBeGreaterThan(900);
  });

  it('leaves out a row between two that are quoted, but not a footnote number', () => {
    const page = '月订\n¥79 / 月\n1 期\n季订\n¥219 / 季\n3 期\n年订\n¥828 / 年\n12 期';
    expect(quote(page, '月订 | ¥79 / 月 | 1 期\n年订 | ¥828 / 年 | 12 期')).toEqual([
      '月订\n¥79 / 月\n1 期',
      '年订\n¥828 / 年\n12 期',
    ]);
    expect(quote('运费由买家承担。12 质量问题除外。', '运费由买家承担。\n质量问题除外。')).toHaveLength(1);
  });

  it('finds nothing in an unrelated page', () => {
    expect(
      findPassage('A completely different page about gardening.', 'Refunds within 30 days of purchase'),
    ).toEqual([]);
    expect(findPassage('abc', '')).toEqual([]);
    expect(findPassage('', 'something here')).toEqual([]);
  });

  it('does not split emoji and other wide characters', () => {
    expect(quote('a 𠮷野家 b', '𠮷野家')).toEqual(['𠮷野家']);
  });
});
