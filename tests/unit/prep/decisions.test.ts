import { describe, expect, it } from 'vitest';
import { LlmError } from '../../../src/server/llm/http.ts';
import { httpError } from '../core/helpers.ts';
import { prepSetup, questionsIn, type Reply, SHIPPING, script } from './helpers.ts';

const CASH = '可以货到付款吗？';
const learned = (question = CASH, answer = '目前只支持在线付款。') => ({ question, answer, pageUrl: null });

/** One question that waits for the owner, with two versions of an answer. */
async function withConflict(reply: Reply = () => undefined) {
  const quotes = ['签收 7 天内可以退货。', '签收 15 天内可以退货。'];
  const t = prepSetup({
    reply: (asked, prompt, request, signal) => {
      if (asked !== 'answers') {
        return (
          reply(asked, prompt, request, signal) ??
          script([{ ask: '几天内可以退货？', say: '', quote: quotes[0]!, variants: ['退货期限多久'] }])(
            asked,
            prompt,
            request,
            signal,
          )
        );
      }
      return {
        answers: questionsIn(prompt).map((_, i) => ({
          q: i + 1,
          result: 'conflict',
          prepared: '',
          options: quotes.map((text) => ({
            answer: text,
            quotes: [{ source: prompt.indexOf(text) < prompt.indexOf('n="2"') ? 1 : 2, text }],
          })),
          reason: '两处不一样。',
        })),
      };
    },
  });
  await t.add('A', quotes[0]!);
  await t.add('B', quotes[1]!);
  await t.run();
  return { ...t, item: t.items('conflict')[0]! };
}

