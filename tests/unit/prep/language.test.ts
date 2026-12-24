import { expect, it } from 'vitest';
import { readable } from '../../../src/server/prep/check.ts';
import type { Lang } from '../../../src/shared/api.ts';
import { prepSetup, type Reply, SHIPPING, script } from './helpers.ts';

const RETURNS = {
  ask: '多少天内可以无理由退货？',
  say: '签收后 7 天内可以无理由退货，运费由您承担。',
  quote: '签收 7 天内可以无理由退货，退回的运费由买家承担。',
};
const CASH = { ask: '可以货到付款吗？', say: '' };
const WARRANTY = {
  ask: 'How long is the warranty of the G1?',
  say: 'The G1 has a warranty of about 12 months.',
  quote: 'The warranty of the G1 is 12 months.',
};
const ENGLISH = `# Warranty\n\n${WARRANTY.quote}`;

/** Keeps what the model was told, by what it was asked for. */
function listening(reply: Reply) {
  const rules = new Map<string, string>();
  const listen: Reply = (asked, prompt, request, signal) => {
    rules.set(asked, request.system);
    return reply(asked, prompt, request, signal);
  };
  return { rules, listen };
}

type Test = ReturnType<typeof prepSetup>;
/** Runs from a console in this language. */
async function runIn(t: Test, lang: Lang | undefined) {
  const how = { trigger: 'owner' as const, lang };
  t.prep.start(t.site, how);
  return t.settled();
}

it('explains in the language of the console, and answers in that of the question', async () => {
  const { rules, listen } = listening(script([RETURNS, CASH]));
  const t = prepSetup({ reply: listen });
  await t.add('售后', SHIPPING);
  await runIn(t, 'en');
  expect(t.items('open')).toMatchObject([
    { question: CASH.ask, reason: 'Your content does not mention it.' },
  ]);
  expect(t.faqs()).toMatchObject([{ question: RETURNS.ask, answer: RETURNS.say }]);
  expect(rules.get('answers')).toContain('One short sentence for the owner, always in English');
  expect(rules.get('answers')).toContain('- Write in the language of the question.');
  expect(rules.get('verdicts')).toContain('one plain sentence, always in English');
});

it('explains an English question in Chinese when the console is in Chinese', async () => {
  const { rules, listen } = listening((asked, ...rest) =>
    asked === 'verdicts'
      ? { verdicts: [{ n: 1, ok: false, problem: '原文写的是 12 个月，没有说“about”。', phrasings: [] }] }
      : script([WARRANTY])(asked, ...rest),
  );
  const t = prepSetup({ reply: listen });
  await t.add('Warranty', ENGLISH);
  await runIn(t, 'zh');
  expect(t.items('open')).toMatchObject([
    {
      question: WARRANTY.ask,
      status: 'unsure',
      reason: '原文写的是 12 个月，没有说“about”。',
      options: [{ answer: WARRANTY.say }],
    },
  ]);
  expect(rules.get('verdicts')).toContain('always in Simplified Chinese');
});

it('replaces an explanation that the model wrote in the wrong language', async () => {
  const problem = '答案里的“大约”在原文里没有。';
  const t = prepSetup({
    reply: (asked, ...rest) =>
      asked === 'verdicts'
        ? { verdicts: [{ n: 1, ok: false, problem, phrasings: [] }] }
        : script([WARRANTY])(asked, ...rest),
  });
  await t.add('Warranty', ENGLISH);
  await runIn(t, 'en');
  expect(t.items('open')).toMatchObject([{ reason: 'This answer did not pass the check.' }]);
});

it('keeps an explanation that only quotes the other language', () => {
  const plain = { zh: '中文', en: 'English' };
  const quoting = 'The page only says “不满 299 元收取 12 元运费”.';
  expect(readable(quoting, 'en', plain)).toBe(quoting);
  expect(readable('页面只写了“Free shipping over $299”。', 'zh', plain)).toContain('页面');
  expect(readable('The page does not say it.', 'zh', plain)).toBe('中文');
  expect(readable('网站没有说明。', undefined, plain)).toBe('网站没有说明。');
});

it('goes on in that language by itself, and when staff answer in a conversation', async () => {
  const t = prepSetup({ reply: script([RETURNS]), options: { tickMs: 5, quietMs: 20 } });
  await t.add('售后', SHIPPING);
  const { run: first } = await runIn(t, 'en');
  t.prep.learn(t.site.id, { question: CASH.ask, answer: '不支持。', pageUrl: null });
  expect(t.items('open')).toMatchObject([{ reason: expect.stringMatching(/^Your staff answered/) }]);

  t.control.reply = script([RETURNS, { ask: '支持海外配送吗？', say: '' }]);
  await t.add('营业时间', '# 营业时间\n\n每周一至周五 9:00 到 18:00 营业。');
  await expect.poll(() => t.status().run?.id, { timeout: 10_000 }).not.toBe(first!.id);
  const { run } = await t.settled();
  expect(run).toMatchObject({ trigger: 'auto', lang: 'en' });
});
