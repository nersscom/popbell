import { afterEach, describe, expect, it, vi } from 'vitest';
import { startMockLlm } from '../../../scripts/mock-llm.mjs';
import type { Llm, LlmPart, LlmRequest } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { REASONING_ROOM, reasoningRoom } from '../../../src/server/llm/anthropic.ts';
import { complete, readJsonAnswer } from '../../../src/server/llm/complete.ts';
import type { Timeouts } from '../../../src/server/llm/http.ts';
import { createLlm, type LlmProgress } from '../../../src/server/llm/index.ts';
import { promptTokens } from '../../../src/server/llm/tokens.ts';
import type { LlmInput } from '../../../src/shared/api.ts';
import {
  anthropicEvents,
  type Handler,
  openAiChunks,
  startUpstream,
  writeInPieces,
} from '../chat/upstream.ts';
import { testConfig } from '../core/helpers.ts';

const THINKING_ROOM = reasoningRoom({ think: true });
const SHAPE = {
  name: 'faqs',
  schema: {
    type: 'object',
    properties: { items: { type: 'array', items: { type: 'string' }, maxItems: 3 } },
    required: ['items'],
    additionalProperties: false,
  },
};
const PLAIN: LlmRequest = { system: 'Rules', messages: [{ role: 'user', content: 'Go' }], maxTokens: 500 };
const PREP: LlmRequest = { ...PLAIN, use: 'prep', think: true, json: SHAPE };
const PICTURE: LlmPart[] = [
  { type: 'image', mime: 'image/webp', data: new Uint8Array([9, 1, 2, 3]).subarray(1) },
  { type: 'text', text: 'What is this?' },
];

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

let models = 0;
/** What a model accepted is remembered by name, so every test uses a new one. */
async function setup(handler: Handler, input: Partial<LlmInput> = {}, timeouts: Partial<Timeouts> = {}) {
  const upstream = await startUpstream(handler);
  cleanups.push(upstream.close);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const llm = createLlm({ db: openDb(':memory:'), config: testConfig(), log, timeouts });
  llm.configure({
    provider: 'openai',
    baseUrl: upstream.url,
    model: `model-${models++}`,
    apiKey: 'k',
    ...input,
  });
  return { upstream, llm };
}

const run = (llm: Llm, request: LlmRequest) => complete(llm, request, new AbortController().signal);
const refuse = (res: Parameters<Handler>[0], message: string, status = 400) =>
  void res.writeHead(status).end(JSON.stringify({ error: { message } }));
const ANSWER = '{"items":["a"]}';
const openAiAnswer: Handler = (res) => writeInPieces(res, openAiChunks([{ content: ANSWER }]), 30);
const claudeAnswer: Handler = (res) => writeInPieces(res, anthropicEvents([ANSWER]), 60);

describe('what a failed request costs', () => {
  const failure = (llm: Llm) => run(llm, PLAIN).catch((err) => err);

  it.each([
    [400, true],
    [401, true],
    [429, true],
    [500, true],
    [501, true],
    [503, true],
    [529, true],
    [502, false],
    [504, false],
    [524, false],
  ])('is nothing after %i: %s', async (status, free) => {
    const { llm } = await setup((res) => refuse(res, 'no', status));
    expect(await failure(llm)).toMatchObject({ status, free });
  });

  it('is unknown when the connection breaks or stays silent after the request was sent', async () => {
    const broken = await setup((res) => void res.destroy());
    expect(await failure(broken.llm)).toMatchObject({ retryable: true, free: false });
    const silent = await setup(() => {}, {}, { connectMs: 40 });
    expect(await failure(silent.llm)).toMatchObject({ free: false });
  });

  it('is nothing when there was no connection', async () => {
    const { llm, upstream } = await setup(openAiAnswer);
    await upstream.close();
    expect(await failure(llm)).toMatchObject({
      message: 'The model service could not be reached',
      free: true,
    });
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause }));
    cleanups.push(() => fetch.mockRestore());
    expect(await failure(llm)).toMatchObject({ detail: 'getaddrinfo ENOTFOUND', free: true });
  });
});

