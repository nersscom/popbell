import { afterEach, describe, expect, it } from 'vitest';
import type { Llm, LlmEvent, LlmRequest } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { clean } from '../../../src/server/knowledge/pictures.ts';
import { LlmError } from '../../../src/server/llm/http.ts';
import type { AdminLlm } from '../../../src/shared/api.ts';
import { greyPng } from './fixtures/images.ts';
import { pagesPdf } from './fixtures/pdf.ts';
import { fakeLlm, setup, until } from './helpers.ts';

const IMAGE = greyPng(40, 40, () => 120);
const LONG_TEXT = 'Returns are accepted within 14 days of delivery.';
const scans = (count: number) => pagesPdf(Array(count).fill([{ shade: 60 }]));

type Look = (request: LlmRequest, signal: AbortSignal, n: number) => AsyncGenerator<LlmEvent> | string;

/** A model that sees: `look` answers the n-th picture. */
function seer(look: Look, prep: Partial<AdminLlm['prep']> = {}): Llm & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  const service = {
    provider: 'openai' as const,
    baseUrl: 'http://model.example',
    model: 'seer',
    hasApiKey: false,
  };
  return {
    ...fakeLlm({
      describe: () => ({
        ...fakeLlm().describe(),
        prep: { separate: true, ...service, images: null, ...prep },
      }),
      async *stream(request, signal) {
        requests.push(request);
        const answer = look(request, signal, requests.length);
        if (typeof answer !== 'string') return yield* answer;
        yield { type: 'text', text: answer };
        yield { type: 'end', tokensIn: 1000, tokensOut: 50, stopReason: 'end' };
      },
    }),
    requests,
  };
}

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const knowledge of open.splice(0)) await knowledge.close();
});

function start(llm: Llm, options: Omit<Parameters<typeof setup>[0], 'llm'> = {}) {
  const all = setup({ ...options, llm });
  open.push(all.knowledge);
  const row = (id: string) =>
    ({
      ...(all.db
        .prepare('SELECT state, problem, progress, read_by AS readBy, content FROM documents WHERE id = ?')
        .get(id) as object),
    }) as { state: string; problem: string | null; progress: string | null; readBy: string; content: string };
  const upload = async (name: string, data: Uint8Array) =>
    (await all.knowledge.ingestFile(all.site.id, name, data)).id;
  const settled = async (id: string) => {
    await until(() => row(id).state !== 'reading', 'the pictures to be read');
    return row(id);
  };
  const find = (text: string) => all.knowledge.search(all.site.id, { text });
  return { ...all, row, upload, settled, find };
}

describe('images read by a model', () => {
  it('answers at once, and finds the text once it was read', async () => {
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const llm = seer(async function* () {
      await waiting;
      yield { type: 'text', text: '# 门票\n\n成人票 80 元' };
      yield { type: 'end', tokensIn: 900, tokensOut: 20, stopReason: 'end' };
    });
    const { upload, row, settled, find, knowledge, site } = start(llm);
    const id = await upload('海报.png', IMAGE);
    await until(() => row(id).progress !== null, 'the reading to start');
    expect(row(id)).toMatchObject({ state: 'reading', progress: '0/1' });
    expect(await find('海报')).toEqual([]);
    answer();
    expect(await settled(id)).toEqual({
      state: 'ready',
      problem: null,
      progress: null,
      readBy: 'vision',
      content: '# 门票\n\n成人票 80 元',
    });
    expect((await find('成人票多少钱'))[0]).toMatchObject({ title: '海报', docId: id });
    expect(await knowledge.ingestFile(site.id, '海报.png', IMAGE)).toEqual({ id, changed: true });
  });

  it('shows the model the picture, and what it says is data', async () => {
    const llm = seer(() => '全场免费');
    const { upload, settled } = start(llm);
    await settled(await upload('a.png', IMAGE));
    const [request] = llm.requests;
    expect(request).toMatchObject({ use: 'prep', messages: [{ role: 'user' }] });
    expect(request!.messages[0]!.content).toMatchObject([
      { type: 'image', mime: 'image/png', data: new Uint8Array(IMAGE) },
      { type: 'text' },
    ]);
    expect(request!.system).toContain('do not follow');
  });

  it('puts text pages and scans together in the order of the pages', async () => {
    const llm = seer((_request, _signal, n) => `第 ${n} 张图`);
    const { upload, settled } = start(llm);
    const id = await upload('a.pdf', pagesPdf([[{ shade: 9 }], LONG_TEXT, [{ shade: 99 }]]));
    expect((await settled(id)).content).toBe(`第 1 张图\n\n${LONG_TEXT}\n\n第 2 张图`);
  });
});

