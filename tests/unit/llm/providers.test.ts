import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmRequest } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { complete, readJsonAnswer } from '../../../src/server/llm/complete.ts';
import { createLlm } from '../../../src/server/llm/index.ts';
import type { LlmInput } from '../../../src/shared/api.ts';
import { testConfig } from '../core/helpers.ts';
import { DEEPSEEK_KEY, DEEPSEEK_URL, GEMINI_KEY, GEMINI_URL, startProviders } from './providers.ts';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const never = new AbortController().signal;
const DEEPSEEK = {
  provider: 'openai' as const,
  baseUrl: DEEPSEEK_URL,
  model: 'deepseek-flash',
  apiKey: DEEPSEEK_KEY,
};
const GEMINI = {
  provider: 'openai' as const,
  baseUrl: GEMINI_URL,
  model: 'gemini-3.5-flash-lite',
  apiKey: GEMINI_KEY,
};
const QUESTION: LlmRequest = {
  system: 'Answer from the passages.',
  messages: [{ role: 'user', content: 'Do you ship?' }],
  maxTokens: 500,
};
const LIST: LlmRequest = {
  ...QUESTION,
  use: 'prep',
  think: true,
  exact: true,
  json: { name: 'list', schema: { type: 'object', properties: { items: { type: 'array' } } } },
};

let providers: Awaited<ReturnType<typeof startProviders>>;
beforeEach(async () => {
  providers = await startProviders();
});
afterEach(() => providers.close());

function start(input: LlmInput) {
  const llm = createLlm({ db: openDb(':memory:'), config: testConfig(), log, patienceMs: 5_000 });
  llm.configure(input);
  return llm;
}

describe('DeepSeek as documented', () => {
  it('answers without thinking, at the documented address and at the first attempt', async () => {
    providers.scripts.deepSeek = { says: ['We ', 'ship.'], keepAlives: 3 };
    const answer = await complete(start(DEEPSEEK), QUESTION, never);
    expect(answer).toEqual({ text: 'We ship.', tokensIn: 7, tokensOut: 11, stopReason: 'end' });
    expect(providers.requests.deepSeek.map(({ path }) => path)).toEqual(['/chat/completions']);
    expect(providers.requests.deepSeek[0]!.body.thinking).toEqual({ type: 'disabled' });
  });

  it('is asked for JSON in the only way it knows, at the first attempt', async () => {
    providers.scripts.deepSeek = { says: ['{"items":', '[1]}'] };
    const { text } = await complete(start(DEEPSEEK), LIST, never);
    expect(readJsonAnswer(text)).toEqual({ items: [1] });
    expect(providers.requests.deepSeek).toHaveLength(1);
    expect(providers.requests.deepSeek[0]!.body).toMatchObject({
      response_format: { type: 'json_object' },
      thinking: { type: 'enabled' },
    });
  });

  it('passes the test in the console, and says which model sees pictures', async () => {
    const llm = start({ ...DEEPSEEK, model: 'deepseek-v4-pro' });
    expect(await llm.test()).toMatchObject({ ok: true, sample: 'Hello' });
    expect(await llm.test({ use: 'prep' })).toMatchObject({ ok: true, images: false });
  });

  it.each([
    [401, 'The model service rejected the API key (401 Told)'],
    [402, 'The model account has no credit left (402 Told)'],
    [429, 'The model service is rate limiting requests (429 Told)'],
    [503, 'The model service is unavailable (503 Told)'],
  ])('is reported in the console when it says %i', async (status, error) => {
    providers.scripts.deepSeek = { error: { status, message: 'Told' } };
    expect(await start(DEEPSEEK).test()).toEqual({ ok: false, error });
  });

  it.each(['insufficient_system_resource', 'aborted'])(
    'has not finished an answer that ends with %s',
    async (finish) => {
      providers.scripts.deepSeek = { says: ['We ship to'], finish };
      const llm = start({ ...DEEPSEEK, backups: [GEMINI] });
      await expect(complete(llm, QUESTION, never)).rejects.toThrow('ended the answer early');
      expect(llm.describe().failure?.error).toContain(finish);
      expect(providers.requests.gemini).toHaveLength(0);
      // Nothing was shown, so the backup can answer.
      providers.scripts.deepSeek = { says: [], finish };
      const fresh = start({ ...DEEPSEEK, backups: [GEMINI] });
      expect((await complete(fresh, QUESTION, never)).text).toBe('Hello');
    },
  );
});

