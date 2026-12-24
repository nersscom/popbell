import { afterEach, describe, expect, it } from 'vitest';
import { startMockLlm } from '../../../scripts/mock-llm.mjs';
import type { LlmEvent } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { createLlm } from '../../../src/server/llm/index.ts';
import { testConfig } from '../core/helpers.ts';
import './upstream.ts';

const PROMPT = `<source n="1" title="发票">
电子发票在订单完成后自动开具。
</source>
<source n="2" title="订阅" section="生豆订阅">
方案 | 价格
月订 | ¥79 / 月
年订 | ¥828 / 年
</source>
<question>
年订多少钱
</question>`;

let mock: { url: string; requests: { body: { model: string } }[]; close(): Promise<void> };
afterEach(() => mock.close());

async function connect(provider: 'openai' | 'anthropic', model = 'mock') {
  mock = await startMockLlm();
  const log = { info() {}, warn() {}, error() {} };
  const llm = createLlm({
    db: openDb(':memory:'),
    config: testConfig(),
    log,
    timeouts: { idleMs: 1000, connectMs: 1000 },
  });
  llm.configure({
    provider,
    baseUrl: mock.url,
    model,
    apiKey: 'x',
    embedding: { enabled: true, baseUrl: mock.url, model: 'mock-embedding' },
  });
  return llm;
}

async function answer(llm: Awaited<ReturnType<typeof connect>>, question = PROMPT) {
  const events: LlmEvent[] = [];
  const request = {
    system: 'Rules',
    messages: [{ role: 'user' as const, content: question }],
    maxTokens: 300,
  };
  let error = '';
  try {
    for await (const event of llm.stream(request, new AbortController().signal)) events.push(event);
  } catch (err) {
    error = (err as Error).message;
  }
  return { text: events.map((e) => (e.type === 'text' ? e.text : '')).join(''), end: events.at(-1), error };
}

describe('the mock model', () => {
  it.each(['openai', 'anthropic'] as const)(
    'answers from the prompt over the %s protocol',
    async (provider) => {
      const llm = await connect(provider);
      const { text, end } = await answer(llm);
      expect(text).toContain('**年订**，价格：¥828 / 年。 [2]');
      expect(end).toMatchObject({ type: 'end', stopReason: 'end' });
      expect((await answer(llm, PROMPT.replace('年订多少钱', '火星几点天亮'))).text).toContain(
        '<<NO_ANSWER>>',
      );
      expect(await llm.test()).toMatchObject({ ok: true });
    },
  );

  it.each([
    ['mock-429', 'rate limiting', ''],
    ['mock-500', 'unavailable', ''],
    ['mock-cut', 'closed the connection', '年订'],
    ['mock-hang', 'too long', ''],
    ['mock-think', '', '**年订**'],
  ])('fails on demand as %s', async (model, error, text) => {
    const result = await answer(await connect('openai', model));
    expect(result.error).toContain(error);
    expect(result.text).toContain(text);
    expect(result.text).not.toContain('think');
  });

  it('places related texts close to each other', async () => {
    const llm = await connect('openai');
    const [question, near, far] = (await llm.embed(['怎么申请退货', '退货申请流程', '烘焙曲线说明']))!;
    const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
    expect(dot(question!, near!)).toBeGreaterThan(dot(question!, far!) + 0.2);
  });
});
