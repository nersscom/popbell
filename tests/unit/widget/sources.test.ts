import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { Source } from '../../../src/shared/api.ts';
import * as widget from '../../../src/widget/sources.ts';

const URL_ = 'https://shop.example.com/refund';
const source = (n: number, heading: string | null, snippet: string, url: string | null = URL_): Source => ({
  n,
  title: '退货',
  url,
  heading,
  snippet,
});
const SOURCES = [
  source(1, '条件', '签收后 7 天内可以退。'),
  source(2, '运费', '运费自理。'),
  source(3, '条件', '通电以后不能退。'),
  source(4, null, '退货', null),
];
const miniProgram: typeof widget = createRequire(import.meta.url)(
  '../../../integrations/wechat-miniprogram/popbell/lib/sources.js',
);

describe.each([
  ['widget', widget],
  ['mini program', miniProgram],
])('sources in the %s', (_, { citedSources, mergeSources }) => {
  const numbers = (text: string) => citedSources(mergeSources(SOURCES, text), text).map(({ n }) => n);

  it('counts passages under the same heading as one, with the first number', () => {
    expect(numbers('可以退 [1][3]，运费 [2]。')).toEqual([1, 2]);
    expect(numbers('不能退 [3]。')).toEqual([1]);
    expect(numbers('见【2，4】')).toEqual([2, 4]);
    expect(numbers('没有出处')).toEqual([]);
  });

  it('knows a section by its name as well as by the path to it', () => {
    const said = [
      source(1, '指南 › 烘多久', '例如用 G2 烘 200 克：约 9 分钟。'),
      source(2, '烘多久', '用 G2 烘 200 克：约 9 分钟。'),
      source(3, '清洗 › 多久一次', '每周一次。'),
      source(4, '保养 › 多久一次', '每月一次。'),
    ];
    const merged = mergeSources(said, '[1][2][3][4]');
    expect(citedSources(merged, '[1][2][3][4]').map(({ n }) => n)).toEqual([1, 3, 4]);
    expect(merged.get(2)!.snippet).toBe('例如用 G2 烘 200 克：约 9 分钟。');
  });

  it('shows the passages that the answer rests on, and no others', () => {
    const snippet = (text: string) => mergeSources(SOURCES, text).get(3)!.snippet;
    expect(snippet('不能退 [3]。')).toBe('通电以后不能退。');
    expect(snippet('可以退 [1][3]。')).toBe('签收后 7 天内可以退。\n通电以后不能退。');
    expect(snippet('没有出处')).toBe('签收后 7 天内可以退。');
  });
});
