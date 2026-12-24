import { describe, expect, it } from 'vitest';
import { SAME_QUESTION } from '../../../src/server/knowledge/faq.ts';
import { addFaq, setup } from './helpers.ts';

const { db, site, knowledge } = setup();

/** Score of a question against a knowledge base with this single FAQ entry. */
function score(faq: string, asked: string): number {
  db.exec('DELETE FROM faqs');
  addFaq(db, site.id, faq);
  knowledge.bumpVersion(site.id);
  return knowledge.matchFaq(site.id, asked)?.score ?? 0;
}

describe('matchFaq', () => {
  it.each([
    ['怎么退款', '请问如何退款？'],
    ['怎么退款', '怎么申请退款'],
    ['安装要多少钱', '请告诉我安装要多少钱'],
    ['Do you ship to Canada?', 'do u ship to canada'],
    ['How much are the filters?', 'how much r the filters'],
    ['怎么退款', '退款'],
    ['怎么退款', '退款流程'],
    ['怎么取消订阅', '订阅怎么取消'],
    ['能开发票吗', '你们能不能开发票'],
    ['退款多久到账', '退款什么时候到账'],
    ['专业版多少钱', '专业版怎么收费？'],
    ['专业版多少钱', '请问专业版的价格是多少'],
    ['支持7天无理由退货吗', '7天无理由退货支持吗'],
    ['支持 Wi-Fi 吗', '支持wifi吗'],
    ['How do I get a refund?', 'how can I get refunds'],
    ['How do I cancel my subscription?', 'Could you please tell me how to cancel my subscription?'],
    ['Do you offer a free trial?', 'is there a free trial'],
    ['What are your opening hours?', 'opening hours'],
    ['How do I log in?', 'how to login'],
    ['What is the return policy?', "what's your return policy"],
    ['How do I cancel my order?', "I'd like to cancel my order"],
    ['怎么暂停订阅', '请问订阅如何暂停？'],
    ['发票怎么开', '怎么开发票'],
    ['PDF能转Word吗', '请问 PDF 可以转 Word 吗？'],
    ['提现要多少钱', '提现怎么收费'],
    ['几天能到', '什么时候能到'],
    ['支持支付宝吗', '支付宝可以用吗'],
    ['Can I convert PDF to Word?', 'can i convert pdfs to word?'],
    ['Do you ship to the US?', 'do you ship to the USA?'],
    ['Do you ship to the US?', 'Do you ship to the U.S.?'],
    ['Do you ship to us?', 'DO YOU SHIP TO US?'],
    ['Is size M in stock?', 'is size m in stock'],
    ['How much does it cost to withdraw?', 'What is the price to withdraw?'],
    ['Can I get a refund?', 'Do you offer refunds?'],
    ['需要预约吗', '要预约吗'],
    ['要预约吗', '要不要预约'],
    ['你们的地址在哪里', '地址在哪里'],
    ['在哪里下单', '哪里可以下单'],
    ['How long does delivery take?', 'Could you tell me how long delivery takes?'],
    ['Where can I park?', 'Where do I park?'],
    ['Where is my order?', 'where is my order'],
  ])('%s = %s', (faq, asked) => expect(score(faq, asked)).toBeGreaterThanOrEqual(0.9));

  it.each([
    ['怎么付款', '怎么退款'],
    ['不支持退款吗', '支持退款吗'],
    ['我能退款', '我不能退款'],
    ['怎么退款', '为什么退款'],
    ['怎么退款', '为什么退款失败'],
    ['怎么退款', '退款多久到账'],
    ['怎么退款', '怎么'],
    ['怎么退款', '你好'],
    ['专业版多少钱', '企业版多少钱'],
    ['iPhone 15 多少钱', 'iPhone 16 多少钱'],
    ['A-100 保修多久', 'A-200 保修多久'],
    ['版本 2.1 支持什么', '版本 2.2 支持什么'],
    ['支持7天无理由退货吗', '支持30天无理由退货吗'],
    ['怎么从北京寄到上海', '怎么从上海寄到北京'],
    ['能登录但收不到验证码', '不能登录但收到验证码'],
    ['需要注册吗', '可以注册吗'],
    ['怎么注册', '怎么注销'],
    ['怎么删除账号', '怎么删除账号里的订单'],
    ['怎么关闭自动续费', '怎么开启自动续费'],
    ['什么是订阅', '怎么订阅'],
    ['怎么修改价格', '修改要多少钱'],
    ['支持支付宝吗', '支持微信吗'],
    ['怎么申请', '怎么办理'],
    ['How do I sign up?', 'How do I sign out?'],
    ['How do I turn on notifications?', 'How do I turn off notifications?'],
    ['How do I migrate from Shopify to Woo?', 'How do I migrate from Woo to Shopify?'],
    ['How do I cancel my order?', "Why can't I cancel my order?"],
    ['How much is the Pro plan?', 'How much is the Basic plan?'],
    ['Do you ship to Canada?', 'Do you ship from Canada?'],
    ['Is shipping free?', 'Is shipping not free?'],
    ['?', '!'],
    // Who does it to whom, and what becomes what.
    ['Can I convert PDF to Word?', 'Can I convert Word to PDF?'],
    ['PDF能转Word吗', 'Word能转PDF吗'],
    ['PDF怎么转Word', '怎么转Word为PDF'],
    ['PDF怎么转', '怎么转PDF'],
    ['人民币怎么换', '怎么换人民币'],
    ['美元能换人民币吗', '人民币能换美元吗'],
    ['Can students invite teachers?', 'Can teachers invite students?'],
    ['所有者能删除管理员吗', '管理员能删除所有者吗'],
    ['管理员能被删除吗', '管理员能删除吗'],
    ['Can admins delete members?', 'Can admins be deleted by members?'],
    ['Can admins be deleted?', 'Can admins delete?'],
    ['学生怎么邀请', '怎么邀请学生'],
    ['谁能邀请', '能邀请谁'],
    ['Who can invite?', 'Who can I invite?'],
    ['能给朋友转账吗', '朋友能转账吗'],
    ['Can I call you?', 'Can you call me?'],
    ['你们能联系我吗', '我能联系你们吗'],
    ['怎么联系你们', '你们怎么联系我'],
    ['Do you buy used machines?', 'Can I buy used machines?'],
    ['你们能安装吗', '我能安装吗'],
    ['安装要多少钱', '请你们安装要多少钱'],
    ['能安装吗', '能自己安装吗'],
    ['How do I invite someone to a team?', 'How do I get invited to a team by someone?'],
    ['Word 支持 PDF 吗', 'PDF 支持 Word 吗'],
    // Short words that carry the meaning.
    ['How long is shipping?', 'How long is shipping to the US?'],
    ['How long is shipping?', 'how long is shipping to the us'],
    ['Do you ship to us?', 'Do you ship to the US?'],
    ['Do you ship to us?', 'Do you ship to US?'],
    ['Do you offer support?', 'Do you offer IT support?'],
    ['Do I need to pick it up?', 'Do I need an ID to pick it up?'],
    ['Is size M in stock?', 'Is size S in stock?'],
    ['S码有货吗', 'M码有货吗'],
    ['套餐多少钱', 'A套餐多少钱'],
    ['Do you support C?', 'Do you support C#?'],
    ['Is the model in stock?', 'Is model A in stock?'],
    ['Do you have shirts with sleeves?', 'Do you have shirts with long sleeves?'],
    ['Is there a pass?', 'Is there a day pass?'],
    ['How do I use a gift card?', 'How do I get a gift card?'],
    ['怎么用优惠券', '怎么得优惠券'],
    ['Do you accept gift cards?', 'Do you have gift cards?'],
    ['支持礼品卡吗', '有礼品卡吗'],
    ['支持信用卡吗', '有信用卡吗'],
    ['能用礼品卡吗', '有礼品卡吗'],
    ['Do you refund gift cards?', 'Do you refund to gift cards?'],
    ['Is it for sale?', 'Is there a sale?'],
    ['怎么审核', '怎么通过审核'],
    // Amounts and times.
    ['How much does it cost to withdraw?', 'How much can I withdraw?'],
    ['提现要多少钱', '能提现多少钱'],
    ['能提现多少钱', '多少钱能提现'],
    ['包邮多少钱', '多少钱包邮'],
    ['一天能提现几次', '一天能提现多少'],
    ['How much is the box?', 'How much is in the box?'],
    ['How much can I store?', 'How many can I store?'],
    ['Does delivery take 1-2 days?', 'Does delivery take 12 days?'],
    ['Is shipping free over $50?', 'Is shipping free over €50?'],
    ['Can it run at 10 °C?', 'Can it run at -10 °C?'],
    ['能用3天吗', '能用3次吗'],
    ['买一个包邮吗', '买包邮吗'],
    ['付款前能取消吗', '付款后能取消吗'],
    ['Can I cancel before paying?', 'Can I cancel after paying?'],
    ['Are you open at 8 am?', 'Are you open at 8?'],
    ['几天内能退货', '退货要几天'],
    ['几点发货', '几天发货'],
    ['How long is shipping?', 'When is shipping?'],
    ['保修几年', '能保修吗'],
    ['数据线多长', '有数据线吗'],
    ['退款时间', '怎么退款'],
    ['配送中能退款吗', '配送能退款吗'],
    // What is asked about it.
    ['退货需要什么', '退货需要吗'],
    ['Which documents do I need?', 'Do I need documents?'],
    ['What can I return?', 'Can I return it?'],
    ['可以退什么', '可以退吗'],
    ['Should I register?', 'Can I register?'],
    ['发货了吗', '能发货吗'],
    ['Was I charged?', 'Will I be charged?'],
    ['I cancelled my order', 'How do I cancel my order?'],
    ['Are you open?', 'Can I open it?'],
    ['怎么配送', '配送怎么样'],
    ['订单怎么取消', '订单取消了怎么办'],
    ['会员是什么', '有什么会员'],
    ['What if I cancel?', 'What can I cancel?'],
    ['不想续费怎么办', '想续费怎么办'],
    ['会不会扣款', '怎么扣款'],
    ['可以预约吗', '要预约吗'],
    ['可以押金吗', '要押金吗'],
    ['可以注册吗', '要注册吗'],
    ['在哪里退款', '退款在哪里'],
    ['能停多久', '要停多久'],
    ['我的地址是什么', '你们的地址是什么'],
    ['Where can I order?', 'Where is my order?'],
    ['Where can I get a refund?', 'Where is my refund?'],
    ['How much do I need to buy?', 'How much can I buy?'],
    ['How many do I have to order?', 'How many can I order?'],
    ['How long do I have to park?', 'How long can I park?'],
    ['What is your address?', 'What is my address?'],
    ['What is the address?', 'What is my address?'],
  ])('%s ≠ %s', (faq, asked) => {
    expect(score(faq, asked)).toBe(0);
    expect(score(asked, faq)).toBe(0);
  });

  it('matches variants, ignores disabled entries and notices changes', () => {
    db.exec('DELETE FROM faqs');
    const id = addFaq(db, site.id, '营业到几点', ['晚上几点关门'], '晚上十点');
    knowledge.bumpVersion(site.id);
    expect(knowledge.matchFaq(site.id, '请问晚上几点关门呀')).toMatchObject({
      id,
      answer: '晚上十点',
      score: 1,
    });
    db.prepare('UPDATE faqs SET enabled = 0 WHERE id = ?').run(id);
    knowledge.bumpVersion(site.id);
    expect(knowledge.matchFaq(site.id, '晚上几点关门')).toBeNull();
  });

  it('leaves the order of the words to the model, which still gets the entry as material', async () => {
    expect(score('Can I convert PDF to Word?', 'Can I convert Word to PDF?')).toBeLessThan(SAME_QUESTION);
    const [first] = await knowledge.search(site.id, { text: 'Can I convert Word to PDF?' });
    expect(first?.title).toBe('Can I convert PDF to Word?');
  });

  it('leaves long messages to the search', () => {
    expect(score('怎么退款', `怎么退款${'，我上周买的杯子'.repeat(40)}`)).toBe(0);
  });
});

