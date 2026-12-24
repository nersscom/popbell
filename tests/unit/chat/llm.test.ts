import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config, Llm, LlmEvent } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { REASONING_ROOM } from '../../../src/server/llm/anthropic.ts';
import { type Timeouts, withRetry } from '../../../src/server/llm/http.ts';
import { createLlm, type LlmProgress } from '../../../src/server/llm/index.ts';
import { reasoning } from '../../../src/server/llm/openai.ts';
import { ThinkFilter } from '../../../src/server/llm/think.ts';
import type { LlmInput } from '../../../src/shared/api.ts';
import {
  anthropicEvents,
  type Handler,
  openAiChunks,
  sleep,
  startUpstream,
  writeInPieces,
} from './upstream.ts';

const KEY = 'sk-live-0123456789abcdef';
const NO_ENV: Pick<Config, 'secret' | 'llm' | 'backupLlms' | 'embedding' | 'prepLlm'> = {
  backupLlms: [],
  secret: new Uint8Array(32).fill(7),
  llm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
  embedding: { baseUrl: '', model: '', apiKey: '' },
  prepLlm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
};
const REQUEST = { system: 'Rules', messages: [{ role: 'user' as const, content: '你好' }], maxTokens: 300 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(handler: Handler, input: Partial<LlmInput> = {}, timeouts: Partial<Timeouts> = {}) {
  const upstream = await startUpstream(handler);
  cleanups.push(upstream.close);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const db = openDb(':memory:');
  const llm = createLlm({ db, config: NO_ENV, log, timeouts });
  llm.configure({ provider: 'openai', baseUrl: upstream.url, model: 'test-model', apiKey: KEY, ...input });
  return { upstream, llm, log, db };
}

async function collect(events: AsyncIterable<LlmEvent>) {
  let text = '';
  let end: Extract<LlmEvent, { type: 'end' }> | undefined;
  for await (const event of events) {
    if (event.type === 'text') text += event.text;
    else end = event;
  }
  return { text, end };
}

const never = () => new AbortController().signal;
/** As the chat calls it. */
const retrying = (llm: Llm) => withRetry(() => llm.stream(REQUEST, never()), never(), 5);

describe('OpenAI-compatible streaming', () => {
  it('survives cuts inside characters, JSON and line ends, CRLF and keep-alive comments', async () => {
    const answer = '支持 7 天无理由退货，运费“自理”。🙂\n- 第一步';
    const body = `: keep-alive\r\n\r\n${openAiChunks([{ role: 'assistant', content: null }, { content: answer.slice(0, 9) }, { content: answer.slice(9) }], 'stop', { prompt_tokens: 11, completion_tokens: 7 }).replaceAll('\n', '\r\n')}: ping\r\n\r\ndata: [DONE]\r\n\r\n`;
    for (const size of [1, 3, 7, 50]) {
      const { llm } = await setup((res) => writeInPieces(res, body, size));
      expect(await collect(llm.stream(REQUEST, never()))).toEqual({
        text: answer,
        end: { type: 'end', tokensIn: 11, tokensOut: 7, stopReason: 'end' },
      });
    }
  });

  it('estimates usage when the server reports none and needs no final blank line', async () => {
    const { llm } = await setup((res) =>
      writeInPieces(res, openAiChunks([{ content: '一二三四五六' }]).trimEnd(), 40),
    );
    const { end } = await collect(llm.stream(REQUEST, never()));
    expect(end!.tokensOut).toBe(6);
    expect(end!.tokensIn).toBeGreaterThan(0);
  });

  it('never passes on reasoning, in a separate field or in think tags split across deltas', async () => {
    const { llm } = await setup((res) =>
      writeInPieces(
        res,
        openAiChunks([
          { reasoning_content: 'hidden A' },
          { content: '<th' },
          { content: 'ink>hidden B</thi' },
          { content: 'nk>答案 a < b' },
          { content: ' 完' },
        ]),
        9,
      ),
    );
    expect((await collect(llm.stream(REQUEST, never()))).text).toBe('答案 a < b 完');
  });

  it('counts reasoning as it goes, so that a stopped answer can be charged', async () => {
    const thoughts = 'thinking about it '.repeat(40);
    for (const deltas of [
      [{ reasoning_content: thoughts }, { reasoning: thoughts }],
      [{ content: `<think>${thoughts}` }, { content: `${thoughts}</think>` }],
    ]) {
      const { llm } = await setup((res) =>
        writeInPieces(res, openAiChunks([...deltas, { content: '答案' }]), 200),
      );
      const events: LlmProgress[] = [];
      for await (const event of llm.stream(REQUEST, never())) if (event.type === 'text') events.push(event);
      expect(events.map((event) => event.text)).toEqual(['', '', '答案']);
      expect(events[0]!.tokensOut).toBeGreaterThan(100);
      expect(events[1]!.tokensOut).toBeGreaterThan(events[0]!.tokensOut! * 1.9);
    }
  });

  it('hides reasoning whose opening tag never arrives, for models known to do that', async () => {
    const reply = (deltas: object[], finish?: string) => (res: Parameters<Handler>[0]) =>
      writeInPieces(res, openAiChunks(deltas, finish), 30);
    const model = 'deepseek-r1:8b';
    const leaky = await setup(reply([{ content: 'hidden ' }, { content: 'x</think>\n答案' }]), { model });
    expect((await collect(leaky.llm.stream(REQUEST, never()))).text).toBe('\n答案');
    const cut = await setup(reply([{ content: 'hidden thoughts' }], 'length'), { model });
    expect((await collect(cut.llm.stream(REQUEST, never()))).text).toBe('');
    const plain = await setup(reply([{ content: '答案' }]), { model });
    expect((await collect(plain.llm.stream(REQUEST, never()))).text).toBe('答案');
  });

  it('retries once before the first token, then gives up', async () => {
    const { llm, upstream } = await setup((res, _req, call) => {
      if (call > 1) return writeInPieces(res, openAiChunks([{ content: 'ok' }]), 20);
      res.writeHead(429).end('{"error":{"message":"slow down"}}');
    });
    expect((await collect(retrying(llm))).text).toBe('ok');
    expect(upstream.requests).toHaveLength(2);

    const broken = await setup((res) => void res.writeHead(500).end('boom'));
    await expect(collect(retrying(broken.llm))).rejects.toMatchObject({ free: true });
    expect(broken.upstream.requests).toHaveLength(2);

    const denied = await setup((res) => void res.writeHead(401).end());
    await expect(collect(retrying(denied.llm))).rejects.toThrow('rejected the API key');
    expect(denied.upstream.requests).toHaveLength(1);
  });

  it('retries as well when a model broke off while it was still reasoning', async () => {
    const { llm, upstream } = await setup((res, _request, call) => {
      const reply = openAiChunks([{ reasoning_content: 'hm' }, { content: '答案' }]);
      return writeInPieces(res, call === 1 ? reply.slice(0, reply.indexOf('\n\n') + 2) : reply, 40);
    });
    expect((await collect(retrying(llm))).text).toBe('答案');
    expect(upstream.requests).toHaveLength(2);
  });

  it('does not wait out a long Retry-After while a visitor is waiting', async () => {
    const { llm, upstream } = await setup((res) => void res.writeHead(429, { 'retry-after': '60' }).end());
    await expect(collect(retrying(llm))).rejects.toThrow('rate limiting');
    expect(upstream.requests).toHaveLength(1);
  });

  it('does not restart an answer that was cut after its first token', async () => {
    const { llm, upstream } = await setup(async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n');
      await sleep(20);
      res.destroy();
    });
    let text = '';
    await expect(async () => {
      for await (const event of retrying(llm)) if (event.type === 'text') text += event.text;
    }).rejects.toMatchObject({ message: 'The model service closed the connection', free: false });
    expect(text).toBe('半句');
    expect(upstream.requests).toHaveLength(1);
  });

  it('treats an error inside the stream and a silent early end as failures', async () => {
    const failing = await setup((res) =>
      writeInPieces(res, 'data: {"error":{"message":"overloaded","code":"503"}}\n\n', 99),
    );
    await expect(collect(failing.llm.stream(REQUEST, never()))).rejects.toThrow('reported an error');
    const short = await setup((res) =>
      writeInPieces(res, 'data: {"choices":[{"delta":{"content":"x"}}]}\n\n', 99),
    );
    await expect(collect(short.llm.stream(REQUEST, never()))).rejects.toThrow('ended the answer early');
  });

  it('never leaks the key into errors, logs or a redirect target', async () => {
    const { llm, log } = await setup(
      (res) =>
        void res.writeHead(400).end(`{"error":{"message":"bad key ${KEY} for user\\n${'x'.repeat(900)}"}}`),
    );
    const error = await collect(llm.stream(REQUEST, never())).catch((e: Error) => e);
    expect((error as Error).message).toBe('The model service rejected the request');
    const logged = JSON.stringify(log.warn.mock.calls);
    expect(logged).toContain('bad key ***');
    expect(logged).not.toContain(KEY);
    expect(logged.length).toBeLessThan(500);
    const result = await llm.test();
    expect(JSON.stringify(result)).not.toContain(KEY);

    const elsewhere = await startUpstream((res) => void res.end());
    cleanups.push(elsewhere.close);
    const redirecting = await setup((res) => void res.writeHead(307, { location: elsewhere.url }).end());
    await expect(collect(redirecting.llm.stream(REQUEST, never()))).rejects.toThrow('redirects');
    expect(elsewhere.requests).toHaveLength(0);
  });

  it('stops waiting for a server that never answers, stalls, or only sends keep-alives', async () => {
    // Long enough for the request to arrive on a busy machine.
    const silent = await setup(() => {}, {}, { connectMs: 500 });
    await expect(collect(silent.llm.stream(REQUEST, never()))).rejects.toThrow('too long');
    expect(silent.upstream.requests).toHaveLength(1);

    const stalled = await setup(
      async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        while (!res.destroyed) {
          res.write(': keep-alive\n\n');
          await sleep(10);
        }
      },
      {},
      { idleMs: 60 },
    );
    await expect(collect(stalled.llm.stream(REQUEST, never()))).rejects.toThrow('too long');
  });

  it('closes the upstream connection on abort and when the consumer leaves', async () => {
    let closed = 0;
    const endless: Handler = async (res) => {
      res.on('close', () => closed++);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      while (!res.destroyed) {
        res.write('data: {"choices":[{"delta":{"content":"字"}}]}\n\n');
        await sleep(5);
      }
    };
    const { llm } = await setup(endless);
    const controller = new AbortController();
    await expect(async () => {
      for await (const _ of llm.stream(REQUEST, controller.signal)) controller.abort(new Error('stopped'));
    }).rejects.toThrow('stopped');
    for await (const _ of llm.stream(REQUEST, never())) break;
    await vi.waitFor(() => expect(closed).toBe(2));
  });

  it('turns reasoning off where it is on by default, by exact host only', () => {
    expect(reasoning('https://api.deepseek.com/v1', false)).toEqual({ thinking: { type: 'disabled' } });
    for (const host of ['dashscope', 'dashscope-intl', 'ws-1.cn-beijing.maas'])
      expect(reasoning(`https://${host}.aliyuncs.com/compatible-mode/v1`, false)).toEqual({
        enable_thinking: false,
      });
    expect(reasoning('http://localhost:11434/v1', false)).toEqual({ reasoning_effort: 'none' });
    for (const url of ['https://api.openai.com/v1', 'https://api.deepseek.com.evil.test/v1'])
      expect(reasoning(url, false)).toEqual({});
  });

  it('turns reasoning on in the words of each service', () => {
    expect(reasoning('https://api.deepseek.com/v1', true)).toEqual({ thinking: { type: 'enabled' } });
    expect(reasoning('https://dashscope.aliyuncs.com/compatible-mode/v1', true)).toEqual({
      enable_thinking: true,
    });
    for (const url of ['http://localhost:11434/v1', 'https://api.openai.com/v1'])
      expect(reasoning(url, true)).toEqual({ reasoning_effort: 'medium' });
    expect(reasoning('http://gpu.internal:8000/v1', true)).toEqual({ enable_thinking: true });
  });

  it('drops those fields for good when a model answers 400 to them', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fake = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.thinking) return new Response('{"error":{"message":"unknown field"}}', { status: 400 });
      return new Response(openAiChunks([{ content: '好的' }]), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    cleanups.push(() => fake.mockRestore());
    const { llm } = await setup(() => {}, { baseUrl: 'https://api.deepseek.com', model: 'old-model' });
    for (let i = 0; i < 2; i++) expect((await collect(llm.stream(REQUEST, never()))).text).toBe('好的');
    expect(bodies.map((body) => 'thinking' in body)).toEqual([true, false, false]);
  });

  it('cuts a runaway answer at the visible limit, although reasoning gets extra room', async () => {
    const { llm, upstream } = await setup((res) =>
      writeInPieces(res, openAiChunks(Array(400).fill({ content: '很长' })), 500),
    );
    const { text, end } = await collect(llm.stream({ ...REQUEST, maxTokens: 100 }, never()));
    expect(end!.stopReason).toBe('length');
    expect(text.length).toBeLessThan(130);
    expect(upstream.requests[0]!.body.max_tokens).toBeGreaterThan(1000);
  });
});

