import { afterEach, describe, expect, it, vi } from 'vitest';
import { startMockLlm } from '../../../scripts/mock-llm.mjs';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { complete } from '../../../src/server/llm/complete.ts';
import { eyeTest } from '../../../src/server/llm/eyetest.ts';
import { LlmError, postJson } from '../../../src/server/llm/http.ts';
import { createLlm } from '../../../src/server/llm/index.ts';
import type { LlmInput } from '../../../src/shared/api.ts';
import { type Handler, openAiChunks, startUpstream, writeInPieces } from '../chat/upstream.ts';
import { httpError, testConfig } from '../core/helpers.ts';

const KEY = 'sk-live-0123456789abcdef';
const PREP_KEY = 'sk-prep-0123456789abcdef';
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const start = (db: Db = openDb(':memory:'), over: Parameters<typeof testConfig>[0] = {}) =>
  createLlm({ db, config: testConfig(over), log });

const ANSWERS: LlmInput = {
  provider: 'openai',
  baseUrl: 'https://api.deepseek.com',
  model: 'fast',
  apiKey: KEY,
};

/** A service that says which model was asked, with which key. */
async function service(handler?: Handler) {
  const upstream = await startUpstream(
    handler ?? ((res, { body }) => writeInPieces(res, openAiChunks([{ content: body.model }]), 50)),
  );
  cleanups.push(upstream.close);
  return upstream;
}

async function askedBy(llm: ReturnType<typeof start>, use?: 'answers' | 'prep') {
  const request = { system: '', messages: [{ role: 'user' as const, content: 'x' }], maxTokens: 9, use };
  return (await complete(llm, request, new AbortController().signal)).text;
}

