import { describe, expect, it } from 'vitest';
import { contactIn } from '../../../src/server/chat/contact.ts';
import { isOnlyContact, showsInterest } from '../../../src/server/chat/interest.ts';
import { isReachable } from '../../../src/shared/contact.ts';
import { cpuTime } from '../cpu.ts';

const BUYERS = `G2 多少钱
价格
这款什么价位
贵不贵
有优惠吗
学生有折扣吗
能分期吗
预算两万能买哪台
怎么买
在哪里买
哪儿能买到
想买一台给我妈
可以直接下单吗
有货吗
G2 还有现货吗
有没有库存
什么时候补货
多久能发货
下单后几天发货
交期多长
可以试用吗
能寄样品吗
想预约演示
怎么预约
怎么报名
能定制颜色吗
可以刻字定做吗
我们要 30 台，能批发吗
起订量是多少
公司采购怎么开合同
公司采购 20 台，保修几年
想做你们的代理
怎么加盟
给我报个价
支持 OEM 吗
多 少 钱
How much is the G2?
What does it cost?
Do you offer a student discount?
Is the G2 in stock?
When will it be restocked?
Can I order online?
Where can I buy this?
I'd like a quote for 20 units
Do you sell wholesale?
Can you make a custom size?
Do you offer customization?
Can I get a free trial?
I want to book a demo
Could you send me a free sample?`.split('\n');
const OTHERS = `保修多久
烘 200 克要几分钟
退货运费多少钱
维修多少钱
保修期外修理怎么收费
我买的 G2 坏了
上次买的豆子不新鲜
买了三天能退吗
我的订单什么时候到货
怎么取消预约
购买记录在哪看
怎么修改商品价格
怎么设置库存提醒
库存管理怎么用
怎么设置代理服务器
怎么订阅邮件
功率是多少
适合新手吗
G1 和 G2 有什么区别
怎么清洗
你们在哪里
支持哪些电压
需要 3 个人操作吗
体验怎么样
营业时间
How long is the warranty?
How do I return it?
How much does a repair cost?
I bought a G2 last week and it is broken
Where is my order?
Can I get an invoice for my purchase?
How do I change the price of a product?
How do I clean it?
Is dark mode available?
How do I quote a message?
Where is the sample code?
What are your opening hours?
Which customers do you have?`.split('\n');

describe('buying interest', () => {
  it.each(BUYERS)('is recognised: %s', (text) => expect(showsInterest(text)).toBe(true));
  it.each(OTHERS)('is not read into: %s', (text) => expect(showsInterest(text)).toBe(false));

  it('takes no time on hostile input', () => {
    const start = cpuTime();
    for (const part of ['有', '我想', '怎么', 'how do i ', 'a ', ' ', '1', '微信', 'wx', '价 ', 'a@', '已'])
      for (const check of [showsInterest, isOnlyContact]) check(part.repeat(5000).slice(0, 4000));
    expect(cpuTime() - start).toBeLessThan(500);
  });
});

describe('a way to reach the visitor', () => {
  it.each([
    ['我的电话是 13800138000', '13800138000'],
    ['打我手机 138 0013 8000 谢谢', '138 0013 8000'],
    ['１３８００１３８０００', '13800138000'],
    ['mail me at lin@example.com please', 'lin@example.com'],
    ['微信号：roast_lover', 'roast_lover'],
    ['加我微信 roast-lover8', 'roast-lover8'],
    ['call +1 415 555 0123', '+1 415 555 0123'],
  ])('is found in: %s', (text, contact) => {
    expect(contactIn(text)?.contact).toBe(contact);
    expect(isOnlyContact(text)).toBe(true);
  });

  it.each([
    'G2 多少钱',
    '订单 20261223000123',
    '价格 12800 元',
    '微信支付可以吗',
    '400-820-8820 是你们的电话吗',
    'wx',
  ])('is not read into: %s', (text) => expect(contactIn(text)).toBeNull());

  it('comes with a question of its own in: 电话 13800138000，G2 有货吗', () => {
    expect(isOnlyContact('电话 13800138000，G2 有货吗')).toBe(false);
    expect(isOnlyContact('你好')).toBe(false);
  });

  it('has to be more than a slip', () => {
    for (const text of ['13800138000', 'a@b.cn', '老林 VX roast8']) expect(isReachable(text)).toBe(true);
    for (const text of ['', ' ', 'ok', '好的', '----------']) expect(isReachable(text)).toBe(false);
  });
});