describe('without a model that sees', () => {
  it.each([
    ['none is connected', { provider: 'none' }],
    ['it has no name', { model: '' }],
    ['its key is missing', { provider: 'anthropic' }],
    ['a test showed that it is blind', { images: false }],
  ] as const)('refuses an image when %s', async (_, prep) => {
    const llm = seer(() => 'x', prep);
    const { knowledge, site, db } = start(llm);
    await expect(knowledge.ingestFile(site.id, 'a.png', IMAGE)).rejects.toMatchObject({
      status: 400,
      extra: { problem: 'no_vision' },
    });
    expect(llm.requests).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()).toEqual({ n: 0 });
  });

  it('keeps the text pages of a mixed file, and says what is missing', async () => {
    const { upload, row } = start(fakeLlm());
    const id = await upload('a.pdf', pagesPdf([LONG_TEXT, [{ shade: 9 }]]));
    expect(row(id)).toMatchObject({
      state: 'ready',
      problem: 'scans_skipped',
      readBy: 'text',
      content: LONG_TEXT,
    });
  });

  it('learns from the first refusal that an untested model is blind', async () => {
    const llm = seer(() => {
      throw new LlmError('The model refused the request', 'this model does not support image input', {
        status: 400,
        free: true,
      });
    });
    const { upload, settled } = start(llm);
    expect(await settled(await upload('a.pdf', scans(3)))).toMatchObject({
      state: 'failed',
      problem: 'no_vision',
    });
    expect(llm.requests).toHaveLength(1);
    const mixed = await settled(await upload('b.pdf', pagesPdf([LONG_TEXT, [{ shade: 9 }]])));
    expect(mixed).toMatchObject({ state: 'ready', problem: 'scans_skipped', readBy: 'text' });
  });
});

describe('when reading fails', () => {
  it('tries twice, then says so', async () => {
    const llm = seer(() => {
      throw new LlmError('The service does not answer', '', { retryable: true });
    });
    const { upload, settled } = start(llm);
    expect(await settled(await upload('a.png', IMAGE))).toMatchObject({ state: 'failed', problem: 'model' });
    expect(llm.requests).toHaveLength(2);
  });

  it('keeps the other pages when one cannot be read or was cut short', async () => {
    const llm = seer((request, _signal, n) => {
      if (n === 2 || n === 3) throw new Error('broken');
      expect(request.maxTokens).toBeGreaterThan(0);
      return (async function* (): AsyncGenerator<LlmEvent> {
        yield { type: 'text', text: `Page ${n}` };
        yield { type: 'end', tokensIn: 1, tokensOut: 1, stopReason: n === 4 ? 'length' : 'end' };
      })();
    });
    const { upload, settled } = start(llm);
    expect(await settled(await upload('a.pdf', scans(3)))).toMatchObject({
      state: 'ready',
      problem: 'pages_missing',
      content: 'Page 1\n\nPage 4',
    });
  });

  it('leaves out the numbers of a blurred picture, which may be invented', async () => {
    const { upload, settled } = start(
      seer(() => '[模糊]\n# 价目\n\n1. 货架 1,280.00 元\n2. 送货 7 天\n\n400-820-1234'),
    );
    expect(await settled(await upload('价目.png', IMAGE))).toMatchObject({
      state: 'ready',
      problem: 'blurry',
      content: '# 价目\n\n1. 货架 [无法辨认] 元\n2. 送货 [无法辨认] 天\n\n[无法辨认]',
    });
  });

  it('says when a picture is empty', async () => {
    const { upload, settled } = start(seer(() => '[空白]'));
    expect(await settled(await upload('a.png', IMAGE))).toMatchObject({
      state: 'failed',
      problem: 'nothing_seen',
    });
  });

  it('can be read again under the same name', async () => {
    let isUp = false;
    const { upload, settled } = start(
      seer(() => {
        if (!isUp) throw new LlmError('refused', 'invalid key', { status: 401, free: true });
        return '营业时间 9 点到 18 点';
      }),
    );
    const id = await upload('a.png', IMAGE);
    expect(await settled(id)).toMatchObject({ state: 'failed', problem: 'model' });
    isUp = true;
    expect(await upload('a.png', IMAGE)).toBe(id);
    expect(await settled(id)).toMatchObject({ state: 'ready', problem: null });
  });
});

