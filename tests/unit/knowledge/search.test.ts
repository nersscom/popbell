import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Llm } from '../../../src/server/contracts.ts';
import { extractHtml } from '../../../src/server/knowledge/extract.ts';
import {
  DEMO_QUESTIONS,
  DEMO_QUESTIONS_EN,
  PAGES,
  QUESTIONS,
  SITE_URL,
  UNRELATED,
} from './fixtures/corpus.ts';
import { xlsx } from './fixtures/office.ts';
import { addFaq, fakeLlm, setup, until } from './helpers.ts';

const page = (path: string, title: string, content: string) => ({
  kind: 'page' as const,
  url: SITE_URL + path,
  title,
  content,
});

describe('retrieval by words alone', () => {
  const { knowledge, site } = setup();
  beforeAll(async () => {
    for (const { path, title, content } of PAGES) await knowledge.upsert(site.id, page(path, title, content));
  });

  it('finds the right passage among the first three for nearly every question', async () => {
    const missed: string[] = [];
    const doubted: string[] = [];
    for (const [question, path, phrase] of QUESTIONS) {
      const hits = await knowledge.search(site.id, { text: question });
      const at = hits.findIndex((hit) => hit.url === SITE_URL + path && hit.text.includes(phrase));
      if (at < 0 || at > 2) missed.push(question);
      else if (hits[0]!.score < 0.25) doubted.push(question);
    }
    expect(QUESTIONS.length).toBeGreaterThan(80);
    expect(missed.length / QUESTIONS.length, `missed: ${missed.join(', ')}`).toBeLessThanOrEqual(0.03);
    expect(doubted.length / QUESTIONS.length, `doubted: ${doubted.join(', ')}`).toBeLessThanOrEqual(0.03);
  });

  it('gives unrelated questions a score below the threshold', async () => {
    const wrong: string[] = [];
    for (const question of UNRELATED) {
      const [best] = await knowledge.search(site.id, { text: question });
      if (best && best.score >= 0.25) wrong.push(`${question} (${best.score.toFixed(2)})`);
    }
    expect(wrong).toEqual([]);
  });

  it.each(['yz 300 保修', 'E2001', '¥199', '899 元', 'iso27001', 'SAML 2.0', 'x-signature'])(
    'finds the exact term %s',
    async (term) => {
      const [best] = await knowledge.search(site.id, { text: term });
      expect(best?.score).toBeGreaterThan(0.3);
    },
  );

  it('prefers the page the visitor is on', async () => {
    const on = async (path: string) =>
      (
        await knowledge.search(site.id, { text: '保修多久', pageUrl: `${SITE_URL + path}?utm_source=x#top` })
      )[0]!;
    expect((await on('/products/yz-300')).text).toContain('2 年');
    expect((await on('/products/yz-500')).text).toContain('3 年');
    expect((await on('/products/yz-500')).onPage).toBe(true);
  });

  it('returns at most three passages of one document and respects the limit', async () => {
    const hits = await knowledge.search(site.id, {
      text: '云舟 扫描仪 保修 规格 Wi-Fi 分辨率 重量',
      limit: 4,
    });
    expect(hits.length).toBeLessThanOrEqual(4);
    for (const { docId } of hits) {
      expect(hits.filter((hit) => hit.docId === docId).length).toBeLessThanOrEqual(3);
    }
  });

  it.each([
    '"',
    '""" OR "',
    "'; DROP TABLE chunks; --",
    'title:退款',
    'NEAR(退款 运费, 5)',
    '退款* AND (',
    'a OR NOT b ^ - + { } : *',
    '\0退款\0',
    '\ud800退款',
    '((((((((((',
    '退款 '.repeat(5000),
    'NOT',
    '%_%',
    'ː',
  ])('treats query syntax as plain text: %j', async (text) => {
    await expect(knowledge.search(site.id, { text })).resolves.toBeInstanceOf(Array);
  });
});