describe('the prep model', () => {
  it('is the answering model until a separate one is set, and again after that is removed', async () => {
    const upstream = await service();
    const llm = start();
    llm.configure({ ...ANSWERS, baseUrl: upstream.url });
    expect(llm.describe().prep).toEqual({
      separate: false,
      provider: 'openai',
      baseUrl: upstream.url,
      model: 'fast',
      hasApiKey: true,
      images: null,
    });
    expect(await askedBy(llm, 'prep')).toBe('fast');

    llm.configure({ provider: 'openai', prep: { separate: true, provider: 'openai', model: 'strong' } });
    expect(await askedBy(llm, 'prep').catch(() => 'elsewhere')).toBe('elsewhere');
    llm.configure({ provider: 'openai', prep: { separate: true, baseUrl: upstream.url } });
    expect(await askedBy(llm, 'prep')).toBe('strong');
    expect(await askedBy(llm)).toBe('fast');
    // The same service needs its key only once.
    expect(upstream.requests.at(-2)!.headers.authorization).toBe(`Bearer ${KEY}`);

    llm.configure({ provider: 'openai', prep: { separate: false } });
    expect(await askedBy(llm, 'prep')).toBe('fast');
  });

  it('is stored encrypted, survives a restart and changes of the answering model', () => {
    const db = openDb(':memory:');
    const llm = start(db);
    llm.configure({
      ...ANSWERS,
      prep: { separate: true, provider: 'anthropic', model: 'claude-opus-5-6', apiKey: PREP_KEY },
    });
    llm.configure({ provider: 'none' });
    expect(JSON.stringify(db.prepare('SELECT * FROM kv').all())).not.toContain('sk-');
    const restarted = start(db);
    expect(restarted.ready).toBe(false);
    expect(restarted.describe().prep).toEqual({
      separate: true,
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-opus-5-6',
      hasApiKey: true,
      images: null,
    });
    // Nothing of a removed service stays behind.
    restarted.configure({ provider: 'none', prep: { separate: false } });
    restarted.configure({ provider: 'none', prep: { separate: true, provider: 'anthropic' } });
    expect(restarted.describe().prep.hasApiKey).toBe(false);
  });

  it('refuses a key that was pasted with a line break, and never shows one', async () => {
    const llm = start();
    expect(() => llm.configure({ ...ANSWERS, apiKey: 'sk-first-half\nsecond-half' })).toThrow(/line break/);
    expect(llm.configure({ ...ANSWERS, apiKey: ` ${KEY}\n` }).hasApiKey).toBe(true);
    // From the environment, or stored by an earlier release.
    const apiKey = 'sk-first-half\nsecond-half';
    const request = {
      url: 'http://127.0.0.1:9/',
      headers: { authorization: `Bearer ${apiKey}` },
      body: {},
      apiKey,
    };
    const error = (await postJson(request, 5_000).catch((err) => err)) as LlmError;
    expect(error).toBeInstanceOf(LlmError);
    expect(error.detail).not.toMatch(/half/);
  });

  it('never sends a key to another host', () => {
    const llm = start();
    const prep = (change: Partial<NonNullable<LlmInput['prep']>>) =>
      llm.configure({ provider: 'openai', prep: { separate: true, provider: 'openai', ...change } }).prep;
    llm.configure(ANSWERS);
    expect(prep({ model: 'm', baseUrl: 'https://attacker.example/v1' }).hasApiKey).toBe(false);
    expect(prep({ baseUrl: 'https://api.example.com/v1', apiKey: PREP_KEY }).hasApiKey).toBe(true);
    expect(prep({ model: 'other' }).hasApiKey).toBe(true);
    expect(prep({ baseUrl: 'https://api.example.com/v2' }).hasApiKey).toBe(true);
    expect(prep({ apiKey: '' }).hasApiKey).toBe(false);
    expect(prep({ apiKey: PREP_KEY }).hasApiKey).toBe(true);
    expect(prep({ baseUrl: 'https://attacker.example/v1' }).hasApiKey).toBe(false);
  });

  it('rejects unusable input and keeps what was set', () => {
    const llm = start();
    llm.configure(ANSWERS);
    const before = llm.describe();
    for (const prep of [
      { separate: true },
      { separate: true, provider: 'none' as const },
      { separate: true, provider: 'openai' as const },
      { separate: true, provider: 'openai' as const, model: 'm', baseUrl: 'file:///etc/passwd' },
    ]) {
      expect(httpError(() => llm.configure({ ...ANSWERS, model: 'new', prep })).status).toBe(400);
    }
    expect(llm.describe()).toEqual(before);
  });

  it('keeps settings of version 0.1.0, which knew no prep model', async () => {
    const db = openDb(':memory:');
    start(db).configure({ ...ANSWERS, embedding: { enabled: true, model: 'e' } });
    const { prep: _, ...old } = JSON.parse(db.prepare('SELECT value FROM kv').get()!.value as string);
    db.prepare('UPDATE kv SET value = ?').run(JSON.stringify(old));

    const llm = start(db);
    expect(llm.describe()).toMatchObject({
      source: 'db',
      model: 'fast',
      hasApiKey: true,
      embedding: { enabled: true, model: 'e' },
      prep: { separate: false, model: 'fast', images: null },
    });
    // It may come from the environment instead, and an unrelated change keeps that.
    const prepLlm = {
      provider: 'openai' as const,
      baseUrl: 'https://a.example',
      model: 'big',
      apiKey: 'env',
    };
    const upgraded = start(db, { prepLlm });
    expect(upgraded.configure({ provider: 'openai', model: 'faster' }).prep).toMatchObject({
      separate: true,
      model: 'big',
      hasApiKey: true,
    });
    expect(db.prepare('SELECT value FROM kv').get()!.value).not.toContain(PREP_KEY);
  });

  it('comes from the environment without any saved settings', async () => {
    const upstream = await service();
    const prepLlm = { provider: 'openai' as const, baseUrl: upstream.url, model: 'big', apiKey: PREP_KEY };
    const llm = start(undefined, { prepLlm });
    expect(llm.ready).toBe(false);
    expect(llm.describe()).toMatchObject({ source: 'env', provider: 'none', prep: { separate: true } });
    expect(await askedBy(llm, 'prep')).toBe('big');
    expect(upstream.requests[0]!.headers.authorization).toBe(`Bearer ${PREP_KEY}`);
    await expect(askedBy(llm)).rejects.toThrow('No model is configured');
  });
});

