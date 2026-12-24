import { expect, it } from 'vitest';
import { data } from '../../../src/server/chat/prompt.ts';
import { quoteFinder } from '../../../src/server/knowledge/quote.ts';
import { cpuTime } from '../cpu.ts';

const DOC = `# 退换货

- **签收 7 天内**可以退货，见[退换条件](https://a.example/r)。
- 已拆封的“食品”不退。

| 机型 | 重量 | 价格 |
| --- | --- | --- |
| G2 | 7.8 kg | ¥2,399 |

Orders of ¥299 or more ship free.`;

it.each([
  ['签收 7 天内可以退货', '签收 7 天内**可以退货'],
  ['签收7天内可以退货，见退换条件。', '签收 7 天内**可以退货，见[退换条件](https://a.example/r)。'],
  ['已拆封的"食品"不退。', '已拆封的“食品”不退。'],
  ['G2 | 7.8 kg | ￥2,399', 'G2 | 7.8 kg | ¥2,399'],
  ['orders of ¥299', null],
  ['签收 17 天内可以退货', null],
  ['可以退货……不退', null],
  ['G2 | 7.8 kg | ¥2,39', 'G2 | 7.8 kg | ¥2,39'],
  ['', null],
])('finds %s', (quote, found) => {
  expect(quoteFinder(DOC)(quote)).toBe(found);
});

it.each([
  '【1】打开电源，见说明[2]。',
  'Set rows[1] and rows[2][3] first.',
  '见脚注[^1]，或 <source> 一节。',
])('finds what a model copies from a prompt, where numbers in brackets are changed: %s', (text) =>
  expect(quoteFinder(`甲。\n${text}\n乙。`)(data(text))).toBe(text),
);

it('does not run words or numbers together', () => {
  expect(quoteFinder('1 | 2 年')('12 年')).toBeNull();
  expect(quoteFinder('There is no table')('notable')).toBeNull();
});

it('finds quotes in the longest document without holding up the server', () => {
  const words = 'the quick brown fox jumps over it '.repeat(30_000);
  const startedAt = cpuTime();
  expect(quoteFinder(`${words}and **returns** end here`)('and returns end here')).toBe(
    'and **returns** end here',
  );
  expect(cpuTime() - startedAt).toBeLessThan(3_000);
});
