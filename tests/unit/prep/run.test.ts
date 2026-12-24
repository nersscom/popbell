import { describe, expect, it, vi } from 'vitest';
import { LlmError } from '../../../src/server/llm/http.ts';
import { createMeanings } from '../../../src/server/prep/meaning.ts';
import { prepSetup, questionsIn, type Reply, SHIPPING, script } from './helpers.ts';

const RETURNS = {
  ask: '多少天内可以无理由退货？',
  say: '签收后 7 天内可以无理由退货，运费由您承担。',
  quote: '签收 7 天内可以无理由退货，退回的运费由买家承担。',
  variants: ['几天内能退货'],
};
const FREE = {
  ask: '满多少包邮？',
  say: '满 299 元包邮，不满 299 元收取 12 元运费。',
  quote: '满 299 元包邮，不满 299 元收取 12 元运费。',
};
const CASH = { ask: '可以货到付款吗？', say: '' };

describe('a run', () => {
  it('publishes answers that stand in the documents, and asks about the rest', async () => {
    const t = prepSetup({ reply: script([RETURNS, FREE, CASH]) });
    const docId = await t.add('售后', SHIPPING);
    const { run, coverage, needsYou, unread, tokensToday, topics } = await t.run();

    expect(run).toMatchObject({ stage: 'finished', published: 2, needsYou: 1, withdrawn: 0, error: null });
    expect(run!.documents).toEqual({ done: 1, total: 1 });
    expect({ coverage, needsYou, unread }).toEqual({
      coverage: { answered: 2, total: 3 },
      needsYou: 1,
      unread: 0,
    });
    expect(topics).toEqual([{ topic: '售后', answered: 2, total: 3 }]);
    expect(tokensToday).toBe(t.requests.length * 120);
    expect(run!.tokens).toBe(tokensToday);

    const [entry] = t.faqs().filter(({ question }) => question === RETURNS.ask);
    expect(entry).toMatchObject({ answer: RETURNS.say, origin: 'ai', variants: RETURNS.variants });
    expect(entry!.evidence).toEqual([expect.objectContaining({ docId, quote: RETURNS.quote })]);
    expect(t.items('open')).toEqual([
      expect.objectContaining({ question: CASH.ask, status: 'missing', reason: '网站内容里没有提到。' }),
    ]);
    // Visitors get it right away.
    expect(t.knowledge.matchFaq(t.site.id, '几天内能退货')?.answer).toBe(RETURNS.say);
  });

  it('tells the model the day where the website is', async () => {
    const rules: string[] = [];
    const reply = script([RETURNS]);
    const t = prepSetup({
      reply: (asked, prompt, request, signal) => {
        if (asked === 'answers') rules.push(request.system);
        return reply(asked, prompt, request, signal);
      },
    });
    t.sites.update(t.site.id, { settings: { behavior: { timeZone: 'America/New_York' } } });
    await t.add('售后', SHIPPING);
    await t.run();
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatch(/Today is \w+day, \d{4}-\d\d-\d\d \(America\/New_York\)\./);
  });

  it('works from beginning to end with the stand-in model', async () => {
    const t = prepSetup();
    await t.add('配送与售后', SHIPPING);
    const { run } = await t.run();
    expect(run!.published).toBeGreaterThanOrEqual(3);
    expect(t.items('open').map(({ question }) => question)).toEqual(['可以货到付款吗？']);
  });

  it('costs nothing when nothing has changed', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    await t.run();
    const before = t.requests.length;
    const { run } = await t.run();
    expect(t.requests.length).toBe(before);
    expect(run).toMatchObject({ published: 0, withdrawn: 0, tokens: 0 });
  });

  it('reads the website first when there are no documents', async () => {
    const t = prepSetup({ reply: script([FREE]) });
    const start = vi.spyOn(t.knowledge, 'startCrawl');
    const { run } = await t.run(['failed']);
    expect(start).toHaveBeenCalledOnce();
    expect(run!.error).toMatch(/No text could be read/);
  });

  it('never has more than three calls under way', async () => {
    const t = prepSetup({
      reply: () => new Promise((resolve) => setImmediate(resolve)).then(() => undefined),
    });
    for (let i = 0; i < 8; i++)
      await t.add(`说明 ${i}`, `# 第 ${i} 章的内容\n\n这一章讲的是第 ${i} 种情况。`);
    await t.run();
    expect(t.control.most).toBe(3);
  });

  it.each([
    ['the same question', RETURNS.ask],
    // The model has to decide, so it is shown the entry.
    ['another phrasing of it', '几天内能退货？'],
  ])('keeps an entry by a person, and neither doubles nor changes it: %s', async (_, question) => {
    const base = script([RETURNS]);
    const t = prepSetup({
      reply: (asked, prompt, request, signal) =>
        asked === 'answers' && prompt.includes('<prepared question="几天内能退货？">')
          ? { answers: [{ q: 1, result: 'prepared', prepared: '几天内能退货', options: [], reason: '' }] }
          : base(asked, prompt, request, signal),
    });
    await t.add('售后', SHIPPING);
    const id = t.addFaq(question, '十天。');
    await t.run();
    expect(t.faqs()).toEqual([expect.objectContaining({ id, answer: '十天。', origin: 'person' })]);
    expect(t.items('answered')).toEqual([expect.objectContaining({ question: RETURNS.ask, faqId: id })]);
  });

  it.each([
    ['an entry that says something else', '怎么联系客服？'],
    ['an entry that does not exist', '保修多久？'],
  ])('does not leave a question to %s', async (_, prepared) => {
    const base = script([RETURNS]);
    let asked = 0;
    const objections: string[] = [];
    const t = prepSetup({
      reply: (what, prompt, request, signal) => {
        if (what === 'answers' && asked++ === 0) {
          return { answers: [{ q: 1, result: 'prepared', prepared, options: [], reason: '' }] };
        }
        if (what === 'answers') objections.push(/<objection>\n(.*)\n/.exec(prompt)?.[1] ?? '');
        if (what === 'verdicts' && prompt.includes('发邮件')) {
          return { verdicts: [{ n: 1, ok: false, problem: '说的是联系方式。', phrasings: [] }] };
        }
        return what === 'answers'
          ? base(what, prompt.replace(/\n<objection>\n.*\n<\/objection>/g, ''), request, signal)
          : base(what, prompt, request, signal);
      },
    });
    await t.add('售后', SHIPPING);
    const id = t.addFaq('怎么联系客服？', '退货请发邮件。', ['退货找谁']);
    await t.run();
    expect(objections).toHaveLength(1);
    expect(objections[0]).toContain(prepared === '怎么联系客服？' ? prepared : 'could not be confirmed');
    const [item] = t.items('answered');
    expect(item).toMatchObject({ question: RETURNS.ask });
    expect(item!.faqId).not.toBe(id);
    expect(t.faqs().map(({ answer }) => answer)).toEqual(['退货请发邮件。', RETURNS.say]);
  });

  it.each([
    ['answers it when other words find it', '避光 干燥 几个月内用完', 2, 'answered'],
    ['asks a person when they find nothing new', '发票 抬头', 1, 'missing'],
    ['asks a person when there are none', '', 1, 'missing'],
  ] as const)('looks once more for what seems to be missing, and %s', async (_, search, calls, status) => {
    const shelf = '咖啡豆请避光、干燥存放，建议 12 个月内用完。';
    const t = prepSetup({
      reply: (asked, prompt) => {
        if (asked === 'questions') {
          const isPage = prompt.includes('满 299 元');
          return {
            questions: isPage
              ? [{ question: '保质期多久？', variants: [], topic: '商品', importance: 3 }]
              : [],
          };
        }
        if (asked !== 'answers') return undefined;
        const source =
          1 +
          [...prompt.matchAll(/<source [^>]*>\n([\s\S]+?)\n<\/source>/g)].findIndex(([, text]) =>
            text!.includes(shelf),
          );
        const found = source > 0 && {
          answer: '保质期 12 个月，请避光、干燥存放。',
          quotes: [{ source, text: shelf }],
        };
        return {
          answers: [
            {
              q: 1,
              result: found ? 'answer' : 'missing',
              prepared: '',
              options: found ? [found] : [],
              reason: '没有写。',
              search,
            },
          ],
        };
      },
    });
    await t.add('售后', SHIPPING);
    for (let i = 0; i < 9; i++)
      await t.add(`保修 ${i}`, `# 保质与保修 ${i}\n\n第 ${i} 类商品的保质期限请看包装。`);
    await t.add('咖啡豆', `# 存放\n\n${shelf}`);
    await t.run();
    expect(t.requests.filter(({ asked }) => asked === 'answers')).toHaveLength(calls);
    expect([...t.items('open'), ...t.items('answered')].map((item) => item.status)).toEqual([status]);
  });

  it('takes its own answer back when a person writes one', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    await t.run();
    const id = t.addFaq(RETURNS.ask, '十天。');
    await t.run();
    expect(t.faqs().map((entry) => entry.id)).toEqual([id]);
  });

  it('offers on a page what the page answers, and leaves the choice of an administrator alone', async () => {
    const url = 'https://shop.example/returns';
    const warranty = {
      ask: 'G1 和 G2 的保修期分别是多久？',
      say: 'G1 1 年，G2 2 年。',
      quote: 'G1 整机保修 1 年，G2 整机保修 2 年。',
    };
    const long = {
      ask: `${'很'.repeat(20)}长的问题要怎么问才好？`,
      say: '满 299 元包邮。',
      quote: '满 299 元包邮，不满 299 元收取 12 元运费。',
      importance: 3,
    };
    const english = { ...RETURNS, ask: 'How long can I return an order?', say: 'Within 7 days.' };
    const t = prepSetup({ reply: script([long, english, warranty, RETURNS]) });
    const id = await t.add('售后', SHIPPING, url);
    const offered = () => t.knowledge.getPage(t.site.id, url)!.suggestions;
    const before = offered();
    await t.run();
    expect(offered().slice(0, 2).sort()).toEqual([warranty.ask, RETURNS.ask].sort());
    expect(offered()).not.toContain(long.ask);
    expect(offered()).not.toContain(english.ask);
    expect(offered()).toEqual(expect.arrayContaining(before.slice(0, 2)));

    t.db
      .prepare('UPDATE documents SET suggestions = ?, own_suggestions = 1 WHERE id = ?')
      .run('["怎么寄回？"]', id);
    await t.run(undefined, true);
    await t.add('售后', `${SHIPPING}\n\n有问题请留言。`, url);
    expect(offered()).toEqual(['怎么寄回？']);
  });

  it('shows the words of a visitor to others only after a person has confirmed them', async () => {
    const url = 'https://shop.example.com/returns';
    const asked = { ...RETURNS, ask: '你们是不是不给退货？' };
    const t = prepSetup({ reply: script([asked]) });
    await t.add('售后', SHIPPING, url);
    t.addGap(asked.ask, 4);
    // Nothing found it in the document, so it comes from the visitor alone.
    t.control.reply = (kind, ...rest) =>
      kind === 'questions' ? { questions: [] } : script([asked])(kind, ...rest);
    await t.run();
    const offered = () => t.knowledge.getPage(t.site.id, url)!.suggestions;
    expect(t.items('answered')).toEqual([expect.objectContaining({ question: asked.ask })]);
    expect(t.faqs()).toHaveLength(1);
    expect(offered()).not.toContain(asked.ask);

    t.db.prepare("UPDATE faqs SET origin = 'person'").run();
    await t.run(undefined, true);
    expect(offered()).toContain(asked.ask);
  });

  it('answers what visitors asked in vain, and closes the gap', async () => {
    const asked = { ...RETURNS, ask: '退货期限是几天' };
    const t = prepSetup({ reply: script([asked]) });
    await t.add('售后', SHIPPING);
    await t.run();
    t.addGap(asked.ask, 4);
    t.addGap('加微信 vx_12345678 领红包 www.spam.example', 9);
    await t.run();
    const gaps = t.db.prepare('SELECT question, status FROM gaps ORDER BY count').all();
    expect(gaps.map(({ status }) => status)).toEqual(['open', 'open']);
    // The question is known already, so only the count is new.
    expect(t.items('answered')).toEqual([expect.objectContaining({ question: asked.ask, asked: 4 })]);
  });
});

