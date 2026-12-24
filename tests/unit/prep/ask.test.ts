import { describe, expect, it } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../src/server/contracts.ts';
import { LlmError } from '../../../src/server/llm/http.ts';
import { createAsk, OutOfTokens, readCutJson } from '../../../src/server/prep/ask.ts';
import type { Prompt } from '../../../src/server/prep/prompts.ts';
import { testServices } from '../core/helpers.ts';
import { fakeLlm, silent } from '../knowledge/helpers.ts';

const prompt = (over: Partial<Prompt<string>> = {}): Prompt<string> => ({
  system: 'S',
  prompt: 'P',
  maxTokens: 100,
  json: { name: 'x', schema: {} },
  read: (value) => (value as { said?: string } | undefined)?.said ?? null,
  ...over,
});
const answer = (text: string): LlmEvent[] => [
  { type: 'text', text },
  { type: 'end', tokensIn: 500, tokensOut: 50, stopReason: 'end' },
];

function setup(
  play: (call: number, request: LlmRequest, signal: AbortSignal) => AsyncIterable<LlmEvent> | LlmEvent[],
) {
  const { sites, usage, guard } = testServices();
  const site = sites.create({ name: 'A', baseUrl: 'https://a.example' });
  const requests: LlmRequest[] = [];
  const llm = fakeLlm({
    async *stream(request, signal) {
      requests.push(request);
      yield* play(requests.length, request, signal);
    },
  });
  const spent: number[] = [];
  const controller = new AbortController();
  const run = createAsk({ llm, guard, log: silent, pauses: [1, 1] });
  return {
    requests,
    spent,
    controller,
    today: () => usage.today(site.id),
    limit: (dailyPrepTokens: number) => sites.update(site.id, { settings: { limits: { dailyPrepTokens } } }),
    ask: (what = prompt()) =>
      run(what, {
        site: sites.get(site.id)!,
        signal: controller.signal,
        spent: (tokens) => spent.push(tokens),
      }),
  };
}

describe('asking the model', () => {
  it('asks the prep model to think, and pays from the budget for prep', async () => {
    const t = setup(() => answer('{"said":"hi"}'));
    expect(await t.ask()).toBe('hi');
    expect(t.requests[0]).toMatchObject({ use: 'prep', think: true });
    expect(t.today()).toMatchObject({ tokens: 0, prepTokens: 550 });
    expect(t.spent).toEqual([550]);
  });

  it('asks once more when the answer is of no use, then gives up', async () => {
    const t = setup((call) => answer(call === 2 ? '{"said":"hi"}' : 'Sure! Here you go.'));
    expect(await t.ask()).toBe('hi');
    expect(await t.ask()).toBeNull();
    expect(t.requests).toHaveLength(4);
  });

  it('pays for answers that broke off, but not for refused ones', async () => {
    const broken = setup(async function* () {
      yield { type: 'text', text: '这是一段没有写完的答案' };
      throw new LlmError('Refused', '', { status: 400 });
    });
    await expect(broken.ask()).rejects.toThrow('Refused');
    expect(broken.today().prepTokens).toBeGreaterThan(5);
    const free = setup(() => {
      throw new LlmError('Bad key', '', { status: 401, free: true });
    });
    await expect(free.ask()).rejects.toThrow('Bad key');
    expect(free.requests).toHaveLength(1);
    expect(free.today().prepTokens).toBe(0);
  });

  it('tries a few times when the service is down, with a person waiting only once', async () => {
    const down = () => {
      throw new LlmError('Down', '', { retryable: true, status: 503, free: true });
    };
    const t = setup(down);
    await expect(t.ask()).rejects.toThrow('Down');
    expect(t.requests).toHaveLength(3);
    await expect(t.ask(prompt({ quick: true }))).rejects.toThrow('Down');
    expect(t.requests).toHaveLength(4);
    expect(t.requests[3]).toMatchObject({ think: false });
  });

  it('waits for what its own calls have reserved, before it says that the tokens are used up', async () => {
    const t = setup(() => answer('{"said":"hi"}'));
    // Room for one call at a time, but not for a third.
    t.limit(17_200);
    const results = await Promise.allSettled([t.ask(), t.ask(), t.ask()]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect((results[2] as PromiseRejectedResult).reason).toBeInstanceOf(OutOfTokens);
    expect(t.today().prepTokens).toBe(1100);
  });

  it('stops at once, also while it waits', async () => {
    const t = setup(() => {
      throw new LlmError('Busy', '', { retryable: true, retryAfterMs: 60_000, status: 429 });
    });
    const asked = t.ask();
    await new Promise((resolve) => setImmediate(resolve));
    t.controller.abort();
    await expect(asked).rejects.toThrow();
    await expect(t.ask()).rejects.toThrow();
    expect(t.requests).toHaveLength(1);
  });
});

it.each([
  ['{"a":[{"n":1},{"n":2},{"n":', { a: [{ n: 1 }, { n: 2 }] }],
  ['```json\n{"a":[{"n":"}]"},{"n', { a: [{ n: '}]' }] }],
  ['{"a":[{"n":1', undefined],
  ['no JSON', undefined],
])('keeps the complete part of %s', (text, value) => {
  expect(readCutJson(text)).toEqual(value);
});

describe('making room for visitors', () => {
  async function mostAtOnce(crowded: boolean): Promise<number> {
    const { sites, guard } = testServices();
    const site = sites.create({ name: 'A', baseUrl: 'https://a.example' });
    let running = 0;
    let most = 0;
    const llm = fakeLlm({
      crowded: () => crowded,
      async *stream() {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running--;
        yield* answer('{"said":"hi"}');
      },
    });
    const run = createAsk({ llm, guard, log: silent });
    const context = { site, signal: new AbortController().signal, spent() {} };
    await Promise.all([1, 2, 3].map(() => run(prompt(), context)));
    return most;
  }

  it('makes one call at a time while visitors need the model', async () => {
    expect(await mostAtOnce(true)).toBe(1);
    expect(await mostAtOnce(false)).toBe(3);
  });

  it('makes one call at a time after a failed one', async () => {
    let running = 0;
    let most = 0;
    let calls = 0;
    const t = setup(async function* () {
      if (++calls === 1) throw new LlmError('Overloaded', '', { status: 503, retryable: true });
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running--;
      yield* answer('{"said":"hi"}');
    });
    await t.ask();
    most = 0;
    await Promise.all([t.ask(), t.ask(), t.ask()]);
    expect(most).toBe(1);
  });
});