describe('answers written by the model', () => {
  const quote = '满 99 元包邮。';
  async function world() {
    const t = setup();
    const { id } = await t.knowledge.upsert(t.site.id, {
      kind: 'text',
      title: '运费',
      content: `# 运费\n\n${quote}`,
    });
    const evidence = JSON.stringify([{ docId: id, title: '运费', url: null, heading: '运费', quote }]);
    addFaq(t.db, t.site.id, '包邮吗', [], '满 99 元包邮。');
    t.db.prepare("UPDATE faqs SET origin = 'ai', evidence = ?").run(evidence);
    t.knowledge.bumpVersion(t.site.id);
    return { ...t, id, match: () => t.knowledge.matchFaq(t.site.id, '包邮吗')?.answer };
  }

  it('are served only as long as their quotes stand in the documents', async () => {
    const { knowledge, site, id, match } = await world();
    expect(match()).toBe('满 99 元包邮。');
    const change = (content: string) =>
      knowledge.upsert(site.id, { kind: 'text', title: '运费', content }, { id });
    await change('# 运费\n\n**满 99 元**包邮。每天发货。');
    expect(match()).toBe('满 99 元包邮。');
    await change('# 运费\n\n满 199 元包邮。');
    expect(match()).toBeUndefined();
    const hits = await knowledge.search(site.id, { text: '包邮吗' });
    expect(hits.map(({ text }) => text).join()).not.toContain('满 99 元');
  });

  it('stay when a person has changed them, but name a source only as long as it says so', async () => {
    const { db, knowledge, site, id } = await world();
    db.prepare("UPDATE faqs SET origin = 'person', answer = '满 99 元就包邮。'").run();
    knowledge.bumpVersion(site.id);
    const match = () => knowledge.matchFaq(site.id, '包邮吗');
    const change = (content: string) =>
      knowledge.upsert(site.id, { kind: 'text', title: '运费', content }, { id });
    expect(match()?.evidence).toHaveLength(1);
    await change('# 运费\n\n满 199 元包邮。');
    expect(match()).toMatchObject({ answer: '满 99 元就包邮。', evidence: [] });
    await change(`# 运费\n\n${quote}`);
    expect(match()?.evidence).toHaveLength(1);
  });

  it('are not served without their document', async () => {
    const { knowledge, site, id, match } = await world();
    knowledge.remove(site.id, id);
    expect(match()).toBeUndefined();
  });

  it('give way to an answer by a person', async () => {
    const { db, knowledge, site, match } = await world();
    addFaq(db, site.id, '请问包邮吗', [], '全部包邮。');
    knowledge.bumpVersion(site.id);
    expect(match()).toBe('全部包邮。');
  });
});

