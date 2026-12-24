import { describe, expect, it } from 'vitest';
import { tidy, withPassage } from '../../../src/widget/quote.ts';

const PAGE = 'https://shop.example.com/refund?a=1';
const fragment = (snippet: string) => decodeURIComponent(withPassage(PAGE, snippet).split('#')[1] ?? '');

describe('withPassage', () => {
  it('names a short passage as a whole', () => {
    expect(fragment('签收后 7 天内可以退货。')).toBe(':~:text=签收后 7 天内可以退货。');
    expect(fragment('## 退货\n')).toBe(':~:text=退货');
  });

  it('names only the ends of a longer one, so that differences in between do no harm', () => {
    expect(fragment('Returns are free within 7 days. Keep the box! We pay the postage.')).toBe(
      ':~:text=Returns are free within 7 days.,We pay the postage.',
    );
    expect(
      fragment(
        '签收后 7 天内，商品没有使用、配件和包装齐全、并且能够提供购买凭证的，可以无理由退货，运费自理。',
      ),
    ).toBe(':~:text=签收后 7 天内，,运费自理。');
    // A row of a table: each cell is a block of its own.
    expect(fragment('| G2 | **2400 元** | 每锅 250 克 |')).toBe(':~:text=G2,每锅 250 克');
  });

  it('names each passage when there are several, and no short line that may stand in the menu as well', () => {
    expect(fragment('退货\n签收后 7 天内可以退货。\n退回的运费由买家承担。')).toBe(
      ':~:text=签收后 7 天内可以退货。&text=退回的运费由买家承担。',
    );
  });

  it('leaves out notation, and what was cut off', () => {
    expect(
      fragment('1. 打开 [订单页](https://shop.example.com/orders)，点 `退货`。\n2. 填写单号，然后等…'),
    ).toBe(':~:text=打开 订单页，点 退货。');
  });

  it('escapes what has a meaning in a text fragment', () => {
    expect(withPassage(PAGE, 'a-b, c & d')).toBe(`${PAGE}#:~:text=a%2Db%2C%20c%20%26%20d`);
  });

  it('leaves addresses alone that choose the page by their fragment, and passages without words', () => {
    expect(withPassage('https://app.example.com/#/refund', '退货')).toBe('https://app.example.com/#/refund');
    expect(withPassage(PAGE, '| --- |')).toBe(PAGE);
    expect(withPassage(PAGE, '')).toBe(PAGE);
  });
});

describe('tidy', () => {
  it('turns Markdown into running text', () => {
    expect(tidy('## 退货\n- **7 天**内 [可以](https://a.example)退\n- `保留`包装')).toBe(
      '退货 7 天内 可以退 保留包装',
    );
    expect(tidy('| 型号 | 价格 |\n| --- | :-: |\n| G2 | 2400 |')).toBe('型号 价格 G2 2400');
  });
});
