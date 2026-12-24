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
Could you send me a free sample?
这个怎么卖
大概要多少
一个月多少
能再低点吗
双十二有活动吗
企业版和专业版差多少
我想装一套
能给个方案吗
能上门看看吗
想找你们做个官网
有销售可以聊聊吗
开通要多少
支持货到付款吗
来两台
现在下单什么时候能到
黑色还有吗
哪里可以看到实物
能体验一下吗
续费多少
怎么办理
想订个包间
what are your rates?
how do I get one?
we need 50 of these
do you ship to Canada?
who can I talk to about a partnership?
is there a sale on?
how do I upgrade to the paid plan?
do you have size 42?
can you build something like this for us?
can I reserve a table for Saturday?
what's the minimum I have to order?
这个多少钱
你们家套餐咋收费的
周六晚上还有包间吗，8个人
可以先体验一节私教课吗
代理加盟怎么谈
交期多久 我们下个月要用
可以支付宝付吗 我现在想下单
这辆车能试驾吗
去日本的跟团游还有名额吗
婚礼摄影还能接五月的单吗
链接发我一下 我要拍
运费多少 我打算多买几件
生日蛋糕明天能做好吗 要8寸的
how much is it
can I try it before committing
we're looking to become a reseller, who do I talk to
can I schedule a test drive
how much for a gym membership
looking for invisalign, roughly what am i looking at
is there a cheaper tier for nonprofits
where do I checkout
are you taking on new clients
thinking about switching from our current provider, what would it cost for 50 seats
想order五十套 有bulk discount吗
你们接不接小批量打样`.split('\n');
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
Which customers do you have?
这个怎么用
要多少克豆子
有多少种颜色
怎么开通通知
付款失败怎么办
运费险怎么理赔
怎么取消会员
怎么联系客服
几点关门
这个方案有什么缺点
还有别的办法吗
体验不好怎么反馈
免费版的数据保存多久
位置怎么调
快递到哪了
能看看我的订单吗
What size is it?
How do I cancel my plan?
Is there a manual available?
Can I try another browser?
I need help with setup
What rate limit does the API have?
Is it free of BPA?
Where is my package?
订单号在哪里看
付款成功了但订单显示未支付
我要取消明天的预约
wifi密码是多少
公司是哪年成立的
登录不上去 一直说验证码错误
支持mac系统吗
上次修完又坏了
结业证书啥时候发
付款页面一直转圈我上周那单到底扣钱没
少发了一件
我的车保养提醒灯亮了是啥意思
你好
how do I reset my password
my payment failed on the renewal and now I'm locked out
what time do you open
i left my jacket at your restaurant yesterday
is there a manual online
how to export my data
it arrived damaged
when will my test results be ready
the pricing page wont load
can I change the shipping address on an order I placed this morning
do you have a newsletter
are you a bot
do you allow dogs in the lobby
pro版的dark mode在哪里开
How do I reserve disk space?`.split('\n');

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