describe('two languages', () => {
  const ZH = 'FlowMic 是什么？';
  const EN = 'What is FlowMic?';
  const id = (asked: string, lang?: 'zh' | 'en') => knowledge.matchFaq(site.id, asked, lang)?.id;

  it('answers each question with the entry in its language', () => {
    db.exec('DELETE FROM faqs');
    const zh = addFaq(db, site.id, ZH, [], '一个语音输入工具。');
    const en = addFaq(db, site.id, EN, [], 'A voice typing tool.');
    knowledge.bumpVersion(site.id);
    expect(id(ZH, 'en')).toBe(zh);
    expect(id(EN, 'zh')).toBe(en);
  });

  it('leaves a question to the model when only another language has an entry', () => {
    expect(score(EN, ZH)).toBe(0);
    expect(score('FlowMic Cord 是什么', 'What is FlowMic Cord?')).toBe(0);
  });

  it('takes the language of the visitor for a question that shows none', () => {
    db.exec('DELETE FROM faqs');
    const zh = addFaq(db, site.id, 'FlowMic Cord', [], '一根虚拟的麦克风线。');
    const en = addFaq(db, site.id, 'FlowMic Cord?', [], 'A virtual microphone cable.');
    knowledge.bumpVersion(site.id);
    expect(id('FlowMic Cord?', 'zh')).toBe(zh);
    expect(id('FlowMic Cord?', 'en')).toBe(en);
  });
});
