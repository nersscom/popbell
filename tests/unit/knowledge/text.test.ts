import { describe, expect, it } from 'vitest';
import { normalizeQuestion, splitRuns, stem, tokenize } from '../../../src/server/knowledge/tokenize.ts';
import { normalizeUrl } from '../../../src/server/knowledge/url.ts';
import { matchPath } from '../../../src/shared/glob.ts';
import { cpuTime } from '../cpu.ts';

describe('tokenize', () => {
  it.each([
    ['iPhone15手机壳', 'iPhone 15'],
    ['SKU-A100 的保修期', 'a100'],
    ['SKU-A100 的保修期', 'SKU A100'],
    ['升级到 v2.3.1 版本', '2.3.1'],
    ['升级到 v2.3.1 版本', '2.3'],
    ['¥1,299.00/年', '1299'],
    ['支持 Wi-Fi 6', 'wifi'],
    ['100GB 存储', '100 GB'],
    ['能开发票吗', '发票'],
    ['ＡＰＩ 密钥', 'api'],
    ['C++ 示例', 'c++'],
    ['cancelled subscriptions', 'cancel subscription'],
    ['policies', 'policy'],
    ['Café crème', 'cafe creme'],
    ['東京の配送料はいくらですか', '配送料'],
    ['환불은 어떻게 하나요', '환불'],
  ])('text %j is found by %j', (text, query) => {
    const tokens = new Set(tokenize(text));
    const wanted = tokenize(query);
    expect(wanted.length).toBeGreaterThan(0);
    expect(wanted.filter((token) => tokens.has(token)).length).toBeGreaterThan(0);
  });

  it('keeps versions and prices whole', () => {
    expect(tokenize('2.3.1')).not.toContain('3');
    expect(tokenize('199.50 元')).toContain('199.5');
  });

  it('drops words without meaning', () => {
    expect(tokenize('请问你们这里的是什么呢')).toEqual([]);
    expect(tokenize('how do I do this?')).toEqual([]);
  });

  it('stems related words alike', () => {
    for (const group of [
      'price prices pricing',
      'install installing installation',
      'ship shipping shipped ships',
    ]) {
      expect(new Set(group.split(' ').map(stem)).size).toBe(1);
    }
    expect(stem('address')).toBe(stem('addresses'));
  });

  it.each([
    ['की', 'का'],
    ['ใกล้', 'ไกล'],
    ['bạn', 'bàn'],
    ['mưa', 'mua'],
  ])('keeps the marks that make another word: %j is not %j', (one, other) => {
    const strongest = (text: string) => splitRuns(text).flat()[0]!.tokens[0];
    expect(strongest(one)).not.toBe(strongest(other));
  });

  it('finds words with marks in texts that were indexed before the marks counted', () => {
    // What the index has for them, and what people type who leave the marks out.
    for (const [word, before] of [
      ['कीमत', 'कमत'],
      ['bảo hành', 'bao hanh'],
      ['ราคา', 'ราคา'],
    ] as const) {
      expect(tokenize(word)).toEqual(expect.arrayContaining(before.split(' ')));
    }
  });

  it('gives only letters and digits, because the index takes nothing else for a part of a word', () => {
    for (const token of tokenize('G1 की कीमत, ราคาเท่าไหร่, Đổi trả thế nào, நன்றி')) {
      expect(token).toMatch(/^[\p{L}\p{N}]+$/u);
    }
  });

  it('separates the words of a script without spaces', () => {
    expect(tokenize('G1ราคาเท่าไหร่')).toEqual(expect.arrayContaining(['g1', 'ราคา']));
  });

  it('is fast on long unbroken input', () => {
    const started = cpuTime();
    tokenize('长'.repeat(50_000));
    tokenize('a-'.repeat(50_000));
    tokenize("x'".repeat(50_000));
    tokenize('ก'.repeat(50_000));
    tokenize(`a${'\u0301'.repeat(50_000)}`);
    expect(cpuTime() - started).toBeLessThan(2000);
  });
});

describe('normalizeQuestion', () => {
  it.each([
    ['请问怎么退款呢？', '退款'],
    ['你好，我想问一下如何取消订阅', '取消订阅'],
    ['How do I get a refund?', 'get refund'],
    ['Could you please tell me how to cancel?', 'cancel'],
    ['什么是企业版', '企业版'],
    ['价格 9.9 元吗', '价格9.9元'],
    ['这是什么', '这是什么'],
    ['亲子装多少钱', '亲子装多少钱'],
    ['为什么退款失败', '为什么退款失败'],
  ])('%s → %s', (question, expected) => expect(normalizeQuestion(question)).toBe(expected));

  it('groups different phrasings, and keeps text that is nothing but filler', () => {
    expect(normalizeQuestion('请问如何退款')).toBe(normalizeQuestion('怎么退款？？'));
    expect(normalizeQuestion('请问')).toBe('请问');
    expect(normalizeQuestion('???')).toBe('');
  });
});

describe('normalizeUrl', () => {
  it('gives every variant of an address one key', () => {
    const variants = [
      'https://example.com/docs/a',
      'http://www.example.com/docs/a/',
      'https://EXAMPLE.com:443/docs/a?utm_source=x&gclid=1#part',
      'https://example.com//docs/a/index.html',
      'https://example.com/docs/%61',
    ];
    expect(new Set(variants.map(normalizeUrl))).toEqual(new Set(['https://example.com/docs/a']));
  });

  it('keeps what makes a page different', () => {
    expect(normalizeUrl('https://a.com/p?id=2&b=1')).toBe(normalizeUrl('https://a.com/p?b=1&id=2'));
    expect(normalizeUrl('https://a.com/p?id=2')).not.toBe(normalizeUrl('https://a.com/p?id=3'));
    expect(normalizeUrl('https://a.com:8080/')).not.toBe(normalizeUrl('https://a.com/'));
    expect(normalizeUrl('https://a.com/价格')).toBe(normalizeUrl('https://a.com/%e4%bb%b7%e6%a0%bc'));
    expect(normalizeUrl('https://a.com/A')).not.toBe(normalizeUrl('https://a.com/a'));
  });

  it.each([
    '',
    'not a url',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://u:p@a.com/',
    `https://a.com/${'x'.repeat(3000)}`,
  ])('refuses %j', (url) => expect(normalizeUrl(url)).toBe(''));
});

describe('matchPath', () => {
  it.each([
    ['/pricing', '/pricing/', true],
    ['/pricing*', '/pricing.html', true],
    ['/pricing*', '/pricing/teams', false],
    ['/docs/**', '/docs', true],
    ['/docs/**', '/docs/a/b', true],
    ['/docs/**', '/docsearch', false],
    ['/docs/*', '/docs/a/b', false],
    ['/*/edit', '/post/edit', true],
    ['**/cart', '/shop/zh/cart', true],
    ['/**', '/', true],
    ['*', '/', true],
    ['/价格', '/%E4%BB%B7%E6%A0%BC', true],
    ['https://example.com/a', '/a?x=1#y', true],
    ['', '/', false],
  ])('%s on %s: %s', (glob, path, expected) => expect(matchPath(glob, path)).toBe(expected));

  it('does not hang on stacked wildcards', () => {
    const started = cpuTime();
    expect(matchPath('/**a'.repeat(30), `/${'a/'.repeat(500)}b`)).toBe(false);
    expect(cpuTime() - started).toBeLessThan(500);
  });
});
