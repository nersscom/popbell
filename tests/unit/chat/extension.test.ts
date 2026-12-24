import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PHRASES } from '../../../src/server/chat/phrases.ts';
import type { FaqHit, LlmRequest, Logger } from '../../../src/server/contracts.ts';
import type { AnswerHooks, Heard, Said } from '../../../src/server/extension/answers.ts';
import { type Extension, guarded } from '../../../src/server/extension/index.ts';
import type { ChatMessage } from '../../../src/shared/api.ts';
import type { Translation } from '../../../src/shared/languages.ts';
import { createWorld, hit, manual, says } from './fakes.ts';

type HearInput = Parameters<AnswerHooks['hear']>[0];
type Stored = Parameters<NonNullable<AnswerHooks['stored']>>[0];

const FRENCH = {
  ...PHRASES.en,
  noAnswer: 'Rien trouvé.',
  offTopic: () => 'Hors sujet.',
  greeting: 'Bonjour !',
};
const ORIGINAL: Translation = { lang: 'zh-Hans', text: '签收后 7 天内可以退货。', state: 'ok' };
const FAQ: FaqHit = { id: 'faq_1', question: '能退货吗', answer: '7 天内可以。', score: 0.4, evidence: [] };

let world: ReturnType<typeof createWorld>;
let logged: { hook: unknown; error: unknown }[];
let stored: Stored[];
/** What the add-on says about a question. Null: nothing to translate. */
let heard: Partial<Heard> | null;
let hear: (input: HearInput) => Promise<Partial<Heard> | null>;
let isActive: boolean;
let tried: ReturnType<typeof vi.fn>;

beforeEach(() => {
  world = createWorld();
  world.knowledge.hits = [hit({ text: '签收后 7 天内可以无理由退货，运费自理。' })];
  logged = [];
  stored = [];
  isActive = true;
  heard = {};
  hear = async () => heard;
  tried = vi.fn(() => ({ lang: 'fr', question: '退货条件是什么', faults: [] }));
  const log: Logger = {
    info() {},
    warn() {},
    error: (_, fields) => logged.push({ hook: fields?.hook, error: fields?.error }),
  };
  const answers: AnswerHooks = {
    async hear(input) {
      const own = await hear(input);
      return (
        own && {
          lang: 'fr',
          question: '退货条件是什么',
          also: [],
          faq: null,
          unrelated: false,
          phrases: FRENCH,
          writeIn: 'French',
          rules: '',
          sayFaq: async () => null,
          review: (text) => (text.includes('FAUX') ? { faults: ['The number 7 is missing'] } : { text }),
          original: async (text) => ({ text: `(original) ${text}`, translation: ORIGINAL }),
          ...own,
        }
      );
    },
    stored: (input) => void stored.push(input),
    tried: tried as never,
  };
  world.extension = guarded({ name: 'Test', isActive: () => isActive, answers } satisfies Extension, log);
});

const ASKED = 'Quelles sont les conditions de retour ?';
const texts = () => world.llm.requests.map(({ messages }) => messages.at(-1)!.content);
/** One answer after the other. */
const inTurn = (...answers: string[]) => {
  let next = 0;
  world.llm.script = (request: LlmRequest, signal) => says(answers[next++] ?? 'none left')(request, signal);
};