describe('OpenAI-compatible requests', () => {
  it('asks for enforced JSON and reasoning, with room for it, and repeats the shape in words', async () => {
    const { llm, upstream } = await setup(openAiAnswer);
    expect((await run(llm, PREP)).text).toBe(ANSWER);
    const { body } = upstream.requests[0]!;
    expect(body).toMatchObject({
      max_tokens: 500 + THINKING_ROOM,
      enable_thinking: true,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'faqs', strict: true, schema: SHAPE.schema },
      },
    });
    // Some services accept a schema and ignore it.
    expect(body.messages[0].content).toMatch(/^Rules\n\n.*JSON/);
    expect(body.messages[0].content).toContain(JSON.stringify(SHAPE.schema));
  });

  it('adds nothing to a plain request', async () => {
    const { llm, upstream } = await setup(openAiAnswer);
    await run(llm, PLAIN);
    const { model, ...rest } = upstream.requests[0]!.body;
    expect(rest).toEqual({
      max_tokens: 500 + REASONING_ROOM,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: 'system', content: 'Rules' }, ...PLAIN.messages],
    });
  });

  it('asks for the likeliest words where figures are copied, and does without where that is refused', async () => {
    const { llm, upstream } = await setup((res, request, call) =>
      request.body.temperature === undefined
        ? openAiAnswer(res, request, call)
        : refuse(res, 'temperature is not supported with this model'),
    );
    const exact = { ...PLAIN, exact: true };
    expect((await run(llm, exact)).text).toBe(ANSWER);
    expect((await run(llm, exact)).text).toBe(ANSWER);
    // The second question no longer tries.
    expect(upstream.requests.map(({ body }) => body.temperature)).toEqual([0, undefined, undefined]);
  });

  it('sends pictures as data URLs', async () => {
    const { llm, upstream } = await setup(openAiAnswer);
    await run(llm, { ...PLAIN, messages: [{ role: 'user', content: PICTURE }] });
    expect(upstream.requests[0]!.body.messages[1].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/webp;base64,AQID' } },
      { type: 'text', text: 'What is this?' },
    ]);
  });

  it.each([400, 422])('steps down when a model answers %i, and remembers what worked', async (status) => {
    const { llm, upstream } = await setup((res, request, call) => {
      const { response_format: format, enable_thinking: thinks } = request.body;
      if (format || thinks) return refuse(res, 'unknown field', status);
      return openAiAnswer(res, request, call);
    });
    for (let i = 0; i < 2; i++) expect((await run(llm, PREP)).text).toBe(ANSWER);
    const asked = upstream.requests.map(({ body }) => [
      body.response_format?.type ?? 'text',
      'enable_thinking' in body,
    ]);
    expect(asked).toEqual([
      ['json_schema', true],
      ['json_object', true],
      ['text', true],
      ['json_schema', false],
      ['json_object', false],
      ['text', false],
      ['text', false],
    ]);
    // Without a schema there is nothing to learn from that, and nothing is lost.
    await run(llm, { ...PREP, json: undefined });
    expect(upstream.requests[7]!.body.enable_thinking).toBe(true);
  });

  it('keeps reasoning where only the schema is unknown, and the schema where only reasoning is', async () => {
    const noSchema = await setup((res, request, call) =>
      request.body.response_format?.type === 'json_schema'
        ? refuse(res, 'This response_format type is unavailable now')
        : openAiAnswer(res, request, call),
    );
    await run(noSchema.llm, PREP);
    expect(noSchema.upstream.requests.at(-1)!.body).toMatchObject({
      response_format: { type: 'json_object' },
      enable_thinking: true,
    });
    const noReasoning = await setup((res, request, call) =>
      request.body.enable_thinking ? refuse(res, 'extra field') : openAiAnswer(res, request, call),
    );
    await run(noReasoning.llm, PREP);
    expect(noReasoning.upstream.requests.at(-1)!.body.response_format.type).toBe('json_schema');
  });

  it('learns nothing from a request that is refused for its content', async () => {
    const { llm, upstream } = await setup((res, request, call) =>
      request.body.messages[1].content === 'bad'
        ? refuse(res, 'inappropriate content')
        : openAiAnswer(res, request, call),
    );
    const bad = { ...PREP, messages: [{ role: 'user' as const, content: 'bad' }] };
    await expect(run(llm, bad)).rejects.toMatchObject({ detail: '400 inappropriate content', free: true });
    const before = upstream.requests.length;
    await run(llm, PREP);
    expect(upstream.requests).toHaveLength(before + 1);
    expect(upstream.requests.at(-1)!.body).toMatchObject({ enable_thinking: true, response_format: {} });
    // Nor does a later refusal take away what has worked before.
    await expect(run(llm, bad)).rejects.toThrow();
    await run(llm, PREP);
    expect(upstream.requests.at(-1)!.body.enable_thinking).toBe(true);
  });

  it('leaves less room for reasoning in a small context, instead of giving up', async () => {
    const { llm, upstream } = await setup((res, request, call) =>
      request.body.max_tokens > 8000
        ? refuse(
            res,
            "This model's maximum context length is 8192 tokens. However, you requested 16700 tokens",
          )
        : openAiAnswer(res, request, call),
    );
    await run(llm, PREP);
    expect(upstream.requests).toHaveLength(2);
    expect(upstream.requests[1]!.body).toMatchObject({
      max_tokens: 500 + REASONING_ROOM,
      enable_thinking: true,
      response_format: { type: 'json_schema' },
    });
  });

  it('does not try again after other failures', async () => {
    const { llm, upstream } = await setup((res) => refuse(res, 'no', 401));
    await expect(run(llm, PREP)).rejects.toThrow('rejected the API key');
    expect(upstream.requests).toHaveLength(1);
  });

  it('drops reasoning that arrives without its opening tag, and keeps an answer without any', async () => {
    const leaky = await setup((res) =>
      writeInPieces(res, openAiChunks([{ content: 'Let me see.' }, { content: `</think>${ANSWER}` }]), 40),
    );
    expect((await run(leaky.llm, PREP)).text).toBe(ANSWER);
    const plain = await setup(openAiAnswer);
    expect((await run(plain.llm, PREP)).text).toBe(ANSWER);
  });

  it('counts long reasoning as it goes, and the most it can be where it is hidden', async () => {
    const thoughts = 'one step after another '.repeat(500);
    const { llm } = await setup((res) =>
      writeInPieces(res, openAiChunks([{ reasoning_content: thoughts }, { content: ANSWER }]), 900),
    );
    const events: LlmProgress[] = [];
    for await (const event of llm.stream(PREP, new AbortController().signal))
      if (event.type === 'text') events.push(event);
    expect(events[0]).toMatchObject({ text: '', hidden: 0 });
    expect(events[0]!.tokensOut).toBeGreaterThan(2500);

    const claude = await setup(claudeAnswer, { provider: 'anthropic', model: 'claude-opus-5-6' });
    const first = (await claude.llm.stream(PREP, new AbortController().signal)[Symbol.asyncIterator]().next())
      .value as LlmProgress;
    expect(first.hidden).toBe(PREP.maxTokens + THINKING_ROOM);
  });

  it('lets a long Chinese answer finish in prep, because the estimate runs high', async () => {
    const reply: Handler = (res) =>
      writeInPieces(res, openAiChunks(Array(75).fill({ content: '十个汉字十个汉字十个' })), 2000);
    const { llm } = await setup(reply);
    expect(await run(llm, { ...PLAIN, use: 'prep' })).toMatchObject({ stopReason: 'end' });
    expect(await run(llm, PLAIN)).toMatchObject({ stopReason: 'length' });
    // A model that never ends is stopped all the same.
    expect(await run(llm, { ...PLAIN, use: 'prep', maxTokens: 200 })).toMatchObject({ stopReason: 'length' });
  });
});