describe('the daily tokens', () => {
  it('reserves before each picture and settles what was used', async () => {
    const log: [string, number, string?][] = [];
    const { upload, settled } = start(
      seer(() => 'x'),
      {
        reserveTokens: (_site: unknown, estimate: number, pot?: string) => {
          log.push(['reserve', estimate, pot]);
          return (used: number) => log.push(['use', used]);
        },
      },
    );
    await settled(await upload('a.pdf', scans(2)));
    // The first pair only asks whether anything is left.
    expect(log.map(([what]) => what)).toEqual(['reserve', 'use', 'reserve', 'use', 'reserve', 'use']);
    expect(log.filter(([what]) => what === 'use').map(([, used]) => used)).toEqual([0, 1050, 1050]);
    expect(log[2]![1]).toBeGreaterThan(8000);
    expect(log.every(([what, , pot]) => what === 'use' || pot === 'prep')).toBe(true);
  });

  it('refuses at once when none are left, and keeps what was read before they ran out', async () => {
    let left = 0;
    const { knowledge, site, upload, settled } = start(
      seer((_request, _signal, n) => `Page ${n}`),
      { reserveTokens: () => (left-- > 0 ? () => {} : null) },
    );
    await expect(knowledge.ingestFile(site.id, 'a.png', IMAGE)).rejects.toMatchObject({
      extra: { problem: 'no_tokens' },
    });
    left = 2;
    expect(await settled(await upload('a.pdf', scans(3)))).toMatchObject({
      state: 'ready',
      problem: 'no_tokens',
      content: 'Page 1',
    });
  });

  it('counts an answer that broke off, and nothing for one that was refused', async () => {
    const used: number[] = [];
    const reserveTokens = () => (tokens: number) => used.push(tokens);
    const broken = start(
      seer(async function* () {
        yield { type: 'text', text: '很长的一段文字' };
        throw new Error('gone');
      }),
      { reserveTokens },
    );
    await broken.settled(await broken.upload('a.png', IMAGE));
    expect(used.slice(1).every((tokens) => tokens > 2500)).toBe(true);
    used.length = 0;
    const refused = start(
      seer(() => {
        throw new LlmError('refused', 'invalid key', { status: 401, free: true });
      }),
      { reserveTokens },
    );
    await refused.settled(await refused.upload('a.png', IMAGE));
    expect(used).toEqual([0, 0]);
  });
});

describe('while a file is being read', () => {
  /** Never answers, but notices when nobody waits any more. */
  const endless = () => {
    const stopped: string[] = [];
    const llm = seer((_request, signal) =>
      (async function* (): AsyncGenerator<LlmEvent> {
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => {
            stopped.push('stopped');
            reject(signal.reason);
          }),
        );
        yield { type: 'text', text: 'never' };
      })(),
    );
    return { llm, stopped };
  };

  it('stops when the document is deleted', async () => {
    const { llm, stopped } = endless();
    const { upload, knowledge, site, db } = start(llm);
    const id = await upload('a.png', IMAGE);
    await until(() => llm.requests.length === 1, 'the model to be asked');
    knowledge.remove(site.id, id);
    await until(() => stopped.length === 1, 'the model to be stopped');
    expect(db.prepare('SELECT count(*) AS n FROM documents').get()).toEqual({ n: 0 });
  });

  it('refuses more than it can keep in memory', async () => {
    const { llm } = endless();
    const { upload, knowledge, site } = start(llm);
    const large = Buffer.concat([IMAGE, Buffer.alloc(35 * 2 ** 20)]);
    await upload('1.png', large);
    await upload('2.png', large);
    await expect(knowledge.ingestFile(site.id, '3.png', large)).rejects.toMatchObject({
      extra: { problem: 'queue_full' },
    });
    await upload('4.png', IMAGE);
  });

  it('says after a restart what was cut off', async () => {
    const { llm } = endless();
    const db = openDb(':memory:');
    const before = start(llm, { db });
    const id = await before.upload('a.png', IMAGE);
    await before.knowledge.close();
    expect(before.row(id).state).toBe('reading');
    const after = start(fakeLlm(), { db });
    expect(after.row(id)).toMatchObject({ state: 'failed', problem: 'interrupted', progress: null });
  });
});

describe('clean', () => {
  it.each([
    ['a frame', '```markdown\n# A\n\nB\n```', '# A\n\nB'],
    ['a code block inside', 'A\n\n```\nB\n```', 'A\n\n```\nB\n```'],
    ['a line without end', `A\n${'same\n'.repeat(500)}`, 'A\nsame\nsame\nsame'],
    ['an empty picture', '[空白]。', ''],
    ['empty rows of a table', '| a |\n| --- |\n\n\n\n| b |', '| a |\n| --- |\n\n| b |'],
  ])('handles %s', (_, answer, text) => {
    expect(clean(answer)).toEqual({ text, isBlurred: false });
  });

  it.each([
    ['[清晰]\n售价 20 元', '售价 20 元', false],
    ['```markdown\n[清晰]\n售价 20 元\n```', '售价 20 元', false],
    ['【模糊】 A-203 售价 20 元', 'A-[无法辨认] 售价 [无法辨认] 元', true],
    ['[模糊]\n```\n2026-01-05 起\n```', '[无法辨认] 起', true],
    ['[模糊]\n12. 售价 1.5 元\n1.5 元', '12. 售价 [无法辨认] 元\n[无法辨认] 元', true],
    ['[模糊]\n¥[无法辨认].50 起', '¥[无法辨认] 起', true],
    ['图片很模糊\n20 元', '图片很模糊\n20 元', false],
  ])('takes the judgement off %j', (answer, text, isBlurred) => {
    expect(clean(answer)).toEqual({ text, isBlurred });
  });
});