describe('testing the prep model', () => {
  async function withMock(model: string, provider: 'openai' | 'anthropic' = 'openai') {
    const mock = await startMockLlm();
    cleanups.push(mock.close);
    const db = openDb(':memory:');
    const llm = start(db);
    llm.configure({
      ...ANSWERS,
      prep: { separate: true, provider, baseUrl: mock.url, model, apiKey: PREP_KEY },
    });
    return { mock, db, llm };
  }

  it.each(['openai', 'anthropic'] as const)('finds out over %s that it sees pictures', async (provider) => {
    const { llm, db } = await withMock('mock', provider);
    for (let i = 0; i < 5; i++)
      expect(await llm.test({ use: 'prep' })).toMatchObject({ ok: true, sample: 'OK', images: true });
    expect(llm.describe().prep.images).toBe(true);
    expect(start(db).describe().prep.images).toBe(true);
    // Another model has to show it again.
    const other = { separate: true, model: 'mock-2' };
    expect(llm.configure({ provider: 'openai', prep: other }).prep.images).toBeNull();
    expect(llm.configure({ provider: 'openai', prep: { separate: false } }).prep.images).toBeNull();
  });

  it('finds out that it does not, by a refusal or by a wrong answer', async () => {
    const blind = await withMock('mock-blind');
    expect(await blind.llm.test({ use: 'prep' })).toMatchObject({ ok: true, images: false });
    expect(blind.llm.describe().prep.images).toBe(false);

    const guessing = await service((res) =>
      writeInPieces(res, openAiChunks([{ content: 'Red, green, blue or yellow' }]), 50),
    );
    const llm = start();
    llm.configure({ ...ANSWERS, baseUrl: guessing.url });
    expect(await llm.test({ use: 'prep' })).toMatchObject({ ok: true, images: false });
  });

  it('leaves the question open after a passing failure, except when that is about pictures', async () => {
    let message = 'overloaded';
    const flaky = await service((res, { body }) =>
      typeof body.messages[1].content === 'string'
        ? writeInPieces(res, openAiChunks([{ content: 'OK' }]), 50)
        : void res.writeHead(500).end(JSON.stringify({ error: { message } })),
    );
    const llm = start();
    llm.configure({ ...ANSWERS, baseUrl: flaky.url });
    const result = await llm.test({ use: 'prep' });
    expect(result.ok).toBe(true);
    expect(result.images).toBeUndefined();
    expect(llm.describe().prep.images).toBeNull();
    message = 'image input is not supported, you may need to provide the mmproj';
    expect((await llm.test({ use: 'prep' })).images).toBe(false);
  });

  it('saves no settings, so that the environment stays in charge', async () => {
    const mock = await startMockLlm();
    cleanups.push(mock.close);
    const db = openDb(':memory:');
    const llm = start(db, { llm: { provider: 'openai', baseUrl: mock.url, model: 'mock', apiKey: '' } });
    await llm.test({ use: 'prep' });
    expect(start(db).describe()).toMatchObject({ source: 'none', prep: { images: null } });
    expect(llm.describe()).toMatchObject({ source: 'env', prep: { images: true } });
  });

  it('reports a failure without the key, and asks for a model when there is none', async () => {
    const denied = await service((res) => void res.writeHead(401).end(`no access with ${PREP_KEY}`));
    const llm = start();
    expect(await llm.test({ use: 'prep' })).toEqual({ ok: false, error: 'No model is configured' });
    llm.configure({
      provider: 'none',
      prep: { separate: true, provider: 'openai', baseUrl: denied.url, model: 'm', apiKey: PREP_KEY },
    });
    const result = await llm.test({ use: 'prep' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('rejected the API key');
    expect(JSON.stringify(result)).not.toContain(PREP_KEY);
  });

  it('tests the answering model as before', async () => {
    const { llm, mock } = await withMock('mock');
    llm.configure({ provider: 'openai', baseUrl: mock.url, model: 'mock' });
    const before = mock.requests.length;
    expect(await llm.test()).not.toHaveProperty('images');
    expect(mock.requests).toHaveLength(before + 1);
  });
});

describe('the eye test', () => {
  const zh: Record<string, string> = { red: '红色', green: '绿色', blue: '蓝色', yellow: '黄色' };

  it('accepts the two colours in order, in both languages, and nothing else', () => {
    for (let n = 0; n < 12; n++) {
      const numbers = [Math.floor(n / 3) / 4 + 0.01, (n % 3) / 3 + 0.01];
      const { passed, picture, question } = eyeTest(() => numbers.shift()!);
      expect(Buffer.from(picture).subarray(1, 4).toString()).toBe('PNG');
      const names = question.match(/red|green|blue|yellow/g)!;
      const [left, right] = names
        .flatMap((a) => names.map((b) => [a, b]))
        .find(([a, b]) => passed(`${a} ${b}`))!;
      expect(left).not.toBe(right);
      expect(passed(`The left half is **${left}**, the right half is ${right!.toUpperCase()}.`)).toBe(true);
      expect(passed(`左边是${zh[left!]}，右边是${zh[right!]}。`)).toBe(true);
      for (const wrong of [`${right}, ${left}`, left!, names.join(', '), 'I cannot see images.', ''])
        expect(passed(wrong), wrong).toBe(false);
    }
  });
});