describe.each([
  ['Chinese', 'demo/zh', DEMO_QUESTIONS],
  ['English', 'demo', DEMO_QUESTIONS_EN],
])('questions about an amount, %s pages', (_, dir, questions) => {
  const { knowledge, site } = setup();
  beforeAll(async () => {
    for (const name of new Set(questions.map(([, name]) => name))) {
      // "en" is an English overview page among the Chinese ones, kept as a fixture.
      const file = name === 'en' ? 'tests/unit/knowledge/fixtures/mixed-language' : `${dir}/${name}`;
      const html = readFileSync(new URL(`../../../${file}.html`, import.meta.url), 'utf8');
      const { title, content } = extractHtml(html, `${SITE_URL}/${name}`);
      await knowledge.upsert(site.id, page(`/${name}`, title, content));
    }
  });

  it('finds the passage with the amount, which seldom repeats the question word', async () => {
    const missed: string[] = [];
    for (const [question, name, phrase] of questions) {
      const hits = (await knowledge.search(site.id, { text: question })).slice(0, 3);
      const hit = hits.find(({ url, text }) => url === `${SITE_URL}/${name}` && text.includes(phrase));
      if (!hit || hit.score < 0.25) missed.push(question);
    }
    // "G2 多大，厨房放得下吗" has more words about the kitchen than about the size.
    expect(missed.length, `missed: ${missed.join(', ')}`).toBeLessThanOrEqual(1);
  });
});

describe('choosing passages', () => {
  const { knowledge, site } = setup();
  beforeAll(async () => {
    for (const name of ['product', 'pricing', 'guide', 'shipping']) {
      const html = readFileSync(new URL(`../../../demo/${name}.html`, import.meta.url), 'utf8');
      const { title, content } = extractHtml(html, `${SITE_URL}/${name}`);
      await knowledge.upsert(site.id, page(`/${name}`, title, content));
    }
  });
  const texts = async (text: string, on?: string) =>
    (await knowledge.search(site.id, { text, limit: 6, ...(on && { pageUrl: `${SITE_URL}/${on}` }) })).map(
      (hit) => hit.text,
    );

  it('covers both halves of a question, also on the page about one of them', async () => {
    for (const on of [undefined, 'shipping']) {
      const found = await texts('how much are 3 drum roasters plus shipping to Alaska', on);
      expect(found.some((text) => text.includes('Alaska and Hawaii'))).toBe(true);
      expect(found.some((text) => text.includes('$349'))).toBe(true);
    }
  });

  it.each([
    ['how many watts does it need', 'Rated power'],
    ['what are the measurements', 'Size (length'],
    ['is it loud', 'Noise while running'],
  ])('knows what a row of the specifications is called: %s', async (question, row) => {
    expect((await texts(question)).slice(0, 3).join('\n')).toContain(row);
  });

  it('puts a passage about the subject before one that only stands on a page with that title', async () => {
    const own = setup();
    await own.knowledge.upsert(
      own.site.id,
      page('/a', 'Warranty', '# Warranty\n\n## Parking\n\nLeave your car behind the shop and ring the bell.'),
    );
    await own.knowledge.upsert(
      own.site.id,
      page('/b', 'Handbook', '# Handbook\n\n## Warranty\n\nRepairs are free for two years after delivery.'),
    );
    const [best] = await own.knowledge.search(own.site.id, { text: 'warranty' });
    expect(best?.text).toContain('two years');
  });
});

describe('questions about an amount', () => {
  const { knowledge, site } = setup();
  beforeAll(async () => {
    for (const name of ['product', 'pricing', 'guide']) {
      const html = readFileSync(new URL(`../../../demo/zh/${name}.html`, import.meta.url), 'utf8');
      const { title, content } = extractHtml(html, `${SITE_URL}/${name}`);
      await knowledge.upsert(site.id, page(`/${name}`, title, content));
    }
  });

  it('is not led astray by a general word for the product, and prefers the entry about what is asked', async () => {
    const demo = setup();
    for (const name of ['product', 'pricing', 'guide']) {
      const html = readFileSync(new URL(`../../../demo/zh/${name}.html`, import.meta.url), 'utf8');
      const { title, content } = extractHtml(html, `${SITE_URL}/${name}`);
      await demo.knowledge.upsert(demo.site.id, page(`/${name}`, title, content));
    }
    const entries: [string, string[], string][] = [
      ['G1 和 G2 的外形尺寸是多少？', ['G2 滚筒多大'], 'G1 长 18 cm、宽 18 cm；G2 长 42 cm、宽 24 cm。'],
      ['G2 保修多久？', ['机器坏了管修多久'], 'G2 整机保修 2 年。'],
      ['烘焙时烟很大怎么办？', ['机器冒烟'], 'G2 检查滤芯，G1 把机器靠近油烟机。'],
      ['摆放有什么要求？', ['机器放哪里'], '机器四周距墙至少 15 cm，G1 和 G2 都一样。'],
    ];
    for (const [question, variants, answer] of entries) {
      addFaq(demo.db, demo.site.id, question, variants, answer);
    }
    demo.knowledge.bumpVersion(demo.site.id);
    for (const question of ['G2 机器多宽', 'G2 这个产品多大']) {
      const hits = await demo.knowledge.search(demo.site.id, { text: question });
      expect(hits.filter(({ url }) => url === null)[0]?.title, question).toBe(entries[0]![0]);
      expect(
        hits.slice(0, 3).map(({ title }) => title),
        question,
      ).toContain(entries[0]![0]);
    }
  });

  it('does not take an amount for an answer when nothing else fits', async () => {
    for (const question of ['火星车多少钱', '大象多重', 'how much is a helicopter', '蒸桑拿要多久']) {
      const [best] = await knowledge.search(site.id, { text: question });
      expect(best?.score ?? 0, question).toBeLessThan(0.25);
    }
  });
});