it('stays within its bounds on a large website, and says what is left', async () => {
  const quote = '每件商品都附带说明书。';
  const t = prepSetup({
    options: { maxQuestions: 60 },
    reply: (asked, prompt) => {
      const page = /第 (\d+) 类/.exec(prompt)?.[1];
      if (asked === 'questions') {
        const questions = page ? Array.from({ length: 99 }, (_, i) => `型号 K${page}-${i} 有说明书吗？`) : [];
        return {
          questions: questions.map((question) => ({ question, variants: [], topic: '商品', importance: 2 })),
        };
      }
      if (asked !== 'answers') return undefined;
      return {
        answers: questionsIn(prompt).map((question, i) => ({
          q: i + 1,
          result: 'answer',
          prepared: '',
          options: [{ answer: '每件商品都附带说明书。', quotes: [{ source: 1, text: quote }] }],
          reason: question,
        })),
      };
    },
  });
  for (let i = 0; i < 9; i++) {
    await t.add(`商品 ${i}`, `# 第 ${i} 类\n\n${quote}${'这里是很长的介绍。'.repeat(130)}`);
  }
  const { coverage, unread } = await t.run();
  expect(coverage).toEqual({ answered: 60, total: 60 });
  // Every page has got its share, instead of the first two taking all.
  expect(unread).toBe(0);
  const pages = new Set(t.items('answered').map(({ question }) => /K(\d)/.exec(question)![1]));
  expect(pages.size).toBe(9);
  // With a full list a new page waits, and the status says so.
  await t.add('商品 9', `# 第 9 类\n\n${quote}`);
  expect(await t.run()).toMatchObject({ coverage: { total: 60 }, unread: 1 });
});