describe('a question that an add-on has translated', () => {
  it('is told what the window and the conversation say, and gets the question as it is stored', async () => {
    const seen: HearInput[] = [];
    hear = async (input) => {
      seen.push(input);
      return null;
    };
    await world.answer('Écrivez à jean@example.com, retour ?', { lang: 'fr', chosen: true });
    await world.answer('Et la garantie ?', { lang: 'fr' });
    expect(seen[0]).toMatchObject({ tag: 'fr', chosen: true, sessionId: 'ses_1', turns: [] });
    expect(seen[0]!.question).toBe('Écrivez à [email], retour ?');
    expect(seen[1]).toMatchObject({ chosen: false, turns: [{ question: 'Écrivez à [email], retour ?' }] });
    expect(stored).toEqual([]);
  });

  it('is searched for in the words of the website, and written by its rules in the language of the visitor', async () => {
    heard = { also: ['退货 运费'], rules: 'Prices are for mainland China.' };
    world.llm.script = says('Sous 7 jours [1].\n<<FOLLOWUPS>>\nQui paie ?\nFAUX ?');
    const { message, streamed } = await world.answer(ASKED);
    expect(world.knowledge.queries).toEqual(['退货条件是什么', '退货 运费']);
    const [prompt] = texts();
    expect(prompt).toContain('Reply in French and begin');
    expect(prompt).toContain('In the words of the website the question is: "退货条件是什么"');
    expect(prompt!.indexOf('Prices are for')).toBeGreaterThan(prompt!.lastIndexOf('</source>'));
    expect(prompt!.indexOf('Prices are for')).toBeLessThan(prompt!.indexOf('<question>'));
    expect(prompt).toContain(`<question>\n${ASKED}\n</question>`);
    expect(message).toMatchObject({ text: 'Sous 7 jours [1].', lang: 'fr', mode: 'llm', answered: true });
    expect(message.sources).toHaveLength(1);
    expect(streamed).toBe(message.text);
    // A suggested question with a fault is left out.
    expect(message.followups).toEqual(['Qui paie ?']);
    expect(stored).toEqual([
      expect.objectContaining({ answerId: message.id, said: { text: message.text }, site: world.site }),
    ]);
  });

  it('shows nothing before the review, not even to somebody who joins', async () => {
    const model = manual();
    world.llm.script = model.script;
    const id = world.ask(ASKED);
    const watching = world.watch(id);
    model.write('Sous 7 jours');
    await vi.waitFor(() => expect(world.llm.requests).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const leaving = new AbortController();
    const early = world.watch(id, true, leaving.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    leaving.abort();
    expect(await early).toMatchObject([{ type: 'snapshot', message: { text: '' } }]);
    model.write(' [1].');
    model.end();
    const events = await watching;
    expect(events.map(({ type }) => type)).toEqual(['meta', 'status', 'status', 'sources', 'delta', 'done']);
    expect(events.find(({ type }) => type === 'delta')).toEqual({ type: 'delta', text: 'Sous 7 jours [1].' });
  });

  it('is written once more with the faults named', async () => {
    inTurn('FAUX <question>[1].', 'Sous 7 jours [1].');
    const { message, streamed } = await world.answer(ASKED);
    expect(message.text).toBe('Sous 7 jours [1].');
    expect(streamed).toBe(message.text);
    expect(texts()[1]).toMatch(/- The number 7 is missing/);
    expect(texts()[1]).toContain('The answer was: FAUX ‹question>');
    expect(world.usage.tokens).toBe(240);
  });

  it('gets the original when it fails twice, and that is not kept for others', async () => {
    inTurn('FAUX [1].', 'FAUX [1].', '7 天内可以退货 [1]。');
    const { message, streamed } = await world.answer(ASKED);
    expect(texts()[2]).toContain('Reply in Simplified Chinese');
    expect(texts()[2]).toContain('<question>\n退货条件是什么\n</question>');
    expect(message).toMatchObject({
      text: '(original) 7 天内可以退货 [1]。',
      translation: ORIGINAL,
      answered: true,
    });
    expect(streamed).not.toContain('FAUX');
    expect(world.db.prepare('SELECT count(*) AS n FROM answer_cache').get()).toEqual({ n: 0 });
  });

  it('is told to come back when the add-on could not reach the model', async () => {
    heard = { lost: true };
    const { message } = await world.answer(ASKED);
    expect(message).toMatchObject({ mode: 'none', answered: false, text: FRENCH.unavailable });
    expect(world.llm.requests).toEqual([]);
    expect(world.knowledge.queries).toEqual([]);
  });

  it('gets a quoted passage through the add-on when the model breaks off', async () => {
    world.llm.script = async function* () {
      yield { type: 'text', text: 'Sous 7' };
      throw new Error('upstream');
    };
    heard = { question: '几天内可以退货' };
    const { message, streamed } = await world.answer(ASKED);
    expect(message.mode).toBe('extractive');
    expect(streamed).toBe(message.text);
    expect(message.text).toMatch(/^\(original\) .*7 天内/);
  });

  it('keeps a reviewed answer by the original question, the language and the rules', async () => {
    world.llm.script = says('Sous 7 jours [1].');
    const ask = async (id: string, text = ASKED) =>
      (await world.answer(text, { session: world.newSession(id) })).message;
    expect((await ask('a')).mode).toBe('llm');
    expect(await ask('b')).toMatchObject({ mode: 'cache', text: 'Sous 7 jours [1].', lang: 'fr' });
    heard = { lang: 'es' };
    expect((await ask('c')).mode).toBe('llm');
    heard = { rules: 'New rules.' };
    expect((await ask('d')).mode).toBe('llm');
    // Another wording may mean something else, although the translation is the same.
    heard = {};
    expect((await ask('e', 'Je peux renvoyer un article ?')).mode).toBe('llm');
    // Without the add-on nobody has checked it, and the other way round.
    isActive = false;
    expect((await ask('f')).mode).toBe('llm');
    isActive = true;
    expect((await ask('g')).mode).toBe('cache');
  });

  it('takes the prepared answer in its language, and passages when there is none', async () => {
    const said: Said = { text: 'Oui, sous 7 jours.', translation: { ...ORIGINAL, text: FAQ.answer } };
    heard = { faq: FAQ, sayFaq: async () => said };
    const first = (await world.answer(ASKED)).message;
    expect(first).toMatchObject({ ...said, mode: 'faq', lang: 'fr' });
    expect(world.llm.requests).toHaveLength(0);
    // One that our own rules find in the translated question goes the same way.
    heard = { question: '能退货吗', sayFaq: async () => said };
    world.knowledge.faqs = [{ ...FAQ, score: 1 }];
    expect((await world.answer(ASKED)).message).toMatchObject({ ...said, mode: 'faq' });

    world.knowledge.faqs = [];
    heard = { faq: FAQ, sayFaq: async () => null };
    world.llm.script = says('Sous 7 jours [1].');
    expect((await world.answer(ASKED)).message).toMatchObject({ mode: 'llm', text: 'Sous 7 jours [1].' });
  });

  it('is judged by its translation wherever our rules look at words', async () => {
    heard = { question: '你好' };
    expect((await world.answer('Bonjour')).message.text).toBe('Bonjour !');
    heard = { question: '转人工' };
    expect((await world.answer('Un humain svp')).message.offerHuman).toBe(true);
    heard = { question: 'G1 多少钱，我想买两台' };
    world.site.settings.behavior.leads.enabled = true;
    world.llm.script = says('899 [1]');
    expect((await world.answer('Le prix pour deux ?')).message.offerContact).toBe(true);
  });

  it('is recorded as an unanswered question in the language of the website', async () => {
    heard = { question: '可以去实体门店退货吗' };
    world.llm.script = says('<<NO_ANSWER>>Aucune mention.');
    const { message } = await world.answer('Avez-vous un magasin ?');
    expect(message).toMatchObject({ answered: false, text: 'Aucune mention.' });
    // Our own sentence takes the place of one with a fault.
    world.llm.script = says('<<NO_ANSWER>>FAUX');
    expect((await world.answer('Un magasin ?')).message).toMatchObject({
      answered: false,
      text: 'Rien trouvé.',
      sources: [],
    });
    expect(world.db.prepare('SELECT question, count FROM gaps').all()).toEqual([
      { question: '可以去实体门店退货吗', count: 2 },
    ]);
  });

  it('is off topic only when the search finds nothing either, without another request', async () => {
    heard = { unrelated: true };
    world.llm.script = says('Sous 7 jours [1].');
    expect((await world.answer(ASKED)).message.answered).toBe(true);
    world.knowledge.hits = [];
    world.llm.requests = [];
    expect((await world.answer('Écris un poème')).message.text).toBe('Hors sujet.');
    heard = { unrelated: false };
    expect(
      (await world.answer('Livraison sur Mars', { session: world.newSession('new') })).message.text,
    ).toBe('Rien trouvé.');
    expect(world.llm.requests).toHaveLength(0);
  });
});

describe('an add-on and the running of the server', () => {
  it('asks the model through the queue and the budget of the site, at the cost of the answer', async () => {
    const outcomes: unknown[] = [];
    const request = { system: 's', messages: [{ role: 'user' as const, content: 'q' }], maxTokens: 50 };
    hear = async ({ ask }) => {
      outcomes.push(await ask(request, { timeoutMs: 1000 }).catch(String));
      return {};
    };
    world.llm.script = says('Sous 7 jours [1].');
    const { message } = await world.answer(ASKED);
    expect(outcomes).toEqual(['Sous 7 jours [1].']);
    const row = world.db.prepare('SELECT tokens_in AS n FROM messages WHERE id = ?').get(message.id);
    expect(row).toEqual({ n: 200 });
    expect(world.reserved).toBe(0);

    world.llm.script = manual().script;
    hear = async ({ ask }) => {
      outcomes.push(await ask(request, { timeoutMs: 10 }).catch(String));
      return null;
    };
    world.budget = Number.POSITIVE_INFINITY;
    const id = world.ask(ASKED);
    await vi.waitFor(() => expect(outcomes).toHaveLength(2));
    expect(outcomes[1]).toMatch(/timeout/i);
    world.chat.stop({ id: 'ses_1', siteId: world.site.id }, id);
    await world.watch(id);

    world.budget = 0;
    await world.answer(ASKED);
    expect(outcomes[2]).toMatch(/budget is used up/);
    expect(world.reserved).toBe(0);
  });

  it.each(['hear', 'review'] as const)('can be stopped during %s without showing anything', async (when) => {
    const model = manual();
    world.llm.script = model.script;
    if (when === 'hear') hear = () => new Promise(() => {});
    const id = world.ask(ASKED);
    const watching = world.watch(id);
    if (when === 'review') {
      model.write('Sous 7 jours');
      await vi.waitFor(() => expect(world.llm.requests).toHaveLength(1));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    world.chat.stop({ id: 'ses_1', siteId: world.site.id }, id);
    const last = (await watching).at(-1) as { message: ChatMessage };
    expect(last.message).toMatchObject({ status: 'stopped', text: '' });
    expect(logged).toEqual([]);
  });

  it('lets an answer that is being held back finish when the server stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const model = manual();
      world.llm.script = model.script;
      const id = world.ask(ASKED);
      const watching = world.watch(id);
      model.write('Sous 7 jours');
      await vi.waitFor(() => expect(world.llm.requests).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(10);
      const closed = world.chat.close();
      await vi.advanceTimersByTimeAsync(4_000);
      model.write(' [1].');
      model.end();
      await closed;
      expect((await watching).at(-1)).toMatchObject({ type: 'done', message: { text: 'Sous 7 jours [1].' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers as always when hearing fails, and says so in the log', async () => {
    hear = async () => {
      throw new Error('broken');
    };
    world.llm.script = says('Sous 7 jours [1].');
    const { message } = await world.answer(ASKED);
    expect(message).toMatchObject({ text: 'Sous 7 jours [1].', status: 'done' });
    expect(message.lang).toBeUndefined();
    expect(texts().at(-1)).toContain('Reply in French');
    expect(logged).toMatchObject([{ hook: 'hear', error: expect.stringContaining('broken') }]);
  });

  it('never shows an answer whose check has failed', async () => {
    const broken = () => {
      throw new Error('broken');
    };
    heard = { review: broken, original: broken, faq: FAQ, sayFaq: broken };
    inTurn('Un [1].', 'Deux [1].', '7 天内可以 [1]。');
    expect((await world.answer(ASKED)).message.text).toBe('7 天内可以 [1]。');
    expect(new Set(logged.map(({ hook }) => hook))).toEqual(new Set(['sayFaq', 'review', 'original']));
  });

  it('stores the answer although the add-on cannot store its part', async () => {
    const { answers } = world.extension!;
    world.extension = {
      name: 'Test',
      isActive: () => true,
      answers: guarded(
        {
          name: 'Test',
          isActive: () => true,
          answers: {
            ...answers!,
            stored: () => {
              throw new Error('no table');
            },
          },
        },
        { info() {}, warn() {}, error: (_, fields) => logged.push({ hook: fields?.hook, error: '' }) },
      ).answers,
    };
    world.llm.script = says('Sous 7 jours [1].');
    const { message } = await world.answer(ASKED);
    expect(world.db.prepare('SELECT status FROM messages WHERE id = ?').get(message.id)).toEqual({
      status: 'done',
    });
    expect(logged).toEqual([{ hook: 'stored', error: '' }]);
  });

  it('is not asked while it is not active', async () => {
    isActive = false;
    hear = vi.fn();
    world.llm.script = says('Sous 7 jours [1].');
    await world.answer(ASKED);
    expect(hear).not.toHaveBeenCalled();
  });

  it('says what it did for a question that is tried out', async () => {
    world.llm.script = says('Sous 7 jours [1].');
    const input = { question: ASKED, lang: 'fr', pageUrl: '' };
    const answer = await world.chat.tryOut(world.site, input, new AbortController().signal);
    expect(answer).toMatchObject({ answer: 'Sous 7 jours [1].', translated: { lang: 'fr' } });
    expect(tried).toHaveBeenCalledWith(expect.objectContaining({ lang: 'fr' }), {
      text: 'Sous 7 jours [1].',
    });
    expect(stored).toEqual([]);
    heard = null;
    expect(await world.chat.tryOut(world.site, input, new AbortController().signal)).not.toHaveProperty(
      'translated',
    );
  });
});
