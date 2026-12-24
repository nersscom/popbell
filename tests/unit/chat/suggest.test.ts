import { beforeEach, expect, it } from 'vitest';
import { createWorld, ORIGIN } from './fakes.ts';

let world: ReturnType<typeof createWorld>;
beforeEach(() => {
  world = createWorld();
});

const suggest = (path: string, over: object = {}, lang: 'zh' | 'en' = 'zh') =>
  world.chat.suggest(world.site, { url: `${ORIGIN}${path}`, title: '某页', ...over }, lang);

it('orders pinned, page and starter questions, without repeats, at most four', () => {
  world.site.settings.behavior.pinned = [{ pattern: '/pricing*', questions: ['年付有折扣吗？'] }];
  world.site.settings.behavior.starters = ['支持试用吗', '怎么退款？', '有发票吗？'];
  world.knowledge.pages = [
    {
      docId: 'p',
      title: '价格',
      url: `${ORIGIN}/pricing`,
      headings: [],
      suggestions: ['年付有折扣吗', '支持试用吗？'],
      content: '',
    },
  ];
  expect(suggest('/pricing')).toEqual([
    { text: '年付有折扣吗？', kind: 'pinned' },
    { text: '支持试用吗？', kind: 'page' },
    { text: '怎么退款？', kind: 'starter' },
    { text: '有发票吗？', kind: 'starter' },
  ]);
});

it('turns the headings of an unknown page into questions and ignores hostile or useless ones', () => {
  const headings = [
    '某页',
    '相关推荐',
    '加微信 v.com 领奖',
    '<img src=x onerror=alert(1)>',
    '电话 13812345678',
    '长'.repeat(80),
    '安装步骤',
    '支持哪些系统？',
    '第三个',
  ];
  expect(suggest('/x', { headings }).map((s) => s.text)).toEqual([
    '介绍一下“安装步骤”',
    '支持哪些系统？',
    '这一页主要讲了什么？',
  ]);
});

it('always offers something, in the language of the visitor', () => {
  expect(suggest('/x', {}, 'en').map((s) => s.kind)).toEqual(['starter', 'starter']);
  expect(suggest('/x', {}, 'en')[0]!.text).toMatch(/^[\x20-\x7e]+$/);
  expect(world.chat.suggest(world.site, { url: '', title: '' }, 'zh').length).toBeGreaterThan(0);
});

it('never offers what other visitors asked', async () => {
  await world.answer('我的秘密问题是什么');
  expect(JSON.stringify(suggest('/x'))).not.toContain('秘密');
});

it.each([
  ['G1 和 G2 有什么区别？', 'G1和G2两款烘焙机有什么区别？', true],
  [
    'What is the difference between G1 and G2?',
    'What are the differences between the G1 and G2 roasters?',
    true,
  ],
  ['G2 多少钱？', 'G2 进阶套装多少钱？', false],
  ['How long do 200 g take in the G2?', 'How long do 200 g take in the G1?', false],
  ['怎么退款？', '怎么退货？', false],
])('offers "%s" and "%s" together unless they ask the same', (first, second, isSame) => {
  world.site.settings.behavior.starters = [first, second];
  expect(suggest('/x').filter((s) => s.kind === 'starter')).toHaveLength(isSame ? 1 : 2);
});
