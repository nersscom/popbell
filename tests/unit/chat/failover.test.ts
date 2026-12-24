import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat } from '../../../src/server/chat/index.ts';
import { PHRASES } from '../../../src/server/chat/phrases.ts';
import { createLlm, PATIENCE_MS } from '../../../src/server/llm/index.ts';
import { testConfig } from '../core/helpers.ts';
import { silent } from '../knowledge/helpers.ts';
import {
  DEEPSEEK_KEY,
  DEEPSEEK_URL,
  GEMINI_KEY,
  GEMINI_URL,
  type Script,
  startProviders,
} from '../llm/providers.ts';
import { createWorld, hit, says } from './fakes.ts';

const DOWN: Script = { error: { status: 503, message: 'Overloaded' } };
const PASSAGE = '外形尺寸 42 × 24 × 30 cm';

describe('with every model down', () => {
  let providers: Awaited<ReturnType<typeof startProviders>>;
  let world: ReturnType<typeof createWorld>;
  let llm: ReturnType<typeof createLlm>;
  beforeEach(async () => {
    providers = await startProviders();
    world = createWorld();
    llm = createLlm({ db: world.db, config: testConfig(), log: silent });
    llm.configure({
      provider: 'openai',
      baseUrl: DEEPSEEK_URL,
      model: 'deepseek-flash',
      apiKey: DEEPSEEK_KEY,
      backups: [
        { provider: 'openai', baseUrl: GEMINI_URL, model: 'gemini-3.5-flash-lite', apiKey: GEMINI_KEY },
      ],
    });
    world.chat = createChat({
      db: world.db,
      log: silent,
      knowledge: world.knowledge as never,
      llm,
      guard: { reserveTokens: () => () => {} } as never,
      usage: { add() {} } as never,
      sites: {} as never,
      live: { online: () => false },
    });
  });
  afterEach(async () => {
    await world.chat.close();
    await providers.close();
  });
  const gaps = () => world.db.prepare('SELECT question FROM gaps').all();

  it.each([
    ['nothing was found', []],
    ['only a weak passage was found', [hit({ title: '机型', text: PASSAGE, score: 0.05 })]],
  ])('says so when %s, and not that the website has no answer', async (_, hits) => {
    providers.scripts.deepSeek = DOWN;
    providers.scripts.gemini = DOWN;
    world.knowledge.hits = hits;
    const { message } = await world.answer('外形塞得下吗');
    expect(message).toMatchObject({ answered: false, status: 'done', text: PHRASES.zh.unavailable });
    // The search came back empty as well, so the owner should see it, as on a website without a model.
    expect(gaps()).toEqual([{ question: '外形塞得下吗' }]);

    providers.scripts.gemini = { says: ['<<NO_ANSWER>>资料里没有。'] };
    providers.scripts.deepSeek = providers.scripts.gemini;
    expect((await world.answer('外形塞得下吗')).message).toMatchObject({ answered: false });
    expect(gaps()).toEqual([{ question: '外形塞得下吗' }]);
  });

  it('tells preparing to hold back once a visitor has asked', async () => {
    expect(llm.crowded!()).toBe(false);
    providers.scripts.deepSeek = { says: ['好的。'] };
    await world.answer('外形塞得下吗');
    expect(llm.crowded!()).toBe(true);
  });

  it('does not report a question that a page seems to answer', async () => {
    providers.scripts.deepSeek = DOWN;
    providers.scripts.gemini = DOWN;
    world.knowledge.hits = [hit({ title: '安装', text: '柜子要放平，四周留空。' })];
    const { message } = await world.answer('我家厨房转角那个旧柜子能不能装进这台新机器');
    expect(message).toMatchObject({ answered: false, text: PHRASES.zh.unavailable });
    expect(gaps()).toEqual([]);
  });
});

describe('a visitor who waits because too many ask at once', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('still gets an answer when the first model hangs and a backup has to step in for the others', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const world = createWorld();
    world.knowledge.hits = [hit({ text: '七天之内都可以退款。' })];
    let calls = 0;
    const answer = says('七天之内 [1]');
    world.llm.script = async function* (request, signal) {
      calls++;
      if (calls <= 32) await new Promise((resolve) => setTimeout(resolve, PATIENCE_MS + 4000));
      yield* answer(request, signal);
    };
    const ask = (n: number) => world.answer('怎么退款', { session: world.newSession(`s${n}`) });
    const first = Array.from({ length: 32 }, (_, n) => ask(n));
    await vi.waitFor(() => expect(calls).toBe(32));
    const late = ask(32);
    await vi.advanceTimersByTimeAsync(PATIENCE_MS + 4100);
    for (const { message } of await Promise.all([...first, late])) {
      expect(message).toMatchObject({ mode: 'llm', answered: true });
    }
  });
});