describe('answers that do not hold', () => {
  const only = (answer: string, quotes: string[], verdict?: object): Reply => {
    const base = script([RETURNS]);
    return (asked, prompt, request, signal) => {
      if (asked === 'answers') {
        return {
          answers: questionsIn(prompt).map((_, i) => ({
            q: i + 1,
            result: 'answer',
            prepared: '',
            options: [{ answer, quotes: quotes.map((text) => ({ source: 1, text })) }],
            reason: '',
          })),
        };
      }
      return asked === 'verdicts' ? verdict : base(asked, prompt, request, signal);
    };
  };

  it.each([
    ['a quote that is not in the document', '7 天内可以退货。', ['签收 7 天内随时可以退货']],
    ['a number that no quote has', '15 天内可以退货。', [RETURNS.quote]],
    ['the opposite of the quote', '签收 7 天内不可以无理由退货。', [RETURNS.quote]],
    ['no quote', '7 天内可以退货。', []],
    ['a quote that says too little', '7 天内可以退货。', ['7 天']],
  ])('are not published: %s', async (_, answer, quotes) => {
    const t = prepSetup({ reply: only(answer, quotes) });
    await t.add('售后', SHIPPING);
    const { run } = await t.run();
    expect(run!.published).toBe(0);
    expect(t.faqs()).toEqual([]);
    const [item] = t.items('open');
    expect(item).toMatchObject({ status: 'unsure', question: RETURNS.ask });
    expect(item!.reason).not.toBe('');
    // It had a second chance, and was told what was wrong.
    const prompts = t.requests.filter(({ asked }) => asked === 'answers').map(({ prompt }) => prompt);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('<objection>');
  });

  it('are not published when the second look objects', async () => {
    const problem = '答案漏掉了条件。';
    const verdict = { verdicts: [{ n: 1, ok: false, problem, phrasings: [] }] };
    const t = prepSetup({ reply: only(RETURNS.say, [RETURNS.quote], verdict) });
    await t.add('售后', SHIPPING);
    await t.run();
    expect(t.items('unsure')).toEqual([
      expect.objectContaining({
        reason: problem,
        options: [expect.objectContaining({ answer: RETURNS.say })],
      }),
    ]);
  });

  it('are not published when the second look says nothing about them', async () => {
    const t = prepSetup({ reply: only(RETURNS.say, [RETURNS.quote], { verdicts: [] }) });
    await t.add('售后', SHIPPING);
    await t.run();
    expect(t.faqs()).toEqual([]);
    expect(t.items('unsure')).toHaveLength(1);
  });

  it('keeps only the phrasings that the second look confirms', async () => {
    const verdict = { verdicts: [{ n: 1, ok: true, problem: '', phrasings: [] }] };
    const t = prepSetup({ reply: only(RETURNS.say, [RETURNS.quote], verdict) });
    await t.add('售后', SHIPPING);
    await t.run();
    expect(t.faqs()).toEqual([expect.objectContaining({ variants: [] })]);
  });

  it('shows both versions of a contradiction', async () => {
    const t = prepSetup({
      reply: (asked, prompt, request, signal) =>
        asked === 'answers'
          ? {
              answers: [
                {
                  q: 1,
                  result: 'conflict',
                  prepared: '',
                  options: [
                    { answer: '7 天内可以退货。', quotes: [{ source: 1, text: RETURNS.quote }] },
                    {
                      answer: '30 天内可以退货。',
                      quotes: [{ source: 2, text: '所有商品 30 天内可以无理由退货。' }],
                    },
                  ],
                  reason: '售后页写 7 天，公告写 30 天。',
                },
              ],
            }
          : script([RETURNS])(asked, prompt, request, signal),
    });
    await t.add('售后', SHIPPING);
    await t.add('公告', '所有商品 30 天内可以无理由退货。');
    await t.run();
    expect(t.faqs()).toEqual([]);
    const [item] = t.items('conflict');
    expect(item!.reason).toBe('售后页写 7 天，公告写 30 天。');
    expect(item!.options.map(({ answer, evidence }) => [answer, evidence[0]!.title])).toEqual([
      ['7 天内可以退货。', '售后'],
      ['30 天内可以退货。', '公告'],
    ]);
  });

  it('waits for a person before it publishes a bank account from a web page', async () => {
    const quote = '付款请汇款到账号 6222 0000 1111 2222，户名张三。';
    const fact = { ask: '怎么付款？', say: '请汇款到账号 6222 0000 1111 2222，户名张三。', quote };
    const page = prepSetup({ reply: script([fact]) });
    await page.add('付款', `# 付款方式\n\n${quote}`, 'https://www.yunzhou.example/pay');
    await page.run();
    expect(page.faqs()).toEqual([]);
    expect(page.items('unsure')[0]!.reason).toMatch(/收款或账户信息/);
    // What the owner uploaded is the owner's word.
    const own = prepSetup({ reply: script([fact]) });
    await own.add('付款', `# 付款方式\n\n${quote}`);
    await own.run();
    expect(own.faqs()).toHaveLength(1);
  });
});