describe('Anthropic streaming', () => {
  it('sends a cached system prompt, reads text only and adds up cached input tokens', async () => {
    const { llm, upstream } = await setup(
      (res) => writeInPieces(res, anthropicEvents(['价格是', ' 99 元']), 11),
      { provider: 'anthropic', model: 'claude-haiku-5-5' },
    );
    expect(await collect(llm.stream(REQUEST, never()))).toEqual({
      text: '价格是 99 元',
      end: { type: 'end', tokensIn: 620, tokensOut: 42, stopReason: 'end' },
    });
    const { path, headers, body } = upstream.requests[0]!;
    expect(path).toBe('/v1/messages');
    expect(headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': '2026-10-21' });
    expect(body.system).toEqual([{ type: 'text', text: 'Rules', cache_control: { type: 'ephemeral' } }]);
    expect(body.output_config).toEqual({ effort: 'low' });
    for (const removed of ['temperature', 'top_p', 'top_k', 'thinking'])
      expect(body).not.toHaveProperty(removed);
  });

  it('reports the most a hidden reasoning can have cost, from its start', async () => {
    const { llm } = await setup((res) => writeInPieces(res, anthropicEvents(['99 元']), 50), {
      provider: 'anthropic',
      model: 'claude-opus-5-6',
    });
    const events: LlmProgress[] = [];
    for await (const event of llm.stream(REQUEST, never())) if (event.type === 'text') events.push(event);
    expect(events.map((event) => event.text)).toEqual(['', '99 元']);
    // Kept apart from what was seen, because an answer that is stopped early has not cost that much.
    expect(events.map((event) => event.hidden)).toEqual(Array(2).fill(REQUEST.maxTokens + REASONING_ROOM));
    expect(events.at(-1)!.tokensOut).toBeLessThan(10);
  });

  it('leaves out the effort setting for models that reject it', async () => {
    for (const [model, effort] of [
      ['claude-haiku-4-5', false],
      ['claude-sonnet-4-5-20250929', false],
      ['claude-opus-4-1', false],
      ['claude-sonnet-4-6', true],
      ['claude-opus-5-6', true],
      ['kimi-k2', false],
    ] as const) {
      const { llm, upstream } = await setup((res) => writeInPieces(res, anthropicEvents(['x']), 99), {
        provider: 'anthropic',
        model,
      });
      await collect(llm.stream(REQUEST, never()));
      expect('output_config' in upstream.requests[0]!.body, model).toBe(effort);
    }
  });

  it('retries an overload reported inside the stream and maps the stop reasons', async () => {
    const { llm, upstream } = await setup(
      (res, _req, call) =>
        call === 1
          ? writeInPieces(
              res,
              'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
              99,
            )
          : writeInPieces(res, anthropicEvents([], 'refusal'), 99),
      { provider: 'anthropic' },
    );
    expect((await collect(retrying(llm))).end!.stopReason).toBe('refusal');
    expect(upstream.requests).toHaveLength(2);
  });
});

describe('runtime configuration', () => {
  const ENV = {
    ...NO_ENV,
    llm: {
      provider: 'openai' as const,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      apiKey: 'env-key',
    },
  };
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  it('starts from the environment, stores changes encrypted and survives a restart', () => {
    const db = openDb(':memory:');
    const llm = createLlm({ db, config: ENV, log });
    expect(llm.ready).toBe(true);
    expect(llm.describe()).toMatchObject({ source: 'env', hasApiKey: true, model: 'deepseek-chat' });

    llm.configure({ provider: 'anthropic', apiKey: KEY });
    expect(db.prepare('SELECT value FROM kv').get()!.value).not.toContain(KEY);
    const restarted = createLlm({ db, config: ENV, log });
    expect(restarted.ready).toBe(true);
    expect(restarted.describe()).toMatchObject({
      source: 'db',
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-opus-5-6',
      hasApiKey: true,
    });
    expect(JSON.stringify(restarted.describe())).not.toContain(KEY);
  });

  it('keeps an omitted key for the same host only, and clears it on an empty string', () => {
    const llm = createLlm({ db: openDb(':memory:'), config: ENV, log });
    expect(llm.configure({ provider: 'openai', model: 'deepseek-reasoner' }).hasApiKey).toBe(true);
    expect(
      llm.configure({ provider: 'openai', model: 'x', baseUrl: 'https://attacker.example/v1' }).hasApiKey,
    ).toBe(false);
    llm.configure({ provider: 'openai', model: 'x', baseUrl: 'https://api.deepseek.com', apiKey: KEY });
    expect(llm.configure({ provider: 'openai', apiKey: '' }).hasApiKey).toBe(false);
  });

  it('keeps running without the key when it cannot be decrypted', () => {
    const db = openDb(':memory:');
    createLlm({ db, config: NO_ENV, log }).configure({ provider: 'anthropic', apiKey: KEY });
    const llm = createLlm({ db, config: { ...NO_ENV, secret: new Uint8Array(32).fill(8) }, log });
    expect(llm.ready).toBe(false);
  });

  it('rejects unusable input', () => {
    const llm = createLlm({ db: openDb(':memory:'), config: NO_ENV, log });
    expect(() => llm.configure({ provider: 'openai', baseUrl: 'http://x' })).toThrow('model name');
    expect(() => llm.configure({ provider: 'openai', model: 'm', baseUrl: 'file:///etc' })).toThrow('http');
    expect(llm.ready).toBe(false);
  });
});

describe('embeddings', () => {
  it('returns normalised vectors in input order, with the key of the same host', async () => {
    const { llm, upstream } = await setup(
      (res, { body }) => {
        const data = body.input.map((text: string, index: number) => ({
          index,
          embedding: [Number(text), 4],
        }));
        res.end(JSON.stringify({ data: data.reverse() }));
      },
      { embedding: { enabled: true, model: 'embed' } },
    );
    const vectors = await llm.embed(['3', ...Array(70).fill('0')]);
    expect(vectors).toHaveLength(71);
    expect([...vectors![0]!].map((v) => v.toFixed(2))).toEqual(['0.60', '0.80']);
    expect(upstream.requests).toHaveLength(2);
    expect(upstream.requests[0]!.path).toBe('/v1/embeddings');
    expect(upstream.requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it('is null without a model and fails on an incomplete result', async () => {
    const off = await setup(() => {});
    expect(await off.llm.embed(['a'])).toBeNull();
    const short = await setup((res) => void res.end('{"data":[]}'), {
      embedding: { enabled: true, model: 'e' },
    });
    await expect(short.llm.embed(['a'])).rejects.toThrow('incomplete');
  });
});

it('ThinkFilter gives the same result however the text is cut', () => {
  const text = 'a<thinking>x</thinking>b<think>y\n</think>c < d <th>e';
  for (let size = 1; size < text.length; size++) {
    const filter = new ThinkFilter();
    let out = '';
    for (let i = 0; i < text.length; i += size) out += filter.push(text.slice(i, i + size));
    expect(out + filter.end(true)).toBe('abc < d <th>e');
  }
});