describe('documents', () => {
  it('skips unchanged content and bumps the version on every change', async () => {
    const { knowledge, site, sites } = setup();
    const version = () => sites.get(site.id)!.kbVersion;
    const first = await knowledge.upsert(site.id, page('/a', 'A', '旧的营业时间是九点'));
    const v1 = version();
    expect(await knowledge.upsert(site.id, page('/a/?utm_source=x', 'A', '旧的营业时间是九点'))).toEqual({
      id: first.id,
      changed: false,
    });
    expect(version()).toBe(v1);
    expect(await knowledge.upsert(site.id, page('/a', 'A', '新的营业时间是十点'))).toEqual({
      id: first.id,
      changed: true,
    });
    expect(version()).toBeGreaterThan(v1);
    const hits = await knowledge.search(site.id, { text: '营业时间' });
    expect(hits.map((hit) => hit.text)).toEqual(['新的营业时间是十点']);
  });

  it('edits a document in place', async () => {
    const { knowledge, site, sites, db } = setup();
    const other = sites.create({ name: 'Other', baseUrl: 'https://other.example' });
    const { id } = await knowledge.upsert(site.id, {
      kind: 'text',
      title: '通知',
      content: '仓库周末不发货',
    });
    const created = db.prepare('SELECT created_at AS at FROM documents WHERE id = ?').get(id);

    const edited = { kind: 'text' as const, title: '通知', content: '前台提供雨伞' };
    expect(await knowledge.upsert(site.id, edited, { id })).toEqual({ id, changed: true });
    expect(await knowledge.search(site.id, { text: '仓库周末' })).toEqual([]);
    expect((await knowledge.search(site.id, { text: '有雨伞吗' }))[0]?.docId).toBe(id);
    expect(db.prepare('SELECT created_at AS at FROM documents WHERE id = ?').get(id)).toEqual(created);

    const version = sites.get(site.id)!.kbVersion;
    const renamed = { ...edited, title: '服务台' };
    expect(await knowledge.upsert(site.id, renamed, { id })).toEqual({ id, changed: true });
    expect(sites.get(site.id)!.kbVersion).toBeGreaterThan(version);
    expect((await knowledge.search(site.id, { text: '服务台' }))[0]?.title).toBe('服务台');
    expect(await knowledge.upsert(site.id, renamed, { id })).toEqual({ id, changed: false });

    await expect(knowledge.upsert(other.id, edited, { id })).rejects.toMatchObject({ status: 404 });
    await expect(knowledge.upsert(site.id, edited, { id: 'nope' })).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await knowledge.search(site.id, { text: '雨伞' }))[0]?.title).toBe('服务台');
  });

  it.each(['xlsx', 'csv'])(
    'finds one row in a price list of 2000 rows (%s)',
    async (type) => {
      const { knowledge, site } = setup();
      const goods = ['轻型货架', '中型货架', '重型货架', '周转箱', '手推车', '电动叉车', '托盘', '登高梯'];
      const price = (n: number) => 100 + ((n * 7919) % 5000);
      const rows = Array.from({ length: 2000 }, (_, i) => {
        const n = i + 1;
        return [`A-${n}`, `${goods[n % goods.length]} ${n % 90}0 款`, `${(n % 7) + 1} 米`, price(n), '含税'];
      });
      const head = ['型号', '名称', '规格', '单价（元）', '备注'];
      const file =
        type === 'csv'
          ? Buffer.from([head, ...rows].map((row) => row.join(',')).join('\n'))
          : xlsx([{ name: '2026 年价格', rows: [head, ...rows] }]);
      await knowledge.ingestFile(site.id, `报价单.${type}`, file);
      for (const [question, n] of [
        ['A-203 多少钱', 203],
        ['A-1999的价格是多少？', 1999],
        ['型号 a-7 单价', 7],
        ['请问 A-1203 卖多少钱一个', 1203],
        ['how much is A-880', 880],
      ] as const) {
        const [first] = await knowledge.search(site.id, { text: question });
        const lines = first?.text.split('\n') ?? [];
        expect(lines[0], question).toBe('| 型号 | 名称 | 规格 | 单价（元） | 备注 |');
        expect(
          lines.find((line) => line.startsWith(`| A-${n} |`)),
          question,
        ).toContain(`| ${price(n)} |`);
      }
    },
    30_000,
  );

  it('keeps two texts with the same title and replaces a file with the same name', async () => {
    const { knowledge, site, db } = setup();
    const count = () => (db.prepare('SELECT count(*) AS n FROM documents').get() as { n: number }).n;
    await knowledge.upsert(site.id, { kind: 'text', title: '说明', content: '第一条说明文字' });
    await knowledge.upsert(site.id, { kind: 'text', title: '说明', content: '第二条说明文字' });
    expect(count()).toBe(2);
    const bytes = (text: string) => new TextEncoder().encode(text);
    const first = await knowledge.ingestFile(site.id, 'prices.md', bytes('# 价格\n\n咖啡 20 元'));
    const second = await knowledge.ingestFile(site.id, 'prices.md', bytes('# 价目\n\n咖啡 25 元'));
    expect(second).toEqual({ id: first.id, changed: true });
    expect(count()).toBe(3);
  });

  it('leaves no trace of removed documents and never crosses sites', async () => {
    const { knowledge, site, sites, db } = setup();
    const other = sites.create({ name: 'Other', baseUrl: 'https://other.example' });
    const { id } = await knowledge.upsert(site.id, page('/a', '会员', '会员积分每年清零'));
    expect(await knowledge.search(other.id, { text: '会员积分' })).toEqual([]);
    knowledge.remove(other.id, id);
    expect(await knowledge.search(site.id, { text: '会员积分' })).toHaveLength(1);
    knowledge.remove(site.id, id);
    expect(await knowledge.search(site.id, { text: '会员积分' })).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM chunks_fts').get()).toEqual({ n: 0 });
    expect(knowledge.getPage(site.id, `${SITE_URL}/a`)).toBeNull();
  });

  it('shows a block that repeats on many pages once', async () => {
    const { knowledge, site } = setup();
    for (const path of ['/a', '/b', '/c']) {
      await knowledge.upsert(site.id, page(path, path, '春节期间仓库放假，订单在初八以后统一发出。'));
    }
    expect(await knowledge.search(site.id, { text: '春节放假吗' })).toHaveLength(1);
  });

  it('rejects empty documents and pages without an address', async () => {
    const { knowledge, site } = setup();
    await expect(knowledge.upsert(site.id, page('/a', 'A', ' \n '))).rejects.toMatchObject({ status: 400 });
    await expect(
      knowledge.upsert(site.id, { kind: 'page', url: 'javascript:alert(1)', title: 'A', content: 'text' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('offers FAQ entries as passages for questions that only resemble them', async () => {
    const { knowledge, site, db } = setup();
    addFaq(db, site.id, '宠物可以进店吗', [], '可以，请牵好绳子。');
    knowledge.bumpVersion(site.id);
    const [best] = await knowledge.search(site.id, { text: '我想带宠物来' });
    expect(best).toMatchObject({ title: '宠物可以进店吗', text: '可以，请牵好绳子。', url: null });
  });
});

/** Counts letters, so that texts with similar spelling have similar vectors. */
function letterVector(text: string, dims: number): Float32Array {
  const vector = new Float32Array(dims);
  for (const char of text) vector[char.codePointAt(0)! % dims]! += 1;
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

function embeddingLlm() {
  const state = { model: 'one', dims: 32, down: false, calls: 0 };
  const base = fakeLlm();
  const llm: Llm = {
    ...base,
    ready: false,
    describe: () => ({
      ...base.describe(),
      embedding: { enabled: true, baseUrl: 'http://embed', model: state.model, hasApiKey: false },
    }),
    embed: async (texts) => {
      state.calls++;
      if (state.down) throw new Error('down');
      return texts.map((text) => letterVector(text, state.dims));
    },
  };
  return { llm, state };
}

describe('embeddings', () => {
  it('finds passages without a common word', async () => {
    const { llm } = embeddingLlm();
    const { knowledge, site } = setup({ llm });
    await knowledge.upsert(site.id, page('/a', 'aaaa', 'abcabcabc'));
    await knowledge.upsert(site.id, page('/b', 'zzzz', 'xyzxyzxyz'));
    const [best] = await knowledge.search(site.id, { text: 'cbacba' });
    expect(best?.url).toBe(`${SITE_URL}/a`);
  });

  it('stays searchable by words while the embedding service is down, and catches up later', async () => {
    const { llm, state } = embeddingLlm();
    const { knowledge, site, db } = setup({ llm });
    const missing = () =>
      (db.prepare('SELECT count(*) AS n FROM chunks WHERE embedding IS NULL').get() as { n: number }).n;
    state.down = true;
    await knowledge.upsert(site.id, page('/a', '停车', '门口可以免费停车两小时'));
    expect(missing()).toBe(1);
    expect((await knowledge.search(site.id, { text: '停车' }))[0]?.score).toBeGreaterThan(0.5);
    state.down = false;
    await knowledge.reembed();
    expect(missing()).toBe(0);
  });

  it('skips the passage that the model rejects, and goes on with the others', async () => {
    const { llm, state } = embeddingLlm();
    const { knowledge, site, db } = setup({ llm });
    const { embed } = llm;
    llm.embed = async (texts) => {
      if (texts.some((text) => text.includes('过长'))) throw new Error('400 input too long');
      return embed(texts);
    };
    state.down = true;
    for (let i = 0; i < 40; i++) {
      await knowledge.upsert(site.id, page(`/${i}`, `页${i}`, i === 5 ? '这一段过长' : `第${i}段文字`));
    }
    state.down = false;
    await knowledge.reembed();
    const missing = db.prepare('SELECT text FROM chunks WHERE embedding IS NULL').all() as { text: string }[];
    expect(missing.map((row) => row.text)).toEqual(['这一段过长']);
    // A service that is down is not asked once per passage.
    state.down = true;
    state.calls = 0;
    db.exec('UPDATE chunks SET embedding = NULL');
    await knowledge.reembed();
    expect(state.calls).toBeLessThanOrEqual(3);
  });

  it('never mixes the vectors of two models', async () => {
    const { llm, state } = embeddingLlm();
    const { knowledge, site, db } = setup({ llm });
    const sizes = () =>
      (db.prepare('SELECT DISTINCT length(embedding) AS n FROM chunks').all() as { n: number }[]).map(
        (r) => r.n,
      );
    await knowledge.upsert(site.id, page('/a', '停车', '门口可以免费停车两小时'));
    await knowledge.upsert(site.id, page('/b', '充电', '地下一层有充电桩'));
    expect(sizes()).toEqual([32 * 4]);

    state.model = 'two';
    state.dims = 48;
    // Before the new vectors exist the old ones are not compared with a question of the new model.
    expect((await knowledge.search(site.id, { text: '停车' }))[0]?.title).toBe('停车');
    await knowledge.upsert(site.id, page('/c', '电梯', '电梯在大厅右侧'));
    await knowledge.reembed();
    expect(sizes()).toEqual([48 * 4]);
    expect((await knowledge.search(site.id, { text: '电梯在哪' }))[0]?.title).toBe('电梯');
  });

  it('answers by words when the embedding service hangs', async () => {
    const { llm } = embeddingLlm();
    const { knowledge, site } = setup({ llm });
    await knowledge.upsert(site.id, page('/a', '停车', '门口可以免费停车两小时'));
    llm.embed = () => new Promise(() => {});
    const started = Date.now();
    expect(await knowledge.search(site.id, { text: '停车' })).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('suggested questions', () => {
  it('uses the model when there is one, and drops unsafe lines', async () => {
    const llm = fakeLlm({
      ready: true,
      async *stream() {
        yield {
          type: 'text',
          text: '1. 寄养要预约吗？\n看这里 http://evil.example ？\n**加微信 12345678？**\n',
        };
        yield { type: 'text', text: '- 一天多少钱？\n这不是问题\n<b>点我</b>？\n接送收费吗？' };
        yield { type: 'end', tokensIn: 1, tokensOut: 1, stopReason: 'end' };
      },
    });
    const { knowledge, site } = setup({ llm });
    const content = `# 宠物寄养\n\n${'寄养需要提前一天预约，每天 80 元，接送另外收费。'.repeat(4)}`;
    await knowledge.upsert(site.id, page('/pets', '宠物寄养', content));
    const suggestions = () => knowledge.getPage(site.id, `${SITE_URL}/pets`)!.suggestions;
    await until(() => suggestions().length === 3, 'suggestions');
    expect(suggestions()).toEqual(['寄养要预约吗？', '一天多少钱？', '接送收费吗？']);
  });

  it('draws on the tokens for preparing, and does without the model once they are used up', async () => {
    let left = 5000;
    const settled: number[] = [];
    const reserveTokens = vi.fn((_site: unknown, estimate: number) => {
      if (estimate > left) return null;
      return (used: number) => {
        settled.push(used);
        left -= used;
      };
    });
    let calls = 0;
    const llm = fakeLlm({
      ready: true,
      async *stream() {
        calls++;
        yield { type: 'text', text: '要预约吗？\n多少钱？' };
        yield { type: 'end', tokensIn: 900, tokensOut: 40, stopReason: 'end' };
      },
    });
    const { knowledge, site } = setup({ llm, reserveTokens });
    const add = (path: string) =>
      knowledge.upsert(
        site.id,
        page(path, '寄养', `## 怎么改签\n\n${path}${'寄养需要提前预约。'.repeat(12)}`),
      );
    await add('/a');
    await until(() => settled.length === 1, 'the first page');
    await add('/b');
    await until(() => reserveTokens.mock.calls.length === 2, 'the second page');
    expect(settled).toEqual([940]);
    expect(calls).toBe(1);
    expect(reserveTokens).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: site.id }),
      expect.any(Number),
      'prep',
    );
    expect(knowledge.getPage(site.id, `${SITE_URL}/b`)!.suggestions).toEqual(['怎么改签？']);
  });

  it('does not ask the model for a page whose questions an administrator chose', async () => {
    const asked: string[] = [];
    const llm = fakeLlm({
      ready: true,
      async *stream(request) {
        asked.push(String(request.messages[0]!.content).split('\n')[0]!);
        yield { type: 'text', text: '要预约吗？\n多少钱？' };
        yield { type: 'end', tokensIn: 1, tokensOut: 1, stopReason: 'end' };
      },
    });
    const { knowledge, site, db } = setup({ llm });
    const add = (path: string, title: string, text: string) =>
      knowledge.upsert(site.id, page(path, title, `## 怎么改签\n\n${text.repeat(12)}`));
    await add('/a', '甲', '寄养需要提前预约。');
    await until(() => asked.length === 1, 'the first version');
    db.prepare("UPDATE documents SET suggestions = '[]', own_suggestions = 1").run();
    await add('/a', '甲', '寄养现在不用提前预约。');
    await add('/b', '乙', '寄养需要提前预约。');
    await until(() => asked.length === 2, 'the other page');
    expect(asked).toEqual(['甲', '乙']);
  });

  it('keeps the questions from the headings when the model fails', async () => {
    const llm = fakeLlm({
      ready: true,
      // biome-ignore lint/correctness/useYield: fails before the first event
      async *stream() {
        throw new Error('quota');
      },
    });
    const { knowledge, site } = setup({ llm });
    await knowledge.upsert(
      site.id,
      page('/a', '帮助', `## 怎么改签\n\n${'改签请提前两小时办理。'.repeat(10)}`),
    );
    await knowledge.close();
    expect(knowledge.getPage(site.id, `${SITE_URL}/a`)!.suggestions).toEqual(['怎么改签？']);
  });
});