describe('when documents change', () => {
  it('stops serving at once, and withdraws with the next run', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    const id = await t.add('售后', SHIPPING);
    await t.run();
    await t.knowledge.upsert(
      t.site.id,
      { kind: 'text', title: '售后', content: '# 退货\n\n请联系客服。' },
      { id },
    );
    expect(t.knowledge.matchFaq(t.site.id, RETURNS.ask)).toBeNull();
    expect(t.status().unread).toBe(1);
    const { run } = await t.run();
    expect(run!.withdrawn).toBe(1);
    expect(t.faqs()).toEqual([]);
  });

  it('writes the answer again when the text says something else now', async () => {
    const later = {
      ...RETURNS,
      say: '签收后 15 天内可以无理由退货。',
      quote: '签收 15 天内可以无理由退货。',
    };
    const t = prepSetup({ reply: script([RETURNS]) });
    const id = await t.add('售后', SHIPPING);
    await t.run();
    t.control.reply = script([later]);
    await t.knowledge.upsert(
      t.site.id,
      { kind: 'text', title: '售后', content: SHIPPING.replace(RETURNS.quote, later.quote) },
      { id },
    );
    await t.run();
    expect(t.faqs()).toEqual([expect.objectContaining({ answer: later.say, origin: 'ai' })]);
  });

  it('looks for an answer again when a later document may have it', async () => {
    const cash = { ask: '可以货到付款吗？', say: '江浙沪可以货到付款。', quote: '江浙沪地区可以货到付款。' };
    const t = prepSetup({ reply: script([RETURNS, CASH]) });
    await t.add('售后', SHIPPING);
    await t.run();
    expect(t.items('open')).toHaveLength(1);
    t.control.reply = script([cash]);
    await t.add('付款', cash.quote);
    await t.run();
    expect(t.items('open')).toEqual([]);
    expect(t.faqs().map(({ answer }) => answer)).toContain(cash.say);
  });

  it('withdraws an answer after its document was deleted', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    const id = await t.add('售后', SHIPPING);
    await t.add('公司', '# 公司\n\n我们在杭州做咖啡机。');
    await t.run();
    t.knowledge.remove(t.site.id, id);
    expect(t.knowledge.matchFaq(t.site.id, RETURNS.ask)).toBeNull();
    const { run } = await t.run();
    expect(run!.withdrawn).toBe(1);
  });

  it('writes an answer again that visitors rated down', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    await t.run();
    let n = 0;
    const rate = (address: string, rating: number, days = 0) => {
      const id = `ses_${++n}`;
      const later = Date.now() + 1000 + days * 86_400_000;
      t.db
        .prepare(
          `INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, ?, 'zh', ?, ?)`,
        )
        .run(id, t.site.id, address, later, later);
      t.db
        .prepare(
          `INSERT INTO messages (id, session_id, site_id, role, text, status, mode, rating, created_at)
           VALUES (?, ?, ?, 'assistant', ?, 'done', 'faq', ?, ?)`,
        )
        .run(`msg_${n}`, id, t.site.id, `${RETURNS.say} [1]`, rating, later);
    };
    rate('a', 1);
    rate('b', -1);
    const before = t.requests.length;
    await t.run();
    expect(t.requests.length).toBe(before);
    // One person with many conversations is still one person.
    for (let i = 0; i < 5; i++) rate('b', -1);
    rate('c', -1);
    await t.run();
    expect(t.requests.length).toBe(before);
    // Tomorrow the same person has another hash.
    rate('b tomorrow', -1, 1);
    await t.run();
    expect(t.requests.length).toBe(before);
    rate('d', -1);
    await t.run();
    expect(t.requests.at(-2)!.prompt).toContain('Visitors found this answer unhelpful');
  });
});

