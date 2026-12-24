import { describe, expect, it } from 'vitest';
import { prepSetup, type Reply, script } from './helpers.ts';

const PLAN = {
  ask: '咖啡订阅多少钱一个月？',
  say: '咖啡订阅每月 89 元。',
  quote: '咖啡订阅每月 89 元，随时可以取消。',
};
const PLAN_EN = {
  ask: 'How much is the coffee subscription per month?',
  say: 'The coffee subscription costs ¥79 per month.',
  quote: 'The coffee subscription costs ¥79 per month and can be cancelled at any time.',
};
const DIFFERENCE = '订阅价格写成了每月 89 元和 79 元。';

/** Two pages in different languages that no search brings together, and what the model says about the list. */
async function twoPages(options: { ok?: boolean; pairs?: (list: { question: string }[]) => unknown } = {}) {
  const base = script([PLAN, PLAN_EN]);
  const reply: Reply = (asked, prompt, request, signal) => {
    if (asked === 'pairs') {
      const list = JSON.parse(prompt) as { n: number; question: string }[];
      return options.pairs?.(list) ?? { pairs: [{ a: 1, b: 2, difference: DIFFERENCE }] };
    }
    if (asked === 'verdicts') {
      const claims = JSON.parse(prompt) as { n: number; versions?: unknown[]; phrasings: { n: number }[] }[];
      return {
        verdicts: claims.map(({ n, versions, phrasings }) => ({
          n,
          problem: '',
          ok: versions ? (options.ok ?? true) : true,
          phrasings: phrasings.map((one) => one.n),
        })),
      };
    }
    return base(asked, prompt, request, signal);
  };
  const t = prepSetup({ reply });
  await t.add('订阅', `# 订阅\n\n${PLAN.quote}`);
  await t.add('Subscription', `# Subscription\n\n${PLAN_EN.quote}`);
  return t;
}

