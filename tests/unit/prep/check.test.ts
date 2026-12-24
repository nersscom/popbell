import { describe, expect, it } from 'vitest';
import {
  findFault,
  isPartOf,
  keepsWords,
  lostContent,
  needsPerson,
  tidyAnswer,
} from '../../../src/server/prep/check.ts';

const evidence = (...quotes: string[]) =>
  quotes.map((quote) => ({ docId: 'd', title: '售后', url: null, heading: null, quote }));

describe('findFault', () => {
  const RETURNS = '机器拆了封但没有通电，签收 7 天内可无理由退货，退回运费由买家承担。';
  const TABLE = [
    '情况 | 能否退换 | 退回运费',
    '生豆未拆封 | 签收 7 天内可退 | 买家承担',
    '生豆已拆封 | 食品，不退不换（质量问题除外） | —',
  ];

  it.each([
    ['签收 7 天内，没有通电的机器可以无理由退货。', [RETURNS]],
    ['签收七天内可以退货，没有通电就行。', [RETURNS]],
    [
      '生豆未拆封时，签收 7 天内可以退，退回运费由买家承担。生豆已拆封时，作为食品不退不换，质量问题除外。',
      TABLE,
    ],
    ['共有 3 款：日晒 ¥45，水洗 ¥39，蜜处理 ¥29。', ['日晒 | ¥45', '水洗 | ¥39', '蜜处理 | ¥29']],
    ['重量是 7.8 kg，宽 24 cm。', ['G2 | 7.8 kg | 42 × 24 × 30 cm']],
    [
      'G1 没有手机 App，也没有滤烟。',
      ['项目 | G1 | G2', '手机 App | 无 | 蓝牙连接', '滤烟 | 无，需开窗 | 内置滤芯'],
    ],
    ['请发邮件到 help@gulu.example。', ['发到 help@gulu.example，客服在 1 个工作日内回复。']],
  ])('accepts %s', (answer, quotes) => {
    expect(findFault({ question: '可以退货吗？', answer, evidence: evidence(...quotes) })).toBeNull();
  });

  it.each([
    ['a wrong number', '签收 15 天内可以退货。', [RETURNS], '15'],
    ['a price from nowhere', '退货收取 ¥1,299 的费用。', [RETURNS], '1299'],
    ['a made-up address', '签收 7 天内可以退货，请写信到 a@evil.example。', [RETURNS], 'a@evil.example'],
    [
      'a made-up link',
      '签收 7 天内可以退货，见 https://evil.example/x。',
      [RETURNS],
      'https://evil.example/x',
    ],
    ['a link with another path', '见 https://a.example/pay2', ['见 https://a.example/pay'], 'a.example/pay2'],
    ['another phone number', '请拨打 400-820-8821。', ['客服电话 400-820-8820'], '400-820-8821'],
    ['another product', 'G3 的重量是 7.8 kg。', ['G2 | 7.8 kg'], 'G3'],
  ])('finds %s', (_, answer, quotes, named) => {
    const fault = findFault({ question: '可以退货吗？', answer, evidence: evidence(...quotes) });
    expect(fault?.objection).toContain(named);
    expect(fault?.reason).toMatch(/原文里找不到/);
  });

  it('finds a flipped cell of a table', () => {
    const quotes = evidence('项目 | G1 | G2', '手机 App | 蓝牙连接 | 蓝牙连接');
    expect(
      findFault({ question: 'G1 有 App 吗？', answer: '没有手机 App。', evidence: quotes }),
    ).not.toBeNull();
  });

  it('finds a flipped statement', () => {
    const [item] = [
      { question: '可以退货吗？', answer: '签收 7 天内不可无理由退货。', evidence: evidence(RETURNS) },
    ];
    expect(findFault(item!)?.reason).toMatch(/对不上/);
  });

  it('finds an answer in the wrong language, and one that talks about the page', () => {
    const quotes = evidence(RETURNS);
    expect(findFault({ question: 'Can I return it?', answer: '可以。', evidence: quotes })?.reason).toMatch(
      /language/,
    );
    expect(
      findFault({ question: '可以退吗？', answer: '根据页面，7 天内可以退。', evidence: quotes })?.reason,
    ).toMatch(/转述/);
    for (const answer of [
      '没有标注更换周期。',
      '每 40 锅换一次，要不要注册账号没有说明。',
      'The price is not stated.',
    ])
      expect(findFault({ question: '多久换？', answer, evidence: quotes }), answer).not.toBeNull();
  });
});