describe('Claude requests', () => {
  const claude = (model: string) => ({ provider: 'anthropic' as const, model });

  it('enforces JSON and thinks deeper, without the limits that it refuses in a schema', async () => {
    const { llm, upstream } = await setup(claudeAnswer, claude('claude-opus-5-6'));
    await run(llm, { ...PREP, messages: [{ role: 'user', content: PICTURE }] });
    const { body } = upstream.requests[0]!;
    expect(body).toMatchObject({
      max_tokens: 500 + THINKING_ROOM,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
      system: [{ text: 'Rules' }],
    });
    expect(body.output_config.format.schema).toEqual({
      ...SHAPE.schema,
      properties: { items: { type: 'array', items: { type: 'string' }, description: '(maxItems: 3)' } },
    });
    expect(body.messages[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AQID' } },
      { type: 'text', text: 'What is this?' },
    ]);
  });

  it('keeps a property that is named like a limit', async () => {
    const { llm, upstream } = await setup(claudeAnswer, claude('claude-sonnet-5-6'));
    const schema = { type: 'object', properties: { maximum: { type: 'integer', minimum: 1 } } };
    await run(llm, { ...PLAIN, json: { name: 'limits', schema } });
    expect(upstream.requests[0]!.body.output_config).toEqual({
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { maximum: { type: 'integer', description: '(minimum: 1)' } },
        },
      },
    });
  });

  it('steps down to a request that every model takes', async () => {
    const { llm, upstream } = await setup((res, request, call) => {
      const { thinking, output_config: output } = request.body;
      if (thinking || output?.format) return refuse(res, 'not supported');
      return claudeAnswer(res, request, call);
    }, claude('claude-opus-4-5'));
    expect((await run(llm, PREP)).text).toBe(ANSWER);
    expect(upstream.requests).toHaveLength(4);
    const { body } = upstream.requests[3]!;
    expect(body.output_config).toEqual({ effort: 'low' });
    expect(body.system[0].text).toContain(JSON.stringify(SHAPE.schema));
  });

  it('asks other models behind this protocol in words only', async () => {
    const { llm, upstream } = await setup(claudeAnswer, claude('kimi-k3'));
    await run(llm, PREP);
    const { body } = upstream.requests[0]!;
    expect(body).not.toHaveProperty('output_config');
    expect(body).not.toHaveProperty('thinking');
    expect(body.system[0].text).toContain('JSON Schema');
  });

  it('does not pass off JSON that broke its schema as complete', async () => {
    const { llm } = await setup(
      (res) => writeInPieces(res, anthropicEvents(['{"items":['], 'schema_enforcement_failed'), 60),
      claude('claude-opus-5-6'),
    );
    expect((await run(llm, PREP)).stopReason).toBe('other');
  });
});

