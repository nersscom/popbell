import { expect, it } from 'vitest';
import { redactPath, redactPii } from '../../../src/shared/redact.ts';
import { cpuTime } from '../cpu.ts';

it.each([
  ['我的手机号是13812345678，请回电', '我的手机号是[phone]，请回电'],
  ['+86 138-1234-5678 / 86 13812345678', '[phone] / [phone]'],
  ['座机010-62345678或0571-8765432', '座机[phone]或[phone]'],
  ['Call (415) 555-2671 or 415-555-2671', 'Call [phone] or [phone]'],
  ['UK +44 20 7946 0958.', 'UK [phone].'],
  ['发到 zhang.san+a@mail.example.com.cn 吧', '发到 [email] 吧'],
  ['身份证11010519491231002X', '身份证[id]'],
  ['card 4111 1111 1111 1111 exp 12/27', 'card [card] exp 12/27'],
  ['卡号6222021234567890128。', '卡号[card]。'],
  ['电话１３８１２３４５６７８，价格１２９９元', '电话[phone]，价格１２９９元'],
  ['＋８６　１３８－１２３４－５６７８ 或 ｚｈａｎｇ＠ｅｘａｍｐｌｅ．ｃｏｍ', '[phone] 或 [email]'],
  ['008613812345678 / 0086-138-1234-5678 / 0086 10 62345678', '[phone] / [phone] / [phone]'],
  ['138.1234.5678 或 010.62345678', '[phone] 或 [phone]'],
  ['138–1234–5678，分机 13812345678-1234', '[phone]，分机 [phone]'],
])('masks personal data: %s', (input, expected) => {
  expect(redactPii(input)).toBe(expected);
});

it.each([
  '订单 20261222000123456 什么时候发货',
  '价格 1299.00 元，2026-12-22 到期',
  '客服热线 400-820-8820',
  'SKU A-100-2000, 192.168.100.200, v1.13.8',
  'https://shop.example.com/item/1000000000000?spm=a1',
  '1234567890',
  '订单 13812345678-20261222',
  '订单号：２０２６１２２２０００１２３４５６，共１，２９９．００元',
  '批号 0123 20261222，编号 0086123',
  '版本 138.12.34、10.0.19045.3803，2026.12.22 至 2027.01.05',
  '￥1,299.00～￥2,699.00，尺寸 138.5×123.45',
])('keeps business data: %s', (text) => {
  expect(redactPii(text)).toBe(text);
});

it.each([
  ['/u/john@example.com/13812345678', '/u/[email]/[phone]'],
  ['/u/john%40example.com?tab=1', '/u/[email]?tab=1'],
  [
    '/%E7%94%A8%E6%88%B7%EF%BC%91%EF%BC%93%EF%BC%98%EF%BC%91%EF%BC%92%EF%BC%93%EF%BC%94%EF%BC%95%EF%BC%96%EF%BC%97%EF%BC%98',
    '/%E7%94%A8%E6%88%B7[phone]',
  ],
  ['/item/20261222000123456', '/item/20261222000123456'],
  ['/%E4%BA%A7%E5%93%81/a%2Fb?x=%20#top', '/%E4%BA%A7%E5%93%81/a%2Fb?x=%20#top'],
  ['/broken%E4%', '/broken%E4%'],
])('masks personal data in the path %s', (path, expected) => {
  expect(redactPath(`https://shop.example.com${path}`)).toBe(`https://shop.example.com${expected}`);
});

it('stays fast on hostile input', () => {
  const started = cpuTime();
  for (const unit of ['1', '1 ', 'a.', '+1 ', '1-', 'a@', '(2']) redactPii(unit.repeat(16_000));
  expect(cpuTime() - started).toBeLessThan(500);
});