describe('needsPerson', () => {
  const site = {
    isOwnHost: (host: string) => host === 'gulu.example',
    isOwners: (docId: string | null) => docId === 'own',
    countWith: (text: string) => (text === '400-820-8820' ? 3 : 1),
  };
  const statement = (answer: string, docId = 'page') => ({
    question: '怎么付款？',
    answer,
    evidence: [{ docId, title: '付款', url: null, heading: null, quote: answer }],
  });

  it.each([
    '请转账到账号 6222 0212 3456 7890，户名李四。',
    'IBAN DE89 3704 0044 0532 0130 00',
    'USDT 钱包地址 TQ5NMqJjhpQGK7YJbESKtNCo86PAk9RR1x',
    '后台默认密码是 admin123。',
    '加微信 gulu_pay88 下单。',
    '付款链接 https://pay.evil.example/x',
    '写信到 boss@evil.example',
    '请拨打 138 1234 5678',
  ])('stops %s', (answer) => {
    expect(needsPerson(statement(answer), site)).not.toBeNull();
    // The owner's own files may say it.
    expect(needsPerson(statement(answer, 'own'), site)).toBeNull();
  });

  it.each([
    '写信到 help@gulu.example',
    '见 https://gulu.example/help',
    '请拨打 400-820-8820',
    '支持微信和支付宝付款。',
    '密码可以在设置里修改。',
    '¥2,399',
  ])('lets %s pass', (answer) => {
    expect(needsPerson(statement(answer), site)).toBeNull();
  });
});

describe('keepsWords', () => {
  it.each([
    ['可以货到付款吗？', '不行', '不行，不可以货到付款。', true],
    ['运费多少？', '满99包邮', '满 99 元包邮。', true],
    ['运费多少？', '满99包邮', '满 199 元包邮。', false],
    ['运费多少？', '满99包邮', '满 99 元包邮，3 天内送达。', false],
    ['可以货到付款吗？', '不行', '可以货到付款。', false],
    ['可以货到付款吗？', '不行', '不行，目前不支持货到付款，您可以刷卡。', false],
    ['可以开发票吗？', '可以，电子票', '可以开发票，我们提供电子发票。', true],
    ['周末上班吗？', '周末休息', '周末上班。', false],
    ['Is there a free trial?', '14 days', 'Yes, there is a free trial of 14 days.', true],
    ['Is there a free trial?', '14 days', 'Yes, a free trial of 14 days, no credit card needed.', false],
    ['几天内可以退货？', '7天', '7 天内可以退货。', true],
    ['几天内可以退货？', '7天', '签收后 7 天内可以退货，请保留包装。', false],
    ['支持哪些付款方式？', '微信 支付宝', '支持微信和支付宝付款。', true],
    ['找谁？', '找王经理 010-88886666', '请联系王经理。', false],
    ['Do you ship abroad?', 'only EU', 'We only ship to the EU.', true],
  ])('%s %s -> %s: %s', (question, words, sentence, isKept) => {
    expect(keepsWords(question, words, sentence)).toBe(isKept);
  });
});

describe('isPartOf', () => {
  it.each([
    ['G1 和 G2 分别多重？', 'G2 多重', true],
    ['G1 和 G2 分别多重？', 'G3 多重', false],
    ['G1 和 G2 分别多重？', '机器多重', false],
    ['运费多少？', '包邮吗', true],
    ['运费多少？', 'How much is shipping?', false],
  ])('%s covers %s: %s', (question, phrasing, isCovered) => {
    expect(isPartOf(question, phrasing)).toBe(isCovered);
  });
});

it('tidies answers', () => {
  expect(tidyAnswer('# 退货\n\n<b>7 天</b>内可以 [1]。\n![图](http://x/y.png)\n\n\n\n完')).toBe(
    '**退货**\n\n7 天内可以。\n图\n\n完',
  );
});

it('leaves code as it is', () => {
  const script = '要粘贴的代码是：`<script src="/widget.js"></script>`。';
  expect(tidyAnswer(`<b>${script}</b>`)).toBe(script);
  const block = '```html\n# not a heading\n<div id="a">list[1]</div>\n```';
  expect(tidyAnswer(block)).toBe(block);
});

it('knows when code has been lost', () => {
  expect(lostContent('要粘贴的代码是：``。')).toBe(true);
  expect(lostContent('Paste ` ` there.')).toBe(true);
  expect(lostContent('```\n```')).toBe(true);
  expect(lostContent('Type `` ` `` or `x`, then:\n```\nnpm i\n```')).toBe(false);
  const fault = findFault({ question: '代码是什么？', answer: '代码是：``。', evidence: evidence('代码') });
  expect(fault?.reason).toBe('答案里的代码缺失了。');
});
