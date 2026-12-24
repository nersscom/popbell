import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpError, Services } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { LlmError } from '../../../src/server/llm/http.ts';
import { createLlm } from '../../../src/server/llm/index.ts';
import { reasoning } from '../../../src/server/llm/openai.ts';
import { llmRoutes } from '../../../src/server/routes/admin-llm.ts';
import type { LlmInput } from '../../../src/shared/api.ts';
import { type Handler, openAiChunks, startUpstream, writeInPieces } from '../chat/upstream.ts';
import { testConfig } from '../core/helpers.ts';

const KEY = 'sk-live-0123456789abcdef';
const OTHER_KEY = 'sk-other-0123456789abcdef';
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const USAGE = { prompt_tokens: 100, completion_tokens: 7 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const says =
  (text: string): Handler =>
  (res) =>
    writeInPieces(res, openAiChunks([{ content: text }], 'stop', USAGE), 50);
const refuses =
  (status: number): Handler =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end('{"error":{"message":"No"}}');
  };
/** Takes the request and never says a word. */
const hangs: Handler = (res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
};

async function service(first: Handler) {
  let handler = first;
  const upstream = await startUpstream((...args) => handler(...args));
  cleanups.push(upstream.close);
  return Object.assign(upstream, { now: (next: Handler) => (handler = next) });
}
type Upstream = Awaited<ReturnType<typeof service>>;

function start(
  services: Upstream[],
  // A busy test machine can take a while to pass on an error.
  { patienceMs = 5_000, ...over }: Partial<LlmInput> & { patienceMs?: number } = {},
) {
  const db = openDb(':memory:');
  const llm = createLlm({ db, config: testConfig(), log, patienceMs });
  const [answers, ...backups] = services.map(({ url }, i) => ({
    provider: 'openai' as const,
    baseUrl: url,
    model: `model-${i}`,
    apiKey: `${KEY}-${i}`,
  }));
  llm.configure({ ...answers!, backups, ...over });
  const events = () => db.prepare('SELECT type, data FROM events ORDER BY seq').all();
  return Object.assign(llm, { events });
}

const REQUEST = { system: 'Rules', messages: [{ role: 'user' as const, content: 'Hello?' }], maxTokens: 300 };

async function answerOf(
  llm: Pick<ReturnType<typeof start>, 'stream'>,
  use?: 'prep',
  signal = new AbortController().signal,
) {
  let text = '';
  let tokensIn = 0;
  for await (const event of llm.stream({ ...REQUEST, use }, signal)) {
    if (event.type === 'text') text += event.text;
    else tokensIn = event.tokensIn;
  }
  return { text, tokensIn };
}

