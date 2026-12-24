import { beforeEach, describe, expect, it } from 'vitest';
import { createWorld, hit, ORIGIN } from './fakes.ts';

let world: ReturnType<typeof createWorld>;
beforeEach(() => {
  world = createWorld();
  world.llm.ready = false;
});

const PRICING = `订阅可以随时暂停。

## 生豆订阅

每期寄 2 款当季生豆，各 250 g，附产地卡。每月 10 日发货，订阅包邮。

| 方案 | 价格 | 适合 |
| --- | --- | --- |
| 月订 | ¥79 / 月 | 先试试看 |
| 年订 | ¥828 / 年 | 每周都烘 |

## 暂停、取消与退款

提前取消时：

- 每月 5 日前操作，当月起生效。
- 季订、年订提前取消，按未发出的期数比例退款。[3]

## 门店

我们没有线下门店。`;

const pricing = () => hit({ docId: 'p', title: '价格与订阅', url: `${ORIGIN}/pricing`, text: PRICING });

describe('answers without a model', () => {
  it('quotes the sentence that answers, not the whole passage', async () => {
    world.knowledge.hits = [pricing()];
    const { message } = await world.answer('有线下门店吗？');
    expect(message.text).toBe('我们没有线下门店。 [1]');
    expect(message.sources![0]).toMatchObject({
      n: 1,
      url: `${ORIGIN}/pricing`,
      snippet: '我们没有线下门店。',
    });
  });

  it('keeps lists and tables whole and names them', async () => {
    world.knowledge.hits = [pricing()];
    const refund = await world.answer('订阅取消怎么退款？');
    expect(refund.message.text).toBe(
      '**暂停、取消与退款** [1]\n\n提前取消时：\n- 每月 5 日前操作，当月起生效。\n- 季订、年订提前取消，按未发出的期数比例退款。',
    );
    const single = await world.answer('季订按期数比例算吗？');
    expect(single.message.text).toBe('季订、年订提前取消，按未发出的期数比例退款。 [1]');
    const price = await world.answer('年订多少钱');
    expect(price.message.text).toContain(
      '**生豆订阅** [1]\n\n| 方案 | 价格 | 适合 |\n| --- | --- | --- |\n| 月订 |',
    );
    expect(price.message.text).not.toContain('门店');
  });

  it('stops when the question is answered', async () => {
    const steps = ['预热 5 分钟', '投豆 200 克', '听一爆', '出豆', '冷却', '装罐'].map(
      (s, i) => `${i + 1}. ${s}`,
    );
    world.knowledge.hits = [
      hit({ docId: 'a', title: '上手指南', heading: '时间', text: '烘 200 克大约要 9 到 11 分钟。' }),
      hit({ docId: 'b', title: '上手指南', heading: '第一锅', text: `按这个顺序烘：\n${steps.join('\n')}` }),
      hit({ docId: 'c', title: '上手指南', text: '烘 200 克大约需要十分钟左右。' }),
    ];
    const { message } = await world.answer('烘 200 克要几分钟？');
    expect(message.text).toBe('烘 200 克大约要 9 到 11 分钟。 [1]');
    expect(message.sources).toHaveLength(1);
  });

  it('adds a second passage for the open half of the question and numbers by appearance', async () => {
    world.knowledge.hits = [
      hit({ docId: 'x', title: '关于我们', text: '团队一共十二个人。' }),
      hit({ docId: 'a', title: '运费', text: '满 199 元免运费。' }),
      hit({ docId: 'b', title: '售后', text: '整机保修两年。' }),
    ];
    const { message, events } = await world.answer('运费多少，保修多久？');
    expect(message.text.split('\n\n').map((part) => part.slice(-3))).toEqual(['[1]', '[2]']);
    expect(message.sources!.map((s) => s.n)).toEqual([1, 2]);
    for (const source of message.sources!) {
      expect(message.text).toContain(`${source.snippet} [${source.n}]`);
    }
    expect(events.find((e) => e.type === 'sources')).toMatchObject({ sources: message.sources });
  });

  it('turns the table lines of the crawler into Markdown', async () => {
    const text = '规格\n\nG1 小炉 | G2 滚筒\n工作噪音 | 约 68 dB | 约 58 dB\n整机重量 | 3.2 kg | 7.5 kg';
    world.knowledge.hits = [hit({ docId: 'a', title: '机器', heading: '机器 › 规格', text })];
    const { message } = await world.answer('工作噪音多大？');
    expect(message.text).toBe(
      '**规格** [1]\n\n|  | G1 小炉 | G2 滚筒 |\n| --- | --- | --- |\n| 工作噪音 | 约 68 dB | 约 58 dB |\n| 整机重量 | 3.2 kg | 7.5 kg |',
    );
    expect(message.sources![0]!.snippet).toBe('工作噪音 | 约 68 dB | 约 58 dB');
  });

  it('shortens long paragraphs and tables around what was asked', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| 城市${i} | 配送费用 ${i} 元，按重量另计 |`).join(
      '\n',
    );
    world.knowledge.hits = [
      hit({ docId: 'a', title: '配送', text: `| 城市 | 运费 |\n| --- | --- |\n${rows}\n| 拉萨 | 25 元 |` }),
    ];
    const table = (await world.answer('拉萨运费')).message.text;
    expect(table).toContain('| 拉萨 | 25 元 |');
    expect(table).toContain('| --- |');
    expect(table.split('\n').length).toBeLessThan(15);

    world.knowledge.hits = [
      hit({ text: `${'公司成立很久了。'.repeat(60)}保修期为 24 个月。${'欢迎光临。'.repeat(60)}` }),
    ];
    const text = (await world.answer('保修期')).message.text;
    expect(text).toContain('保修期为 24 个月。');
    expect(text.length).toBeLessThan(260);
  });

  it('summarises the current page', async () => {
    const page = { url: `${ORIGIN}/pricing`, title: '价格与订阅' };
    world.knowledge.pages = [
      { ...page, docId: 'p', headings: [], suggestions: ['年订多少钱？'], content: PRICING },
    ];
    const { message } = await world.answer('这一页主要讲了什么？', { page });
    expect(message.text).toBe(
      '订阅可以随时暂停。 [1]\n\n**本页内容**\n\n- 生豆订阅\n- 暂停、取消与退款\n- 门店'.replace(
        '订阅可以随时暂停。',
        '每期寄 2 款当季生豆，各 250 g，附产地卡。每月 10 日发货，订阅包邮。',
      ),
    );
    expect(message.followups).toContain('年订多少钱？');
  });

  it('says so when only a common word matches', async () => {
    world.knowledge.hits = [pricing()];
    const { message } = await world.answer('订阅能送到火星基地并由宇航员签收吗');
    expect(message).toMatchObject({ mode: 'none', answered: false, sources: [] });
  });
});