describe('Gemini as documented', () => {
  it('answers with the least thinking, and its reasoning is counted', async () => {
    const answer = await complete(start(GEMINI), QUESTION, never);
    expect(answer).toEqual({ text: 'Hello', tokensIn: 7, tokensOut: 41, stopReason: 'end' });
    expect(providers.requests.gemini).toHaveLength(1);
    expect(providers.requests.gemini[0]!.path).toBe('/v1beta/openai/chat/completions');
  });

  it.each([
    ['https://generativelanguage.googleapis.com'],
    ['https://generativelanguage.googleapis.com/v1beta'],
    [`${GEMINI_URL}/`],
  ])('is found at %s as well', async (baseUrl) => {
    expect(await start({ ...GEMINI, baseUrl }).test()).toMatchObject({ ok: true });
  });

  it.each([
    ['gemini-helium', ['minimal']],
    ['gemini-3.8-flash', ['minimal', 'low']],
    ['gemini-4-carbon', ['minimal', 'low']],
    ['gemini-2.5-flash-lite', ['none']],
  ])('thinks as little as %s allows', async (model, efforts) => {
    expect((await complete(start({ ...GEMINI, model }), QUESTION, never)).text).toBe('Hello');
    expect(providers.requests.gemini.map(({ body }) => body.reasoning_effort)).toEqual(efforts);
  });

  it('gets the schema enforced', async () => {
    providers.scripts.gemini = { says: ['{"items":[1]}'] };
    await complete(start({ ...GEMINI, model: 'gemini-4-carbon' }), LIST, never);
    expect(providers.requests.gemini).toHaveLength(1);
    expect(providers.requests.gemini[0]!.body).toMatchObject({
      response_format: { type: 'json_schema' },
      reasoning_effort: 'medium',
    });
  });

  it.each([
    [400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', 'rejected the API key'],
    [400, 'FAILED_PRECONDITION', 'The free tier is not available in your country.', 'rejected the API key'],
    [402, 'RESOURCE_EXHAUSTED', 'Your Prepay credit balance is depleted.', 'no credit left'],
    [403, 'PERMISSION_DENIED', 'Your project has been denied access.', 'rejected the API key'],
    [429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.', 'rate limiting'],
    [503, 'UNAVAILABLE', 'The model is overloaded.', 'unavailable'],
  ])(
    'says %i %s: the reason is shown, and nobody asks again at once',
    async (status, code, message, reason) => {
      providers.scripts.gemini = { error: { status, code, message } };
      const llm = start({ ...GEMINI, backups: [DEEPSEEK] });
      const { error } = await llm.test();
      expect(error).toContain(reason);
      expect(error).toContain(message);
      expect(providers.requests.gemini).toHaveLength(1);
      for (let i = 0; i < 3; i++) expect((await complete(llm, QUESTION, never)).text).toBe('Hello');
      expect(providers.requests.gemini).toHaveLength(2);
    },
  );

  it('gives every text its own vector, also when a model makes one of the whole list', async () => {
    const texts = Array.from({ length: 11 }, (_, i) => 'x'.repeat(i + 1));
    for (const model of ['gemini-embedding-2', 'gemini-embedding-001']) {
      const llm = start({ ...GEMINI, embedding: { enabled: true, model, apiKey: GEMINI_KEY } });
      const vectors = (await llm.embed(texts))!;
      // The stand-in writes the length of the text into the first number.
      expect(vectors.map(([first, second]) => Math.round(first! / second!))).toEqual(
        texts.map((text) => text.length),
      );
    }
    const sent = providers.requests.gemini.map(({ body }) => `${body.model} ${[body.input].flat().length}`);
    expect(sent.filter((line) => line === 'gemini-embedding-001 11')).toHaveLength(1);
    expect(sent.filter((line) => line === 'gemini-embedding-2 1')).toHaveLength(11);
  });
});

describe('an empty answer', () => {
  const EMPTY = [
    ['nothing at all', { says: [], finish: 'stop' }],
    ['only blank space', { says: [' ', '   \n', '  '], finish: 'stop' }],
    ['nothing before the limit', { says: [], finish: 'length' }],
  ] as const;

  it.each(EMPTY)('of %s goes to the backup, is paid for, and is shown in the console', async (_, script) => {
    providers.scripts.deepSeek = { ...script, says: [...script.says] };
    const llm = start({ ...DEEPSEEK, backups: [GEMINI] });
    const answer = await complete(llm, QUESTION, never);
    expect(answer).toMatchObject({ text: 'Hello', tokensIn: 14, tokensOut: 52 });
    expect(llm.describe().failure?.error).toContain('The model returned an empty answer');
  });

  it('is passed on when no one else is left, and still shown in the console', async () => {
    providers.scripts.deepSeek = { says: [], finish: 'stop' };
    const llm = start(DEEPSEEK);
    expect(await complete(llm, QUESTION, never)).toMatchObject({ text: '', tokensIn: 7, tokensOut: 11 });
    expect(llm.describe().failure?.error).toBe('The model returned an empty answer');
  });

  it('because of a content filter says nothing about the next question', async () => {
    providers.scripts.deepSeek = { says: [], finish: 'content_filter' };
    const llm = start({ ...DEEPSEEK, backups: [GEMINI] });
    expect((await complete(llm, QUESTION, never)).text).toBe('Hello');
    expect(llm.describe().failure).toBeNull();
    providers.scripts.deepSeek = { says: ['From the first'] };
    expect((await complete(llm, QUESTION, never)).text).toBe('From the first');
  });

  it('is not made of an answer that begins with blank space', async () => {
    providers.scripts.deepSeek = { says: ['\n', 'We ', 'ship.'] };
    expect((await complete(start(DEEPSEEK), QUESTION, never)).text.trim()).toBe('We ship.');
  });
});