describe('a backup model', () => {
  it.each([401, 402, 404, 429, 500, 503])('answers when the first one says %i', async (status) => {
    const main = await service(refuses(status));
    const llm = start([main, await service(says('from the backup'))]);
    expect(await answerOf(llm)).toEqual({ text: 'from the backup', tokensIn: 100 });
    expect(llm.describe()).toMatchObject({
      failure: { error: expect.stringContaining(String(status)) },
      backups: [{ failure: null }],
    });
  });

  it('answers when nobody is there', async () => {
    const gone = await startUpstream(says('x'));
    await gone.close();
    const llm = start([{ ...gone, now: () => hangs }, await service(says('from the backup'))]);
    expect(await answerOf(llm)).toEqual({ text: 'from the backup', tokensIn: 100 });
  });

  it('takes over from one that never begins, and counts what that one may have cost', async () => {
    const main = await service(hangs);
    const llm = start([main, await service(says('from the backup'))], { patienceMs: 100 });
    const { text, tokensIn } = await answerOf(llm);
    expect(text).toBe('from the backup');
    expect(tokensIn).toBeGreaterThan(100);
    expect(llm.describe().failure?.error).toContain('too long');
  });

  it('gives a model without a backup all the time it needs', async () => {
    const slow = await service(async (res, request, call) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await says('late')(res, request, call);
    });
    expect((await answerOf(start([slow], { patienceMs: 100 }))).text).toBe('late');
    // The last one in the row as well.
    const both = start([await service(refuses(500)), slow], { patienceMs: 100 });
    expect((await answerOf(both)).text).toBe('late');
  });

  it('never goes on with the sentence of another model', async () => {
    const cut = await service((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'We open at' } }] })}\n\n`, () =>
        setTimeout(() => res.destroy(), 20),
      );
    });
    const backup = await service(says('from the backup'));
    const llm = start([cut, backup]);
    await expect(answerOf(llm)).rejects.toThrow(LlmError);
    expect(backup.requests).toHaveLength(0);
    // The next question goes to the backup at once.
    expect((await answerOf(llm)).text).toBe('from the backup');
    expect(cut.requests).toHaveLength(1);
  });

  it('says that a model works again when the owner’s test succeeds', async () => {
    const main = await service(refuses(503));
    const llm = start([main]);
    await expect(answerOf(llm)).rejects.toThrow(LlmError);
    main.now(says('OK'));
    expect(await llm.test()).toMatchObject({ ok: true });
    expect(llm.events().map(({ type }) => type)).toEqual(['model.failing', 'model.recovered']);
  });

  it('lets a failed model rest, longer each time, and returns to it when it works', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const main = await service(refuses(503));
    const llm = start([main, await service(says('backup'))]);
    const after = async (seconds: number) => {
      vi.setSystemTime(Date.now() + seconds * 1000);
      return `${(await answerOf(llm)).text} ${main.requests.length}`;
    };
    expect(await after(0)).toBe('backup 1');
    expect(await after(29)).toBe('backup 1');
    expect(await after(2)).toBe('backup 2');
    expect(await after(31)).toBe('backup 2');
    expect(await after(30)).toBe('backup 3');
    main.now(says('main'));
    expect(await after(60)).toBe('backup 3');
    expect(llm.events()).toEqual([{ type: 'model.failing', data: '{"backup":null}' }]);
    expect(await after(61)).toBe('main 4');
    expect(llm.events().slice(1)).toEqual([{ type: 'model.recovered', data: '{"backup":null}' }]);
    expect(llm.describe().failure).toBeNull();
    // It starts from the beginning.
    main.now(refuses(503));
    await after(1);
    expect(await after(31)).toBe('backup 6');
  });

  it('sends one question to a model after its rest, while the others do not wait for it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const main = await service(refuses(503));
    const backup = await service(says('backup'));
    // Long enough for the backup on a busy machine: it must not be given up as well.
    const llm = start([main, backup], { patienceMs: 3_000 });
    const crowd = async (size: number) => {
      const waits = await Promise.all(
        Array.from({ length: size }, async () => {
          const startedAt = performance.now();
          const { text } = await answerOf(llm);
          return { text, waited: performance.now() - startedAt };
        }),
      );
      expect(new Set(waits.map(({ text }) => text))).toEqual(new Set(['backup']));
      return waits.filter(({ waited }) => waited >= 2_990).length;
    };
    await answerOf(llm);
    main.now(hangs);
    vi.setSystemTime(Date.now() + 31_000);
    expect(await crowd(30)).toBe(1);
    expect(main.requests).toHaveLength(2);
    // The rest got longer, although only one question found out.
    vi.setSystemTime(Date.now() + 31_000);
    expect(await crowd(30)).toBe(0);
    vi.setSystemTime(Date.now() + 30_000);
    main.now(says('main'));
    expect((await answerOf(llm)).text).toBe('main');
    const texts = await Promise.all(Array.from({ length: 30 }, () => answerOf(llm)));
    expect(new Set(texts.map(({ text }) => text))).toEqual(new Set(['main']));
  });

  it('is tried again soon when the question that tried it was stopped', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const main = await service(refuses(503));
    const llm = start([main, await service(says('backup'))], { patienceMs: 5_000 });
    await answerOf(llm);
    main.now(hangs);
    vi.setSystemTime(Date.now() + 31_000);
    const stop = new AbortController();
    const stopped = answerOf(llm, undefined, stop.signal);
    await vi.waitFor(() => expect(main.requests).toHaveLength(2));
    stop.abort('stopped');
    await expect(stopped).rejects.not.toBeInstanceOf(LlmError);
    main.now(says('main'));
    expect((await answerOf(llm)).text).toBe('backup');
    vi.setSystemTime(Date.now() + 5_001);
    expect((await answerOf(llm)).text).toBe('main');
  });

  it('answers everybody when the first model stops responding in the middle of a rush', async () => {
    const main = await service(hangs);
    const llm = start([main, await service(says('backup'))], { patienceMs: 200 });
    const texts = await Promise.all(Array.from({ length: 60 }, () => answerOf(llm)));
    expect(texts.every(({ text }) => text === 'backup')).toBe(true);
    // All the failures of one outage count once. On a busy computer some requests are given up before they have arrived.
    const failed = main.requests.length;
    expect(failed).toBeGreaterThan(5);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31_000);
    await answerOf(llm);
    expect(main.requests).toHaveLength(failed + 1);
  });

  it('does not hold a refused request against the next one', async () => {
    const main = await service(refuses(400));
    const llm = start([main, await service(says('backup'))]);
    expect((await answerOf(llm)).text).toBe('backup');
    main.now(says('main'));
    expect((await answerOf(llm)).text).toBe('main');
  });

  it('is followed by the second one, and all are tried when all of them have failed', async () => {
    const services = [await service(refuses(500)), await service(refuses(429)), await service(says('third'))];
    const llm = start(services);
    expect((await answerOf(llm)).text).toBe('third');
    services[2]!.now(refuses(503));
    await expect(answerOf(llm)).rejects.toThrow('rate limiting');
    expect(services.map(({ requests }) => requests.length)).toEqual([2, 2, 2]);
    services[0]!.now(says('first'));
    expect((await answerOf(llm)).text).toBe('first');
  });

  it('stays out of prep, which waits for its own model', async () => {
    const main = await service(refuses(503));
    const backup = await service(says('backup'));
    const llm = start([main, backup]);
    await expect(answerOf(llm, 'prep')).rejects.toThrow('unavailable');
    expect(backup.requests).toHaveLength(0);
    expect(llm.describe().failure).toBeNull();
  });

  it('is not asked when the time of the caller is up, and the silent model is remembered', async () => {
    const backup = await service(says('backup'));
    const llm = start([await service(hangs), backup], { patienceMs: 200 });
    await expect(answerOf(llm, undefined, AbortSignal.timeout(20))).rejects.not.toBeInstanceOf(LlmError);
    expect(llm.describe().failure).toBeNull();
    await expect(answerOf(llm, undefined, AbortSignal.timeout(150))).rejects.not.toBeInstanceOf(LlmError);
    expect(llm.describe().failure).not.toBeNull();
    expect(backup.requests).toHaveLength(0);
    expect((await answerOf(llm)).text).toBe('backup');
  });

  it('takes a visitor who presses stop for no failure of the model', async () => {
    const llm = start([await service(hangs), await service(says('backup'))], { patienceMs: 200 });
    const stop = new AbortController();
    setTimeout(() => stop.abort('stopped'), 150);
    await expect(answerOf(llm, undefined, stop.signal)).rejects.not.toBeInstanceOf(LlmError);
    expect(llm.describe().failure).toBeNull();
  });
});

describe('the settings of backup models', () => {
  const start = (db = openDb(':memory:'), over: Parameters<typeof testConfig>[0] = {}) =>
    createLlm({ db, config: testConfig(over), log });
  const MAIN: LlmInput = { provider: 'openai', baseUrl: 'http://10.0.0.5:8000/v1', model: 'local' };
  const DEEPSEEK = {
    provider: 'openai' as const,
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
  };
  const GEMINI = {
    provider: 'openai' as const,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
  };

  it('use the key of their own place, not of the other one at the same service', async () => {
    const { url, requests, close } = await startUpstream(says('fine'));
    cleanups.push(close);
    const keyOf = async (llm: ReturnType<typeof start>, backup: number) => {
      expect(await llm.test({ backup })).toMatchObject({ ok: true });
      return requests.at(-1)!.headers.authorization;
    };
    const at = (model: string) => ({ provider: 'openai' as const, baseUrl: url, model });
    const fromEnv = start(openDb(':memory:'), {
      backupLlms: [
        { ...at('one'), apiKey: KEY },
        { ...at('two'), apiKey: OTHER_KEY },
      ],
    });
    expect(await keyOf(fromEnv, 0)).toBe(`Bearer ${KEY}`);
    expect(await keyOf(fromEnv, 1)).toBe(`Bearer ${OTHER_KEY}`);

    const llm = start();
    llm.configure({
      ...MAIN,
      backups: [
        { ...at('one'), apiKey: KEY },
        { ...at('two'), apiKey: OTHER_KEY },
      ],
    });
    llm.configure({ ...MAIN, backups: [at('one'), at('three')] });
    expect(await keyOf(llm, 1)).toBe(`Bearer ${OTHER_KEY}`);
    llm.configure({ ...MAIN, backups: [at('three'), at('one')] });
    expect(await keyOf(llm, 0)).toBe(`Bearer ${OTHER_KEY}`);
    expect(await keyOf(llm, 1)).toBe(`Bearer ${KEY}`);
  });

  it('are stored encrypted, survive a restart, and stay when something else is saved', () => {
    const db = openDb(':memory:');
    start(db).configure({
      ...MAIN,
      backups: [
        { ...DEEPSEEK, apiKey: KEY },
        { ...GEMINI, apiKey: OTHER_KEY },
      ],
    });
    expect(JSON.stringify(db.prepare('SELECT * FROM kv').all())).not.toContain('sk-');
    const llm = start(db);
    const both = [
      { ...DEEPSEEK, hasApiKey: true, failure: null },
      { ...GEMINI, hasApiKey: true, failure: null },
    ];
    expect(llm.describe().backups).toEqual(both);
    expect(llm.configure({ provider: 'openai', prep: { separate: false } }).backups).toEqual(both);
  });

  it('keep their keys when they change places, and never send one to another host', () => {
    const llm = start();
    llm.configure({
      ...MAIN,
      backups: [
        { ...DEEPSEEK, apiKey: KEY },
        { ...GEMINI, apiKey: OTHER_KEY },
      ],
    });
    const keys = (backups: LlmInput['backups']) =>
      llm.configure({ ...MAIN, backups }).backups.map(({ hasApiKey }) => hasApiKey);
    expect(keys([GEMINI, { ...DEEPSEEK, model: 'deepseek-v4-pro' }])).toEqual([true, true]);
    expect(keys([{ ...DEEPSEEK, baseUrl: 'https://attacker.example' }])).toEqual([false]);
    // It is gone, and does not come back.
    expect(keys([GEMINI])).toEqual([false]);
    expect(keys([])).toEqual([]);
  });

  it('use the key of the first model at the same service', () => {
    const llm = start();
    llm.configure({ ...DEEPSEEK, apiKey: KEY, backups: [{ ...DEEPSEEK, model: 'deepseek-v4-pro' }] });
    expect(llm.describe().backups[0]!.hasApiKey).toBe(true);
  });

  it('come from the environment until they are changed', async () => {
    const backup = await startUpstream(says('backup'));
    cleanups.push(backup.close);
    const over = {
      llm: { provider: 'openai' as const, baseUrl: 'http://127.0.0.1:9', model: 'gone', apiKey: '' },
      backupLlms: [{ provider: 'openai' as const, baseUrl: backup.url, model: 'spare', apiKey: OTHER_KEY }],
    };
    const db = openDb(':memory:');
    const llm = start(db, over);
    expect((await answerOf(llm)).text).toBe('backup');
    expect(backup.requests[0]!.headers.authorization).toBe(`Bearer ${OTHER_KEY}`);
    llm.configure({ ...MAIN, baseUrl: 'http://127.0.0.1:9' });
    expect((await answerOf(start(db, over))).text).toBe('backup');
    expect(backup.requests[1]!.headers.authorization).toBe(`Bearer ${OTHER_KEY}`);
    llm.configure({ ...MAIN, backups: [] });
    expect(start(db, over).describe().backups).toEqual([]);
  });

  it('refuse what cannot work and keep what was set', () => {
    const llm = start();
    llm.configure({ ...MAIN, backups: [{ ...DEEPSEEK, apiKey: KEY }] });
    const before = llm.describe();
    const attempt = (backups: LlmInput['backups']) => () => llm.configure({ ...MAIN, backups });
    expect(attempt([DEEPSEEK, GEMINI, GEMINI])).toThrow('At most 2');
    expect(attempt([{ provider: 'none' }])).toThrow('Choose a service');
    expect(attempt([{ ...GEMINI, model: ' ' }])).toThrow('model name');
    expect(attempt([{ ...GEMINI, baseUrl: 'file:///etc' }])).toThrow('http');
    expect(llm.describe()).toEqual(before);
  });

  it('are tested one by one, without another one stepping in', async () => {
    const broken = await startUpstream(refuses(401));
    const works = await startUpstream(says('OK'));
    cleanups.push(broken.close, works.close);
    const llm = start();
    llm.configure({
      ...MAIN,
      baseUrl: works.url,
      backups: [
        { ...DEEPSEEK, baseUrl: broken.url },
        { ...GEMINI, baseUrl: works.url },
      ],
    });
    expect(await llm.test()).toMatchObject({ ok: true });
    expect(await llm.test({ backup: 0 })).toMatchObject({ ok: false, error: expect.stringContaining('key') });
    expect(await llm.test({ backup: 1 })).toMatchObject({ ok: true, sample: 'OK' });
    expect(await llm.test({ backup: 2 })).toEqual({ ok: false, error: 'No model is configured' });
  });
});

describe('saving backup models in the console', () => {
  const send = async (body: object) => {
    const llm = { configure: (input: LlmInput) => input };
    const app = llmRoutes({ llm } as unknown as Services);
    app.onError((err, c) => c.text((err as HttpError).code, (err as HttpError).status as 400));
    const res = await app.request('/llm', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.status === 200 ? res.json() : res.status;
  };

  it('takes a list, or leaves it out', async () => {
    const backups = [{ provider: 'openai', baseUrl: 'https://api.deepseek.com', model: 'm', apiKey: KEY }];
    expect(await send({ provider: 'openai', backups, more: 1 })).toEqual({ provider: 'openai', backups });
    expect(await send({ provider: 'openai' })).toEqual({ provider: 'openai' });
  });

  it.each(['x', {}, null, [null], ['x'], [{}], [{ provider: 'x' }], [{ provider: 'openai', model: 5 }]])(
    'refuses %j',
    async (backups) => {
      expect(await send({ provider: 'openai', backups })).toBe(400);
    },
  );
});

describe('Gemini', () => {
  const BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';

  it('is asked to think as little as each model allows', () => {
    expect(reasoning(BASE, false, 'gemini-2.5-flash-lite')).toEqual({ reasoning_effort: 'none' });
    expect(reasoning(BASE, false, 'gemini-3.5-flash-lite')).toEqual({ reasoning_effort: 'minimal' });
    expect(reasoning(BASE, true, 'gemini-4-carbon')).toEqual({ reasoning_effort: 'medium' });
  });

  it('says plainly that the key is wrong', async () => {
    const upstream = await service((res) => {
      res
        .writeHead(400, { 'content-type': 'application/json' })
        .end('[{"error":{"code":400,"message":"Please pass a valid API key","status":"INVALID_ARGUMENT"}}]');
    });
    const llm = createLlm({ db: openDb(':memory:'), config: testConfig(), log });
    llm.configure({ provider: 'openai', baseUrl: upstream.url, model: 'm', apiKey: KEY });
    expect(await llm.test()).toEqual({
      ok: false,
      error: 'The model service rejected the API key (400 Please pass a valid API key)',
    });
    // Asking for less does not help.
    expect(upstream.requests).toHaveLength(1);
  });

  it('is paid for the reasoning that only the total shows', async () => {
    const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 407 };
    const upstream = await service((res) =>
      writeInPieces(res, openAiChunks([{ content: 'Yes.' }], 'stop', usage), 50),
    );
    const llm = createLlm({ db: openDb(':memory:'), config: testConfig(), log });
    llm.configure({ provider: 'openai', baseUrl: upstream.url, model: 'm' });
    for await (const event of llm.stream(REQUEST, new AbortController().signal)) {
      if (event.type === 'end') expect(event).toMatchObject({ tokensIn: 100, tokensOut: 307 });
    }
    expect.assertions(1);
  });
});

describe('a key', () => {
  const ENV = {
    provider: 'openai' as const,
    baseUrl: 'http://10.0.0.5:8000/v1',
    model: 'local',
    apiKey: KEY,
  };

  it('from the environment stays with the address there', () => {
    const db = openDb(':memory:');
    const on = (over: object) => createLlm({ db, config: testConfig(over), log });
    const { apiKey: _, ...saved } = ENV;
    const prep = { separate: true, provider: 'openai' as const, baseUrl: ENV.baseUrl, model: 'big' };
    on({ llm: ENV, prepLlm: { ...ENV, model: 'big' } }).configure({ ...saved, prep });
    expect(on({ llm: { ...ENV, apiKey: OTHER_KEY } }).describe().hasApiKey).toBe(true);
    const moved = { ...ENV, baseUrl: 'https://elsewhere.example/v1', apiKey: OTHER_KEY };
    expect(on({ llm: moved, prepLlm: moved }).describe()).toMatchObject({
      baseUrl: ENV.baseUrl,
      hasApiKey: false,
      prep: { hasApiKey: false },
    });
  });

  it('does not go to the old address when the new one could not be saved', () => {
    const db = openDb(':memory:');
    const llm = createLlm({ db, config: testConfig(), log });
    const { apiKey, ...first } = ENV;
    llm.configure({ ...first, apiKey: '' });
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON kv BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => llm.configure({ ...first, baseUrl: 'https://new.example/v1', apiKey })).toThrow('disk full');
    db.exec('DROP TRIGGER full');
    llm.configure(first);
    expect(llm.describe()).toMatchObject({ baseUrl: ENV.baseUrl, hasApiKey: false });
  });
});