describe('settle', () => {
  it('publishes the version that the owner picks', async () => {
    const { prep, item, faqs, items } = await withConflict();
    const settled = await prep.settle(item.id, { option: 1 });
    expect(settled).toMatchObject({ status: 'answered', options: [{ answer: item.options[1]!.answer }] });
    expect(faqs()).toEqual([
      expect.objectContaining({
        answer: item.options[1]!.answer,
        origin: 'person',
        evidence: item.options[1]!.evidence,
        variants: ['退货期限多久'],
      }),
    ]);
    expect(items('open')).toEqual([]);
  });

  it('is not changed by later runs, not even by one that reads everything again', async () => {
    const t = await withConflict();
    await t.prep.settle(t.item.id, { answer: '七天' });
    const before = t.faqs();
    t.prep.start(t.sites.list()[0]!, { trigger: 'owner', everything: true });
    await t.settled();
    expect(t.reads()).toBe(4);
    expect(t.faqs()).toEqual(before);
  });

  it('turns a few words into a sentence, but only when it says the same', async () => {
    let sentence = '7 天内可以退货。';
    const t = await withConflict((asked) => (asked === 'phrasing' ? { sentence, phrasings: [] } : undefined));
    expect((await t.prep.settle(t.item.id, { answer: '7天' })).options[0]!.answer).toBe(sentence);
    sentence = '30 天内可以退货。';
    expect((await t.prep.settle(t.item.id, { answer: '7天' })).options[0]!.answer).toBe('7天');
  });

  it.each([
    ['is down', new LlmError('Down', '', { retryable: true, status: 503 })],
    ['talks nonsense', 'Hello!'],
  ])('publishes the words as they are when the model %s', async (_, said) => {
    const t = await withConflict((asked) => {
      if (asked !== 'phrasing') return undefined;
      if (said instanceof Error) throw said;
      return said;
    });
    await t.prep.settle(t.item.id, { answer: '  七天  ' });
    expect(t.faqs()).toEqual([expect.objectContaining({ answer: '七天', variants: [] })]);
  });

  it('works without any model', async () => {
    const t = prepSetup();
    t.control.model = { provider: 'none', model: '' };
    t.prep.learn(t.site.id, learned());
    const [item] = t.items('open');
    await t.prep.settle(item!.id, { option: 0 });
    expect(t.knowledge.matchFaq(t.site.id, CASH)?.answer).toBe('目前只支持在线付款。');
    expect(t.requests).toEqual([]);
  });

  it('changes the entry that the owner has already, and keeps its question', async () => {
    const t = prepSetup();
    t.prep.learn(t.site.id, learned());
    const [item] = t.items('open');
    const id = t.addFaq('能不能货到付款', '不行', ['货到付款']);
    await t.prep.settle(item!.id, { answer: '不行，只支持在线付款。' });
    expect(t.faqs()).toEqual([
      expect.objectContaining({
        id,
        question: '能不能货到付款',
        variants: ['货到付款'],
        answer: '不行，只支持在线付款。',
      }),
    ]);
  });

  it('is not asked for what the owner has answered on another page', () => {
    const t = prepSetup();
    t.prep.learn(t.site.id, learned());
    expect(t.status().needsYou).toBe(1);
    t.addFaq('能不能货到付款', '不行');
    expect(t.items('open')).toEqual([]);
    expect(t.status().needsYou).toBe(0);
  });

  it('closes the gaps that it answers', async () => {
    const t = prepSetup();
    t.addGap('货到付款可以吗');
    t.prep.learn(t.site.id, learned());
    await t.prep.settle(t.items('open')[0]!.id, { option: 0 });
    expect(t.db.prepare('SELECT status FROM gaps').get()).toEqual({ status: 'resolved' });
  });

  it('refuses what makes no sense', async () => {
    const { prep, item } = await withConflict();
    await expect(prep.settle(item.id, {})).rejects.toMatchObject({ status: 400 });
    await expect(prep.settle(item.id, { option: 0, answer: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(prep.settle(item.id, { option: 2 })).rejects.toMatchObject({ status: 400 });
    await expect(prep.settle(item.id, { option: -1 })).rejects.toMatchObject({ status: 400 });
    await expect(prep.settle(item.id, { answer: ' ' })).rejects.toMatchObject({ status: 400 });
    await expect(prep.settle('nope', { option: 0 })).rejects.toMatchObject({ status: 404 });
  });
});

describe('ignoring', () => {
  it('withdraws the answer, and lasts until it is undone', async () => {
    const quote = '签收 7 天内可以无理由退货，退回的运费由买家承担。';
    const fact = { ask: '几天内可以无理由退货？', say: '签收 7 天内可以无理由退货。', quote };
    const t = prepSetup({ reply: script([fact]) });
    await t.add('售后', SHIPPING);
    await t.run();
    const [item] = t.items('answered');
    expect(t.prep.setIgnored(item!.id, true)).toMatchObject({ status: 'ignored', faqId: null });
    expect(t.knowledge.matchFaq(t.site.id, fact.ask)).toBeNull();
    await t.run(undefined, true);
    expect(t.faqs()).toEqual([]);
    expect(t.status().coverage).toEqual({ answered: 0, total: 0 });

    expect(t.prep.setIgnored(item!.id, false).status).toBe('missing');
    await t.run();
    expect(t.faqs()).toHaveLength(1);
    expect(httpError(() => t.prep.setIgnored('nope', true)).status).toBe(404);
  });
});

describe('what staff answered in a conversation', () => {
  it('waits to be confirmed, and is never published by itself', async () => {
    const t = prepSetup();
    t.prep.learn(t.site.id, learned());
    t.prep.learn(t.site.id, learned('货到付款可以吗', '不行，只能在线付款。'));
    expect(t.items('unsure')).toEqual([
      expect.objectContaining({
        question: CASH,
        origin: 'live',
        asked: 2,
        options: [
          { answer: '不行，只能在线付款。', evidence: [] },
          { answer: '目前只支持在线付款。', evidence: [] },
        ],
      }),
    ]);
    await t.add('售后', SHIPPING);
    await t.run();
    expect(t.faqs().every(({ question }) => question !== CASH)).toBe(true);
    // The documents say nothing about it, so the words of staff stay the best offer.
    expect(t.items('unsure')[0]!.options).toHaveLength(2);
  });

  it('leaves out what is settled, too short or a spam address', async () => {
    const t = prepSetup();
    t.addFaq('怎么退款', '联系客服');
    t.prep.learn(t.site.id, learned('？？', '在的'));
    t.prep.learn(t.site.id, learned('看 www.spam.example/a', '好的'));
    t.prep.learn(t.site.id, learned(CASH, '  '));
    t.prep.learn('nope', learned());
    expect(t.items('open')).toEqual([]);
    t.prep.learn(t.site.id, learned('我的电话 13812345678 能收到短信吗'));
    expect(t.items('open').map(({ question }) => question)).toEqual([expect.not.stringContaining('138')]);
  });
});

describe('sources', () => {
  const links = ['help.yunzhou.example', 'docs.yunzhou.example', 'weibo.example'].map((host, i) => ({
    origin: `https://${host}`,
    links: 9 - i,
    examples: [{ url: `https://${host}/start`, text: '帮助中心' }],
  }));

  it('are suggested with a reason, and read or never mentioned again', async () => {
    const t = prepSetup();
    const crawls: unknown[] = [];
    t.knowledge.outsideLinks = () => links;
    t.knowledge.startCrawl = (_site, opts) => {
      crawls.push(opts);
      return { status: 'done' } as never;
    };
    await t.add('售后', SHIPPING);
    const { sources } = await t.run();
    expect(sources.map(({ origin }) => origin)).toEqual(links.slice(0, 2).map(({ origin }) => origin));
    expect(sources[0]).toMatchObject({
      links: 9,
      reason: expect.stringMatching(/./),
      examples: links[0]!.examples,
    });

    const [accepted, dismissed] = links as [(typeof links)[0], (typeof links)[0]];
    t.prep.decideSource(t.site, { origin: dismissed.origin, accept: false });
    const status = t.prep.decideSource(t.site, { origin: accepted.origin, accept: true });
    expect(status.sources).toEqual([]);
    expect(t.site.settings.behavior.sources).toEqual([accepted.origin]);
    expect(crawls).toEqual([{ startUrl: accepted.origin }]);
    const asked = () => t.requests.filter((request) => request.asked === 'origins').length;
    expect(asked()).toBe(1);
    await t.run(undefined, true);
    expect(asked()).toBe(1);
    expect(t.status().sources).toEqual([]);
    for (const origin of [dismissed.origin, 'https://evil.example']) {
      expect(httpError(() => t.prep.decideSource(t.site, { origin, accept: true })).status).toBe(404);
    }
  });
});

describe('status', () => {
  it('says why it cannot start', async () => {
    const t = prepSetup();
    t.control.model = { provider: 'none', model: '' };
    expect(t.status()).toMatchObject({ blocked: 'no_model', run: null, coverage: { answered: 0, total: 0 } });
    expect(httpError(() => t.prep.start(t.site, { trigger: 'owner' })).status).toBe(409);
    // Only services on the owner's own machine work without a key.
    t.control.model = { provider: 'anthropic', model: 'big', hasApiKey: false };
    expect(t.status().blocked).toBe('no_model');
    t.control.model = { provider: 'openai', model: 'big' };
    expect(t.status()).toMatchObject({ blocked: null, model: 'big' });
    t.sites.update(t.site.id, { settings: { limits: { dailyPrepTokens: 1000 } } });
    expect(t.status().blocked).toBe('no_tokens');
    expect(httpError(() => t.prep.start(t.site, { trigger: 'owner' })).status).toBe(409);
  });
});

it('does not publish an option whose code was lost', async () => {
  const t = prepSetup();
  t.prep.learn(t.site.id, learned('网站上怎么安装？', '把这段代码放进页面：``。'));
  const [item] = t.items('open');
  await expect(t.prep.settle(item!.id, { option: 0 })).rejects.toMatchObject({ status: 400 });
  expect(t.faqs()).toEqual([]);
});
