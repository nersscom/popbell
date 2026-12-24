import { describe, expect, it } from 'vitest';
import { focus, gather } from '../../../src/server/chat/material.ts';
import type { Hit, Knowledge, KnownPage } from '../../../src/server/contracts.ts';
import { cpuTime } from '../cpu.ts';
import { createWorld, ORIGIN, says } from './fakes.ts';

const page = (content: string): KnownPage => ({
  docId: 'manual',
  title: '使用手册',
  url: `${ORIGIN}/manual`,
  headings: [],
  suggestions: [],
  content,
});
const filler = (chars: number) => {
  const lines: string[] = [];
  for (let i = 0, length = 0; length < chars; i++) {
    const line = `第 ${i} 节说明咖啡机的预热、研磨和清洁，请按顺序操作并注意温度。`;
    lines.push(i % 9 ? line : `## 第 ${i} 节\n\n${line}`);
    length += lines.at(-1)!.length + 2;
  }
  return lines.join('\n\n');
};

it('finds the part of a very long page that answers, with its heading, without holding up other visitors', async () => {
  const world = createWorld();
  const half = filler(200_000);
  world.knowledge.pages = [
    page(`欢迎阅读这本手册。\n\n${half}\n\n## 延长保修\n\n登记后延保十八个月。\n\n${half}`),
  ];
  world.llm.script = says('十八个月 [1]。');
  const times: number[] = [];
  for (const id of ['a', 'b', 'c']) {
    const started = cpuTime();
    await world.answer('这台机器登记后延保多久', {
      session: world.newSession(id),
      page: { url: `${ORIGIN}/manual`, title: '', vars: { id } },
    });
    times.push(cpuTime() - started);
  }
  expect(world.llm.prompt).toContain('## 延长保修\n\n登记后延保十八个月。');
  expect(world.llm.prompt).toContain('欢迎阅读这本手册。');
  expect(world.llm.prompt.length).toBeLessThan(4000);
  // About 30 ms on an idle machine. Reading the whole page closely takes two seconds.
  expect(Math.min(...times)).toBeLessThan(200);
});

it('reads a very long page without line breaks as fast', () => {
  const page = `${'咖啡机的预热和清洁。'.repeat(20_000)}登记后延保十八个月。${'研磨与温度。'.repeat(30_000)}`;
  const started = cpuTime();
  expect(focus(page, '延保多久', 2600, new Map())).toContain('登记后延保十八个月。');
  expect(cpuTime() - started).toBeLessThan(200);
});

describe('weak passages', () => {
  const gathered = (scores: number[]) =>
    gather(
      {
        search: async () =>
          scores.map((score, i) => ({
            chunkId: i,
            docId: `doc${i}`,
            title: `Page ${i}`,
            url: `${ORIGIN}/${i}`,
            heading: null,
            text: `Text number ${i} about the warranty.`,
            score,
            onPage: false,
          })),
      } as unknown as Knowledge,
      {
        site: createWorld().site,
        question: 'How long is the warranty?',
        previous: null,
        page: { url: `${ORIGIN}/`, title: '' },
        known: null,
      },
    );

  it('are left out beside a good one', async () => {
    const { passages, isWeak } = await gathered([0.9, 0.8, 0.7, 0.5, 0.3]);
    expect(passages.map(({ score }) => score)).toEqual([0.9, 0.8, 0.7, 0.5]);
    expect(isWeak).toBe(false);
  });

  it('are kept and marked when there is nothing better', async () => {
    const { passages, isWeak } = await gathered([0.15, 0.1]);
    expect(passages).toHaveLength(2);
    expect(isWeak).toBe(true);
  });
});

describe('a website in two languages', () => {
  const hit = (docId: string, text: string, score: number): Hit => ({
    chunkId: Number(docId.length),
    docId,
    title: docId,
    url: `${ORIGIN}/${docId}`,
    heading: null,
    text,
    score,
    onPage: false,
  });
  const english = 'Shipping takes three days. The parcel comes with 顺丰.';
  const chinese = '配送要三天，用 SF Express 寄出。';
  const found = async (question: string, scores: { en: number; zh: number }) => {
    const hits = [hit('en', english, scores.en), hit('zh-page', chinese, scores.zh)];
    const material = await gather({ search: async () => hits } as unknown as Knowledge, {
      site: createWorld().site,
      question,
      previous: null,
      page: { url: `${ORIGIN}/`, title: '' },
      known: null,
    });
    return material.passages.map(({ text }) => text);
  };

  it('answers from the pages in the language of the question', async () => {
    expect(await found('How long does shipping take?', { en: 0.8, zh: 0.7 })).toEqual([english]);
    expect(await found('用 SF 寄要几天？', { en: 0.7, zh: 0.8 })).toEqual([chinese]);
  });

  it('uses the other language when it says more, or when there is nothing good in the own one', async () => {
    expect(await found('How long does shipping take?', { en: 0.6, zh: 0.9 })).toHaveLength(2);
    expect(await found('How long does shipping take?', { en: 0.3, zh: 0.3 })).toHaveLength(2);
  });
});