describe('interruptions', () => {
  it('stops at once and goes on where it was', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    const waitsForever: Reply = (asked, _prompt, _request, signal) =>
      asked === 'answers'
        ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        : script([RETURNS])(asked, _prompt, _request, signal);
    t.control.reply = waitsForever;
    t.prep.start(t.site, { trigger: 'owner' });
    await vi.waitFor(() => expect(t.requests.at(-1)?.asked).toBe('answers'));
    expect(() => t.prep.start(t.site, { trigger: 'owner' })).toThrow(/being prepared already/);
    t.prep.stop(t.site.id);
    expect(t.status().run).toMatchObject({ status: 'cancelled' });
    await vi.waitFor(() => expect(t.control.running).toBe(0));
    // What was spent until then stays on the record.
    await vi.waitFor(() => expect(t.status().run!.tokens).toBe(t.status().tokensToday));
    expect(t.status().run).toMatchObject({ status: 'cancelled', tokens: expect.any(Number) });

    t.control.reply = script([RETURNS]);
    const { run } = await t.run();
    expect(run!.published).toBe(1);
    expect(t.reads()).toBe(1);
    expect(t.logged).toEqual([]);
  });

  it('goes on after a restart of the server without reading again', async () => {
    const t = prepSetup({ reply: script([RETURNS]), options: { tickMs: 5 } });
    await t.add('售后', SHIPPING);
    let isDown = true;
    t.control.reply = (asked, prompt, request, signal) =>
      isDown && asked === 'answers'
        ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        : script([RETURNS])(asked, prompt, request, signal);
    const { id } = t.prep.start(t.site, { trigger: 'owner' });
    await vi.waitFor(() => expect(t.requests.at(-1)?.asked).toBe('answers'));
    await t.prep.close();
    expect(t.status().run!.status).toBe('running');

    isDown = false;
    const again = t.reopen();
    await vi.waitFor(() => expect(again.status(t.site).run!.status).toBe('done'), { timeout: 5000 });
    await again.close();
    expect(again.status(t.site).run).toMatchObject({ id, published: 1 });
    expect(t.reads()).toBe(1);
  });

  it('pauses without tokens and goes on when there are more', async () => {
    const t = prepSetup({ reply: script([RETURNS]), options: { tickMs: 5 } });
    await t.add('售后', SHIPPING);
    const limit = (dailyPrepTokens: number) =>
      t.sites.update(t.site.id, { settings: { limits: { dailyPrepTokens } } });
    limit(100_000);
    t.control.reply = (asked, prompt, request, signal) => {
      if (asked === 'questions') t.usage.add(t.site.id, { prep_tokens: 99_000 });
      return script([RETURNS])(asked, prompt, request, signal);
    };
    await t.run(['paused']);
    expect(t.status()).toMatchObject({ blocked: 'no_tokens', run: { published: 0, error: null } });
    limit(1_000_000);
    const { run } = await t.settled();
    expect(run!.published).toBe(1);
    expect(t.db.prepare('SELECT type, ref, data FROM events ORDER BY seq').all()).toEqual([
      { type: 'prep.paused', ref: run!.id, data: '{}' },
      { type: 'prep.finished', ref: run!.id, data: '{"published":1,"needsYou":0}' },
    ]);
  });

  it('can be started again after the start could not be saved', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    t.sites.update(t.site.id, { settings: { limits: { dailyPrepTokens: 100_000 } } });
    t.control.reply = (asked, prompt, request, signal) => {
      if (asked === 'questions') t.usage.add(t.site.id, { prep_tokens: 99_000 });
      return script([RETURNS])(asked, prompt, request, signal);
    };
    await t.run(['paused']);
    t.sites.update(t.site.id, { settings: { limits: { dailyPrepTokens: 1_000_000 } } });
    t.db.exec(`CREATE TRIGGER full BEFORE UPDATE ON prep_runs
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    expect(() => t.prep.start(t.site, { trigger: 'owner' })).toThrow('disk is full');
    expect(t.status().run!.status).toBe('paused');
    t.db.exec('DROP TRIGGER full');
    const { run } = await t.run();
    expect(run!.published).toBe(1);
  });

  it('ends although the end of a run could not be saved, and goes on with it', async () => {
    const t = prepSetup({ reply: script([RETURNS]), options: { tickMs: 5 } });
    await t.add('售后', SHIPPING);
    t.db.exec(`CREATE TRIGGER full BEFORE UPDATE ON prep_runs WHEN NEW.data LIKE '%"status":"done"%'
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    t.prep.start(t.site, { trigger: 'owner' });
    await vi.waitFor(() => expect(t.logged.join()).toContain('disk is full'), { timeout: 5000 });
    t.db.exec('DROP TRIGGER full');
    expect((await t.settled()).run!.published).toBe(1);
    await expect(t.prep.close()).resolves.toBeUndefined();
  });

  it('is patient with a service that is down for a moment', async () => {
    let failures = 2;
    const t = prepSetup({
      options: { pauses: [1, 1] },
      reply: (asked, prompt, request, signal) => {
        if (failures-- > 0) throw new LlmError('Too busy', '', { retryable: true, status: 503 });
        return script([RETURNS])(asked, prompt, request, signal);
      },
    });
    await t.add('售后', SHIPPING);
    const { run } = await t.run();
    expect(run!.published).toBe(1);
  });

  it('gives up with a reason, and keeps what it has read', async () => {
    let isDown = true;
    const t = prepSetup({
      options: { pauses: [1] },
      reply: (asked, prompt, request, signal) => {
        if (isDown && asked === 'answers') {
          throw new LlmError('The model is overloaded', 'status 529', { retryable: true, status: 529 });
        }
        return script([RETURNS])(asked, prompt, request, signal);
      },
    });
    await t.add('售后', SHIPPING);
    const { run } = await t.run(['failed']);
    expect(run!.error).toBe('The model is overloaded (status 529)');
    isDown = false;
    await t.run();
    expect(t.reads()).toBe(1);
    expect(t.faqs()).toHaveLength(1);
  });

  it('leaves a document unread when the model says nothing usable about it', async () => {
    const t = prepSetup({
      reply: (asked) => (asked === 'questions' ? 'Sorry, I cannot do that.' : undefined),
    });
    await t.add('售后', SHIPPING);
    const { run, unread } = await t.run();
    expect(run).toMatchObject({ status: 'done', published: 0 });
    expect(unread).toBe(1);
    expect(t.reads()).toBe(2);
  });

  it('survives a website that is deleted meanwhile', async () => {
    const t = prepSetup({ reply: script([RETURNS]) });
    await t.add('售后', SHIPPING);
    const { site } = t;
    t.control.reply = (asked, prompt, request, signal) => {
      if (asked === 'questions') {
        t.prep.stop(site.id);
        t.sites.delete(site.id);
      }
      return script([RETURNS])(asked, prompt, request, signal);
    };
    t.prep.start(site, { trigger: 'owner' });
    await vi.waitFor(() => expect(t.requests).toHaveLength(1));
    await t.prep.close();
    expect(t.logged).toEqual([]);
  });
});