describe('prep requests', () => {
  it('wait longer than a visitor would', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    cleanups.push(() => vi.useRealTimers());
    const { llm, upstream } = await setup(() => {});
    const outcomes: string[] = [];
    const watch = (name: string, request: LlmRequest) =>
      run(llm, request).catch((err: Error) => outcomes.push(`${name}: ${err.message}`));
    const both = [watch('answers', PLAIN), watch('prep', { ...PLAIN, use: 'prep' })];
    while (upstream.requests.length < 2) await new Promise(setImmediate);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcomes).toEqual(['answers: The model service took too long to answer']);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(both);
    expect(outcomes).toHaveLength(2);
  });

  it('reserve what the pictures and the shape cost', () => {
    const words = promptTokens(PLAIN);
    expect(promptTokens({ ...PLAIN, json: SHAPE })).toBeGreaterThan(words + 40);
    expect(promptTokens({ ...PLAIN, messages: [{ role: 'user', content: PICTURE }] })).toBeGreaterThan(2000);
    expect(reasoningRoom(PLAIN)).toBe(REASONING_ROOM);
    expect(THINKING_ROOM).toBeGreaterThan(REASONING_ROOM);
  });
});

describe('the mock model', () => {
  it.each(['openai', 'anthropic'] as const)('reasons and answers in JSON over %s', async (provider) => {
    const mock = await startMockLlm();
    cleanups.push(mock.close);
    for (const model of ['mock', 'claude-mock', 'mock-plain', 'claude-mock-plain']) {
      const { llm } = await setup(() => {}, { provider, baseUrl: mock.url, model });
      const { text, stopReason } = await run(llm, PREP);
      expect(stopReason, model).toBe('end');
      if (!model.endsWith('plain') && (provider === 'openai' || model.startsWith('claude')))
        expect(readJsonAnswer(text), model).toBeTypeOf('object');
    }
  });

  it('is not charged for the bytes of a picture', async () => {
    const mock = await startMockLlm();
    cleanups.push(mock.close);
    const { llm } = await setup(() => {}, { baseUrl: mock.url, model: 'mock' });
    const content: LlmPart[] = [
      { type: 'image', mime: 'image/jpeg', data: new Uint8Array(300_000) },
      { type: 'text', text: 'Read it' },
    ];
    const { tokensIn, text } = await run(llm, { ...PLAIN, messages: [{ role: 'user', content }] });
    expect(tokensIn).toBeLessThan(1000);
    expect(text).not.toBe('');
  });
});