describe('published answers that contradict each other', () => {
  it('are taken back, and the owner sees what each of them says', async () => {
    const t = await twoPages();
    const { run, needsYou } = await t.run();
    expect(t.faqs()).toEqual([]);
    expect(run).toMatchObject({ published: 0, needsYou: 2 });
    expect(needsYou).toBe(2);
    const open = t.items('open').sort((a, b) => a.question.localeCompare(b.question, 'zh'));
    expect(open.map(({ reason }) => reason)).toEqual([DIFFERENCE, DIFFERENCE]);
    expect(new Set(open.map(({ options }) => options[0]!.answer))).toEqual(new Set([PLAN.say, PLAN_EN.say]));
    for (const { options } of open) expect(options[0]!.evidence).toHaveLength(1);
    expect(t.knowledge.matchFaq(t.site.id, PLAN.ask)).toBeNull();
  });

  it('stay when the second look sees no contradiction', async () => {
    const t = await twoPages({ ok: false });
    const { run } = await t.run();
    expect(run!.published).toBe(2);
    expect(t.items('open')).toEqual([]);
  });

  it('are not looked for again when nothing is new', async () => {
    const t = await twoPages({ ok: false });
    await t.run();
    const before = t.requests.length;
    await t.run();
    expect(t.requests.length).toBe(before);
  });

  it('are found when the second page comes later', async () => {
    const t = await twoPages({ pairs: (list) => (list.length < 2 ? { pairs: [] } : undefined) });
    const page = t.db.prepare("SELECT id FROM documents WHERE title = 'Subscription'").get() as {
      id: string;
    };
    await t.knowledge.remove(t.site.id, page.id);
    expect((await t.run()).run).toMatchObject({ published: 1, withdrawn: 0 });
    await t.add('Subscription', `# Subscription\n\n${PLAN_EN.quote}`);
    expect((await t.run()).run).toMatchObject({ published: 0, withdrawn: 1, needsYou: 2 });
  });

  it('leave what the owner wrote alone', async () => {
    const t = await twoPages();
    t.addFaq(PLAN.ask, PLAN.say);
    await t.run();
    expect(t.faqs()).toEqual([expect.objectContaining({ question: PLAN.ask, origin: 'person' })]);
    expect(t.items('open')).toEqual([
      expect.objectContaining({ question: PLAN_EN.ask, status: 'unsure', reason: DIFFERENCE }),
    ]);
  });

  it('are taken back when they repeat one side of an open contradiction', async () => {
    const [low, high] = ['G2 滚筒的价格是 2399 元。', 'G2 滚筒的价格是 2599 元。'];
    const english = { ask: 'How much is the G2 drum?', say: 'The G2 drum costs 2399 yuan.' };
    const base = script([{ ask: 'G2 滚筒多少钱？', say: low, quote: low }]);
    const t = prepSetup({
      reply: (asked, prompt, request, signal) => {
        if (asked === 'questions' && prompt.includes(english.say)) {
          return { questions: [{ question: english.ask, variants: [], topic: '售后', importance: 3 }] };
        }
        if (asked === 'answers') {
          const isEnglish = prompt.includes(english.ask);
          const sourceOf = (text: string) =>
            [...prompt.matchAll(/<source n="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)].find(([, , all]) =>
              all!.includes(text),
            )![1];
          const option = (text: string) => ({
            answer: text,
            quotes: [{ source: Number(sourceOf(text)), text }],
          });
          return {
            answers: [
              isEnglish
                ? { q: 1, result: 'answer', prepared: '', options: [option(english.say)], reason: '' }
                : {
                    q: 1,
                    result: 'conflict',
                    prepared: '',
                    options: [low, high].map(option),
                    reason: '不同。',
                  },
            ],
          };
        }
        if (asked === 'pairs') {
          const list = JSON.parse(prompt) as { n: number; answer: string }[];
          const at = (text: string) => list.find(({ answer }) => answer === text)!.n;
          return {
            pairs: [
              { a: at(low), b: at(high), difference: 'x' },
              { a: at(high), b: at(english.say), difference: 'G2 的价格有两个。' },
            ],
          };
        }
        return base(asked, prompt, request, signal);
      },
    });
    await t.add('机型', `# 机型\n\n${low}`);
    await t.add('首页', `# 首页\n\n${high}`);
    await t.add('Machines', `# Machines\n\n${english.say}`);
    await t.run();
    expect(t.faqs()).toEqual([]);
    const open = t.items('open');
    expect(open.map(({ status, reason }) => [status, reason]).sort()).toEqual([
      ['conflict', '不同。'],
      ['unsure', 'G2 的价格有两个。'],
    ]);
    expect(open.find(({ status }) => status === 'conflict')!.options).toHaveLength(2);
  });

  it.each([
    ['numbers that are not on the list', { pairs: [{ a: 1, b: 7, difference: 'x' }] }],
    ['an entry with itself', { pairs: [{ a: 1, b: 1, difference: 'x' }] }],
    ['no list at all', { pairs: 'none' }],
  ])('are not invented: %s', async (_, said) => {
    const t = await twoPages({ pairs: () => said });
    const { run } = await t.run();
    expect(run!.published).toBe(2);
  });
});

it('shows the model what a page in another language says about the question', async () => {
  const t = prepSetup({ reply: script([PLAN]) });
  await t.add('订阅', `# 订阅\n\n${PLAN.quote}`);
  for (let i = 0; i < 9; i++)
    await t.add(`说明 ${i}`, `# 咖啡订阅 ${i}\n\n咖啡订阅每月寄出，这是第 ${i} 种口味的说明。`);
  await t.add('Subscription', `# Subscription\n\n${PLAN_EN.quote}`);
  await t.run();
  const prompts = t.requests.filter(({ asked, prompt }) => asked === 'answers' && prompt.includes(PLAN.ask));
  expect(prompts[0]!.prompt).toContain(PLAN_EN.quote);
});