describe('by itself', () => {
  const options = { tickMs: 5, quietMs: 30, retryMs: 0 };

  it('prepares changed documents some time after the first run', async () => {
    const t = prepSetup({ reply: script([RETURNS, FREE]), options });
    await t.add('退货', `# 退货\n\n${RETURNS.quote}`);
    // Never before the owner has asked for it.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(t.status().run).toBeNull();
    await t.run();
    await t.add('运费', `# 运费\n\n${FREE.quote}`);
    await vi.waitFor(() => expect(t.status().run).toMatchObject({ status: 'done', trigger: 'auto' }), {
      timeout: 5000,
    });
    expect(t.faqs()).toHaveLength(2);
  });

  it('does not when the owner has switched it off', async () => {
    const t = prepSetup({ reply: script([RETURNS]), options });
    await t.add('退货', `# 退货\n\n${RETURNS.quote}`);
    await t.run();
    t.sites.update(t.site.id, { settings: { behavior: { autoPrep: false } } });
    await t.add('运费', `# 运费\n\n${FREE.quote}`);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(t.status()).toMatchObject({ unread: 1, run: { trigger: 'owner' } });
  });
});

it('asks for the questions of a changed document in the words it has', async () => {
  const quote = '满 299 元包邮';
  const t = prepSetup({ reply: script([{ ask: '满多少包邮？', say: `${quote}。`, quote }]) });
  const id = await t.add('运费', SHIPPING);
  await t.run();
  await t.knowledge.upsert(
    t.site.id,
    { kind: 'text', title: '运费', content: `${SHIPPING}\n\n偏远地区另计。` },
    { id },
  );
  await t.run();
  const read = t.requests.filter(({ asked, prompt }) => asked === 'questions' && prompt.includes('<page'));
  expect(read[0]!.prompt).not.toContain('- 满多少包邮？');
  expect(read.at(-1)!.prompt).toContain('- 满多少包邮？');
});

it('shows the model the question that may be the same, not those that only name the product', async () => {
  const others = ['pairing', 'languages', 'accounts', 'privacy', 'pictures', 'modes'];
  const fresh = 'What happens when I use up my FlowMic plan minutes?';
  const twin = 'What happens when I run out of FlowMic Free plan minutes?';
  const meanings = createMeanings();
  const listed = [...others.map((word) => `What are FlowMic ${word}?`), twin];
  const common = meanings.commonWords([...listed, fresh]);
  const ranked = listed.toSorted(
    (a, b) => meanings.likeness(b, fresh, common) - meanings.likeness(a, fresh, common),
  );
  expect(ranked[0]).toBe(twin);
  expect(meanings.likeness(listed[0]!, fresh, common)).toBe(0);
});
